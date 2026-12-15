import {trackSync} from "./book/sync-health.mjs";
import {existsSync} from "node:fs";
import {ledgerFile} from "./book/store.mjs";
import {syncBank, syncText} from "./bank-sync.mjs";
import {bankNames, openBankBook, withGrantLock} from "./book/bank-access.mjs";
import {syncBridgeReport, bridgeReportText} from "./simplefin.mjs";
import {refreshHoldingPrices, quoteText} from "./quotes.mjs";

function hasSimplefinAccounts(path) {
  if (!existsSync(path)) return false;
  const {db,registrations} = openBankBook(path);
  try {
    return registrations("simplefin").length>0 || Boolean(db.prepare("SELECT 1 FROM sources WHERE connection_id='simplefin' AND primary_activity=1 LIMIT 1").get());
  } finally { db.close(); }
}

// A historical Mercury statement must never mark the current feed fresh.
export function refreshBank(name,month,options) {
  if (month !== undefined) return syncBank(name,month,options);
  return trackSync(options.path,name,()=>syncBank(name,month,options));
}

export function refreshBridge(options) {
  return trackSync(options.path,"simplefin",()=>syncBridgeReport(options));
}

export async function syncAll({path=ledgerFile, connection, bank=refreshBank, lock=withGrantLock, chooseAccount,
  bridge=refreshBridge, prices, onProgress, only, beforeSource}={}) {
  const bankOnly = bankNames.includes(connection);
  if (connection && !bankOnly && !["stocks","crypto"].includes(connection)) throw new Error("Unknown connection.");
  const report = {ok:true, banks:[], quotes:[], errors:[]};
  if (connection) report.connection = connection;
  const banks = bankOnly ? [connection] : connection ? [] : bankNames;
  for (const source of banks) {
    if (only && !only.includes(source)) continue;
    beforeSource?.();
    const onAccount = account => onProgress?.({source,status:"fetching",account});
    const options = {path,skipUnconnected:!bankOnly,chooseAccount,onAccount};
    try {
      let result;
      if (!bankOnly && source === "simplefin" && !hasSimplefinAccounts(path)) continue;
      onProgress?.({source,status:"checking"});
      if (source === "simplefin") {
        result = await lock(() => bridge(options));
      } else {
        result = await lock(() => bank(source,undefined,options));
      }
      if (!result) {
        onProgress?.({source,status:"skipped"});
        continue;
      }
      if (result.missing) report.ok = false;
      report.banks.push({source,...result});
      onProgress?.({source,status:result.missing ? "partial" : "complete",
        count:result.accounts.length + (result.brokerage?.length ?? 0)});
    } catch (error) {
      report.errors.push({source,message:error.message,
        ...((error.bankAction || error.syncAction) && {action:error.bankAction ?? error.syncAction}),
        ...(error.code === "account_choice_required" && {code:error.code,choices:error.choices})});
      report.ok = false;
      onProgress?.({source,status:"failed"});
    }
  }
  if (bankOnly) return report;
  const types = connection ? [connection] : ["stocks","crypto"].filter(name=>!only || only.includes(name));
  if (!types.length) return report;
  onProgress?.({source:"quotes",status:"checking"});
  const onRequest = quote => onProgress?.({source:"quotes",status:"fetching",...quote});
  for (const source of prices ? [connection] : types) {
    beforeSource?.();
    try {
      const options = {path,priceConnection:source,onRequest};
      const quotes = prices ? await prices(options) : await trackSync(path,source,()=>refreshHoldingPrices(options));
      report.quotes.push(...quotes);
      if (quotes.some(q => q.status === "unavailable" || q.status === "last known")) report.ok = false;
    } catch (error) {
      report.errors.push({source:source ?? "quotes",message:error.message});
      report.ok = false;
    }
  }
  return report;
}

export function syncAllText(report) {
  const sections = report.banks.map(bank => bank.source === "simplefin" ? bridgeReportText(bank)
    : [bank.source === "mercury" ? "Mercury" : "Robinhood",syncText(bank)].join("\n"));
  if (report.quotes.length) sections.push("Prices\n" + quoteText(report.quotes));
  sections.push(...report.errors.map(e => e.source + " · " + e.message));
  return sections.join("\n\n") || (report.connection ? "No " + (report.connection === "stocks" ? "stock" : "crypto") + " holdings to refresh." : "No connected accounts or holdings to refresh.");
}
