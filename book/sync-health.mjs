// Local operational metadata. Fetch evidence remains inside the portable file.
// Do not persist exception text, account choices, symbols or login details here.
import {readFileSync,rmSync} from "node:fs";
import {join,resolve} from "node:path";
import {bankNames,fileIdentity,providerNames} from "./bank-access.mjs";
import {dataDirectory,writeLocal} from "./platform.mjs";
import {digest} from "./store.mjs";

export const sourceNames = {...providerNames,stocks:"Stock prices",crypto:"Crypto prices"};
export const sourceList = [...bankNames,"stocks","crypto"];
const staleAfter = 36*60*60*1000;
const location = (path,identity,source) =>
  join(dataDirectory(),"health",digest([resolve(path),identity]),source+".json");

function read(file) {
  try { return JSON.parse(readFileSync(file,"utf8")); }
  catch (error) {
    if (error.code !== "ENOENT") return {status:"unknown",last_attempt:null,last_success:null};
  }
}

export function syncHealth(path, now=new Date()) {
  const identity = fileIdentity(path);
  if (!identity) return [];
  return sourceList.flatMap(source=>{
    const row = read(location(path,identity,source));
    if (!row) return [];
    const stale = !row.last_success || now-Date.parse(row.last_success) >= staleAfter;
    return [{source,...row,stale}];
  });
}

export const advice = {
  login:"Reconnect in Connections", connect:"Reconnect SimpleFIN", accounts:"Finish account setup",
  disconnect:"Check file and reconnect", match:"Match accounts in Sync now",
  review:"Check missing accounts", prices:"Set up price access", credentials:"Check credential store",
  backup:"Check backup folder in Settings → Backups",
  bridge:"Check SimpleFIN Bridge", retry:"Sync failed · retry", sync:"Sync now",
};

export function healthLabel(row) {
  return advice[row.action] ?? (row.status==="unknown" ? "Check sync history" :
    row.status==="disconnected" ? "Disconnected" : row.stale ? "Out of date" : "Up to date");
}

export function healthText(row) {
  return sourceNames[row.source]+" · "+healthLabel(row)+" · "+
    (row.last_success ? "Last success "+new Date(row.last_success).toLocaleString() : "No successful sync recorded")+
    (row.last_attempt ? " · Last attempt "+new Date(row.last_attempt).toLocaleString() : "");
}

export function loginChanged(path,source,connected) {
  const file = location(path,fileIdentity(path),source);
  const prior = read(file);
  writeLocal(file,JSON.stringify({last_success:prior?.last_success ?? null,last_attempt:prior?.last_attempt ?? null,
    status:connected ? "pending" : "disconnected",...(connected && {action:"sync"})}));
}

export function failureAction(error) {
  if (error.code==="account_choice_required") return "match";
  return error.bankAction ?? error.syncAction ?? "retry";
}

export async function trackSync(path,source,operation,clock=()=>new Date()) {
  const identity = fileIdentity(path);
  const started = clock().toISOString();
  function record(name,status,action) {
    const file = location(path,identity,name);
    const prior = read(file);
    if (prior?.last_attempt > started) return;
    writeLocal(file,JSON.stringify({last_attempt:started,
      last_success:status==="ok" ? clock().toISOString() : prior?.last_success ?? null,
      status,action}));
  }
  let result;
  try { result = await operation(); }
  catch (error) {
    const action = failureAction(error);
    record(source,action==="retry" ? "failed" : "attention",action);
    throw error;
  }
  if (result == null) return result; // unregistered provider
  if (Array.isArray(result)) {
    if (!result.length) rmSync(location(path,identity,source),{force:true});
    else if (result.some(q=>q.action==="backup")) record(source,"attention","backup");
    else if (result.some(q=>q.action==="prices")) record(source,"attention","prices");
    else if (result.some(q=>["last known","unavailable"].includes(q.status))) record(source,"failed","retry");
    else record(source,"ok");
  } else if (result.missing) record(source,"partial","review");
  else if (source==="simplefin" && !result.accounts.length) record(source,"attention","accounts");
  else record(source,"ok");
  return result;
}
