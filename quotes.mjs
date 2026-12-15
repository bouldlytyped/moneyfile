import { beforeChange } from "./book/backup.mjs";
import { change, readLedger } from "./book/store.mjs";
import { recordPrice } from "./book/observations.mjs";
import { credential, credentialStatus, saveSecret, storeHint } from "./book/credentials.mjs";
import { setTimeout as delay } from "node:timers/promises";
import { ledgerFile, openLedger, pacificDay } from "./ledger.mjs";
import { existsSync } from "node:fs";
import { brokerageAt } from "./brokerage.mjs";
import { manualAccounts, validDay } from "./manual.mjs";

export const quoteProviders = {
  stock:{name:"Alpha Vantage",id:"alphavantage",connection:"stocks"},
  coin:{name:"CoinGecko",id:"coingecko",connection:"crypto"},
};
let nextStockRequest = 0;

async function paceFreeStockRequests() {
  const now = Date.now();
  const start = Math.max(now,nextStockRequest);
  nextStockRequest = start + 1250;
  if (start > now) await delay(start - now);
}

export const quoteSetup = {
  alphaVantage: "moneyfile quotes setup " + quoteProviders.stock.id,
  coinGecko: "moneyfile quotes setup " + quoteProviders.coin.id,
};

function quoteProvider(id) {
  const provider = Object.values(quoteProviders).find(p => p.id === id);
  if (!provider) throw new Error("Choose alphavantage or coingecko.");
  return provider;
}

const keyAddress = provider => ["moneyfile." + provider.id, "moneyfile"];

export function quoteKeyStatus(id) {
  return credentialStatus(...keyAddress(quoteProvider(id)));
}

export function setupQuoteKey(id, prompt) {
  const provider = quoteProvider(id);
  const key = prompt(provider.name + " API key (hidden, blank cancels): ").trim();
  if (!key) throw new Error("Credential entry cancelled.");
  try {
    saveSecret(credential(...keyAddress(provider)), Buffer.from(key));
  } catch {
    throw new Error("Cannot save the " + provider.name + " key. " + storeHint);
  }
}

function readKey(kind) {
  try {
    const bytes = credential(...keyAddress(quoteProviders[kind])).getSecret();
    return bytes == null ? null : Buffer.from(bytes).toString("utf8").trim();
  } catch {
    throw new Error("Cannot read the " + quoteProviders[kind].name + " key. " + storeHint);
  }
}

function instrument(db, input) {
  const text = input.trim();
  if (/^coin:[a-z0-9][a-z0-9-]{0,100}$/i.test(text)) return {kind:"coin", id:text.slice(5).toLowerCase()};
  if (text.startsWith("crypto:")) {
    const binding = db.prepare("SELECT coin_id FROM crypto_quote_ids WHERE symbol=?").get(text.slice(7).toUpperCase());
    if (!binding) throw new Error("Missing confirmed CoinGecko ID.");
    return {kind:"coin", id:binding.coin_id};
  }
  const symbol = text.replace(/^stock:/i, "").toUpperCase();
  if (!/^[A-Z]{1,6}([.-][AB])?$/.test(symbol)) throw new Error("Use a US ticker or coin:<CoinGecko ID>.");
  if (!/^stock:/i.test(text)) {
    const binding = db.prepare("SELECT coin_id FROM crypto_quote_ids WHERE symbol=?").get(symbol);
    if (binding) return {kind:"coin", id:binding.coin_id};
    const held = db.prepare("SELECT 1 FROM positions p JOIN instruments i ON i.id=p.instrument_id JOIN latest_evidence e ON e.id=p.set_id WHERE i.kind='crypto' AND i.symbol=? AND e.kind='manual_observation' LIMIT 1").get(symbol);
    if (held) throw new Error("Crypto identity needed. Use coin:<CoinGecko ID>, or stock:" + symbol + " for the US security.");
  }
  return {kind:"stock", id:symbol};
}

async function providerQuote(kind, id, key, request) {
  const url = new URL(kind === "coin" ? "https://api.coingecko.com/api/v3/simple/price" : "https://www.alphavantage.co/query");
  const headers = {};
  if (kind === "coin") {
    url.search = new URLSearchParams({ids:id, vs_currencies:"usd", include_last_updated_at:"true"});
    if (key) headers["x-cg-demo-api-key"] = key;
  } else url.search = new URLSearchParams({function:"GLOBAL_QUOTE", symbol:id, apikey:key});
  let data;
  try {
    const response = await request(url,{headers,redirect:"error",signal:AbortSignal.timeout(10000)});
    if (!response.ok) throw new Error();
    data = await response.json();
  } catch {
    throw new Error(quoteProviders[kind].name + " request failed." + (kind === "coin" && !key ? " For keyed access use moneyfile quotes setup." : ""));
  }
  if (kind === "coin") {
    const q = data?.[id];
    if (Number.isFinite(q?.usd) && q.usd > 0 && Number.isSafeInteger(q.last_updated_at) && q.last_updated_at > 0)
      return {price:String(q.usd), as_of:new Date(q.last_updated_at * 1000).toISOString()};
  } else {
    const q = data?.["Global Quote"];
    if (q?.["01. symbol"] === id && /^\d+(\.\d+)?$/.test(q["05. price"]) && Number(q["05. price"]) > 0)
      return {price:q["05. price"], as_of:validDay(q["07. latest trading day"])};
    const notice = String(data?.Information ?? data?.Note ?? "");
    if (/rate limit|per second|requests per day/i.test(notice)) throw new Error("Alpha Vantage request limit reached.");
    if (notice) throw new Error("Alpha Vantage returned a service notice without a quote.");
  }
  throw new Error(quoteProviders[kind].name + " returned no usable quote for this instrument.");
}

export async function lookupQuotes(symbols, {path, getKey=readKey, request=fetch, now, pace=paceFreeStockRequests, onRequest}={}) {
  if (!Array.isArray(symbols) || !symbols.length || symbols.length > 20) throw new Error("Request 1 to 20 symbols.");
  const db = openLedger(path);
  const results = [];
  const keys = new Map();
  try {
    for (const symbol of new Set(symbols)) {
      let cached;
      try {
        const {kind,id} = instrument(db,symbol);
        const source = quoteProviders[kind].name;
        cached = db.prepare("SELECT price, as_of, fetched FROM quote_history WHERE kind=? AND instrument=? ORDER BY as_of DESC,fetched DESC LIMIT 1").get(kind,id);
        const identity = {symbol,instrument:id,source,currency:"USD"};
        const ttl = kind === "coin" ? 300000 : 3600000;
        const checkedAt = now ?? Date.now();
        if (cached && checkedAt >= cached.fetched && checkedAt - cached.fetched < ttl) {
          results.push({...identity,...cached,status:"cached"});
          continue;
        }
        if (!keys.has(kind)) keys.set(kind,await getKey(kind));
        const key = keys.get(kind);
        if (!key && kind === "stock") throw Object.assign(new Error("Set up " + source + " locally with moneyfile quotes setup."),{syncAction:"prices"});
        onRequest?.({provider:source,symbol,index:results.length+1});
        if (kind === "stock") await pace();
        const quote = await providerQuote(kind,id,key,request);
        db.exec("BEGIN IMMEDIATE");
        try {
          beforeChange(db);
          recordPrice(db,change(db,"quote refresh"),kind,id,quote,now ?? Date.now());
          db.exec("COMMIT");
        } catch(error) { db.exec("ROLLBACK"); throw error; }
        const saved = db.prepare("SELECT price, as_of, fetched FROM quote_history WHERE kind=? AND instrument=? ORDER BY as_of DESC,fetched DESC LIMIT 1").get(kind,id);
        results.push({...identity,...saved,status:saved.as_of === quote.as_of ? "provider" : "cached"});
      } catch (error) {
        if (cached) {
          const {kind,id} = instrument(db,symbol);
          results.push({symbol,instrument:id,source:quoteProviders[kind].name,currency:"USD",...cached,status:"last known",message:error.message});
        } else results.push({symbol,status:"unavailable",message:error.message});
        if (error.syncAction) results.at(-1).action=error.syncAction;
      }
    }
  } finally { db.close(); }
  return results;
}

export async function refreshHoldingPrices({path=ledgerFile, priceConnection, day=pacificDay(new Date()), onRequest, ...options}={}) {
  if (!existsSync(path)) return [];
  const symbols = new Set();
  const db = readLedger(path);
  try {
    db.exec("BEGIN");
    for (const row of manualAccounts(day,path,db)) {
      if (row.quantity == null || Number(row.quantity) === 0) continue;
      symbols.add(row.asset.startsWith("crypto/") ? "crypto:" + row.asset.slice(7) : "stock:" + row.asset);
    }
    for (const account of brokerageAt(db,day)?.accounts ?? []) {
      for (const p of account.positions) {
        if (Number(p.quantity) === 0) continue;
        if (p.kind === "equity") symbols.add("stock:" + p.instrument);
        if (p.kind === "crypto") symbols.add("crypto:" + p.instrument);
      }
    }
  } finally { db.close(); }
  const prefix = {stocks:"stock:",crypto:"crypto:"}[priceConnection] ?? "";
  const requested = [...symbols].filter(symbol => symbol.startsWith(prefix)), results = [];
  for (let i=0; i<requested.length; i+=20)
    results.push(...await lookupQuotes(requested.slice(i,i+20),{path,...options,
      onRequest:quote => onRequest?.({...quote,index:i+quote.index,total:requested.length})}));
  return results;
}

export function quoteText(results) {
  return results.map(q => q.status === "unavailable" ? q.symbol + " · " + q.message :
    q.symbol + " · " + q.price + " USD · " + q.source + " (" + q.instrument + ") · as of " + q.as_of +
    " · " + q.status + (q.message ? " · " + q.message : "")).join("\n");
}

export function storedQuotes(inputs,{path,day,db:connection}) {
  const db=connection??readLedger(path);
  try {
    return inputs.map(symbol=>{
      try {
        const {kind,id}=instrument(db,symbol);
        const row=db.prepare(`SELECT price,as_of,fetched FROM quote_history WHERE kind=? AND instrument=?
          AND substr(as_of,1,10)<=? ORDER BY as_of DESC,fetched DESC LIMIT 1`).get(kind,id,day);
        if (row) return {symbol,...row,source:quoteProviders[kind].name,currency:"USD",status:"last known"};
      } catch (error) { return {symbol,status:"unavailable",message:error.message}; }
      return {symbol,status:"unavailable",message:"No local price by the valuation date."};
    });
  } finally {if (!connection) db.close();}
}
