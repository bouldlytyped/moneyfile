import {createHash} from "node:crypto";
import {bankDetails} from "./book/activity-details.mjs";
import {cents,pacificDay,saveSnapshot} from "./ledger.mjs";

import {loginNeeded, openBankBook} from "./book/bank-access.mjs";
import {chooseFeedAccounts} from "./book/account-matching.mjs";

const hosts = new Set(["bridge.simplefin.org","beta-bridge.simplefin.org"]);
function bridgeURL(text, claim) {
  let url;
  try { url = new URL(text); } catch {}
  if (!url || url.protocol !== "https:" || !hosts.has(url.host) || url.search || url.hash ||
      (claim ? (!/^\/simplefin\/claim\/[\w.-]+$/.test(url.pathname) || url.username || url.password) :
        (!url.username || !url.password || !/^\/simplefin\/?$/.test(url.pathname))))
    throw new Error("Expected a SimpleFIN Bridge " + (claim ? "setup token." : "Access URL."));
  return url;
}

async function bridgeRequest(url, options, request) {
  let result;
  try { result = await request(url,{...options,redirect:"error",signal:AbortSignal.timeout(60000)}); }
  catch { throw new Error("Could not reach SimpleFIN Bridge."); }
  if (!result.ok) {
    if (options.method !== "POST" && [401,403].includes(result.status))
      throw loginNeeded("simplefin");
    const reason = {402:"Bridge subscription needs attention.",403:"Token is invalid, already claimed, or revoked.",429:"Request limit reached. Try again later."};
    throw Object.assign(new Error("SimpleFIN Bridge: " + (reason[result.status] ?? "HTTP " + result.status)),result.status===402 ? {syncAction:"bridge"} : {});
  }
  return result;
}

export async function claimToken(token,request=fetch) {
  const url = bridgeURL(Buffer.from(token.trim(),"base64").toString("utf8"),true);
  const res = await bridgeRequest(url,{method:"POST",body:""},request);
  return bridgeURL((await res.text()).trim(),false).href;
}

const daySeconds = 86400;
export function bridgeWindow(now=new Date()) {
  const endSeconds = Math.floor(now.getTime()/1000) + 1;
  const startSeconds = endSeconds - 45*daySeconds;
  return {startSeconds,endSeconds,start:pacificDay(new Date(startSeconds*1000)),end:pacificDay(now)};
}

export async function fetchBridge(access,window,request=fetch) {
  const url = bridgeURL(access,false);
  const auth = Buffer.from(decodeURIComponent(url.username) + ":" + decodeURIComponent(url.password)).toString("base64");
  url.username = url.password = "";
  url.pathname = "/simplefin/accounts";
  url.search = new URLSearchParams({version:"2","start-date":String(window.startSeconds),"end-date":String(window.endSeconds)});
  const result = await bridgeRequest(url,{headers:{Authorization:"Basic "+auth}},request);
  let data;
  try { data = await result.json(); } catch { throw new Error("SimpleFIN returned invalid account data."); }
  if (!Array.isArray(data?.accounts) || !Array.isArray(data.errlist) || !Array.isArray(data.connections))
    throw new Error("SimpleFIN returned an incomplete account set.");
  const notices = [...data.errlist,...(data.errors ?? [])];
  if (notices.length) throw new Error("Check SimpleFIN Bridge before syncing: " +
    notices.map(e=>clean(typeof e === "string" ? e : e.msg || e.code).replace(/https?:\/\/\S+/gi,"[Bridge link]")).join(" · "));
  return data;
}

function clean(value) {
  return typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f-\u009f]/g," ").trim() : "";
}

export function bridgeAccounts(data) {
  const connections = new Map(data.connections.map(c=>[c.conn_id,c.org_name || c.name]));
  const seen = new Set();
  return data.accounts.map(raw=>{
    if (!raw.id || !raw.conn_id || !clean(raw.name)) throw new Error("SimpleFIN account is missing identity information.");
    const externalId = JSON.stringify([raw.conn_id,raw.id]);
    if (seen.has(externalId)) throw new Error("SimpleFIN returned a repeated account.");
    seen.add(externalId);
    const name = [clean(connections.get(raw.conn_id)),clean(raw.name)].filter(Boolean).join(" · ");
    return {externalId,name,raw};
  });
}

export function bridgeSnapshot({externalId,name,raw},kind,window) {
  if (raw.currency !== "USD") throw new Error("Only USD SimpleFIN accounts are supported.");
  if (!["credit_card","checking","savings"].includes(kind)) throw new Error("Unsupported SimpleFIN account type.");
  if (!Number.isSafeInteger(raw["balance-date"]) || raw["balance-date"] <= 0)
    throw new Error("Bridge has no dated balance for " + name + ". Try again after it refreshes.");
  cents(raw.balance);
  const rows = new Map();
  if (!Array.isArray(raw.transactions)) throw new Error("Missing transaction feed for " + name + ".");
  for (const tx of raw.transactions) {
    if (tx.pending === true || tx.posted === 0) continue;
    if (!Number.isSafeInteger(tx.posted) || tx.posted < 0) throw new Error("Invalid posted date in " + name + ".");
    if (tx.posted < window.startSeconds || tx.posted >= window.endSeconds) continue;
    if (!tx.id || rows.has(tx.id)) throw new Error("Invalid or repeated transaction ID in " + name + ".");
    const signed = cents(tx.amount);
    const merchant = clean(tx.payee);
    const description = clean(tx.description);
    let amount = tx.amount, type = "BANK_ACTIVITY";
    if (kind === "credit_card") {
      amount = signed < 0 ? tx.amount.slice(1) : signed > 0 ? "-" + tx.amount : "0";
      if (signed < 0) type = "PURCHASE";
      else if (/^recurring automatic payment$/i.test(description) ||
          /\b(?:autopay payment|payment received|payment thank you|payment - thank you|online payment)\b/i.test(description))
        type = "PAYMENT";
      else if (/\b(?:refund|returned purchase|purchase return)\b/i.test(description)) type = "REFUND";
      else type = "CARD_CREDIT"; // A credit can be a repayment, refund or adjustment.
    }
    rows.set(tx.id,{date:new Date(tx.posted*1000).toISOString(),amount,type,status:"POSTED",merchant:merchant || null,description,
      details:bankDetails("simplefin",tx)});
  }
  return {id:"simplefin:"+createHash("sha256").update(externalId).digest("hex"), externalId, source:"simplefin",
    name,kind,rows,postedOnly:true,confirmedCoverage:false,currentBalance:raw.balance,
    observedAt:new Date(raw["balance-date"]*1000).toISOString()};
}

export async function syncBridgeReport({path, access, request, now, select, setupToken, skipUnconnected=false,
  accountChoices,chooseAccount,onAccount}={}) {
  const {db,credentials} = openBankBook(path,true);
  let store, roster;
  let loginSaved = false;
  try {
    store = access === undefined ? credentials("simplefin") : null;
    if (store) {
      if (setupToken !== undefined) {
        store.checkSetup();
        access = await claimToken(setupToken,request);
        store.save(access);
        loginSaved = true;
      } else {
        access = store.load();
        if (!access && skipUnconnected) return null;
        if (!access) throw loginNeeded("simplefin");
      }
    }
    const window = bridgeWindow(now);
    const {revision} = db.prepare("SELECT revision FROM sync_state").get();
    const known = new Map(db.prepare(`SELECT s.external_key AS external_id,a.kind FROM sources s
      JOIN accounts a ON a.id=s.account_id WHERE s.connection_id='simplefin' AND s.primary_activity=1`).all()
      .map(r=>[r.external_id,r.kind]));
    // Only owner setup supplies a selector. A regular sync can never opt in
    // to a new account, even after the first setup was cancelled.
    if (!select && !known.size)
      throw Object.assign(new Error("Finish SimpleFIN setup by adding accounts."),{provider:"simplefin",bankAction:"accounts"});
    onAccount?.();
    const offered = bridgeAccounts(await fetchBridge(access,window,request));
    const snapshots = [];
    let available = 0, unsupported = 0, linked = 0;
    for (const a of offered) {
      let kind = known.get(a.externalId);
      if (!kind) {
        if (a.raw.currency !== "USD") { unsupported++; continue; }
        kind = await select?.(a.name);
        if (!kind) { available++; continue; }
        linked++;
      }
      snapshots.push(bridgeSnapshot(a,kind,window));
    }
    const missing = [...known.keys()].filter(key=>!offered.some(a=>a.externalId===key)).length;
    accountChoices ??= await chooseFeedAccounts(db, snapshots, chooseAccount);
    const report = snapshots.length ? saveSnapshot(db,{...window,revision,accountChoices},snapshots) : [];
    roster = snapshots.map(a=>a.externalId);
    return {accounts:report,missing,linked,available,unsupported,requestedDays:45};
  } catch (error) {
    // A Bridge token is single use. Keep the claimed login if the subsequent
    // fetch or account selection stops, so setup can resume without a new token.
    if (loginSaved && !error.bankAction) {
      error.loginSaved = true;
      error.message = "SimpleFIN login saved. " + error.message;
    }
    throw error;
  } finally {
    db.close();
    if (roster) store?.recordAccounts(roster);
  }
}

export function bridgeReportText({accounts,missing,linked,available,unsupported}, {setup=false}={}) {
  const count = n => n + (n === 1 ? " account" : " accounts");
  const lines = [];
  if (linked) lines.push("Linked " + count(linked) + ".");
  else if (setup && !available && !unsupported && !missing)
    lines.push(accounts.length ? "All accounts are already linked." : "No accounts found. Link a bank in SimpleFIN Bridge first.");
  if (accounts.length) {
    lines.push("Synced " + count(accounts.length) + " · last 45 days requested");
    for (const r of accounts) lines.push(r.name+" · "+r.added+" added, "+r.updated+" updated" +
      (r.held_for_review ? " · " + r.held_for_review + " file rows held for review" : ""));
  } else lines.push("No accounts synced.");
  if (available) lines.push(count(available) + (setup ? " skipped." : " available to add."));
  if (unsupported) lines.push(count(unsupported) + " skipped. Only USD accounts are supported.");
  if (missing) lines.push(count(missing) + " missing from the Bridge response.");
  return lines.join("\n");
}
