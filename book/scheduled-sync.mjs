import {DatabaseSync} from "node:sqlite";
import {setTimeout as delay} from "node:timers/promises";
import {pathToFileURL} from "node:url";
import {writeLocal} from "./platform.mjs";
import {blocked,dueAt,jobFile,lastRun,readJob} from "./schedule.mjs";
import {notifyAttention} from "./schedule-native.mjs";
import {failureAction} from "./sync-health.mjs";
import {readLedger} from "./store.mjs";
import {syncAll} from "../sync-all.mjs";

function issues(report) {
  const result = new Map();
  for (const error of report.errors) result.set(error.source,error.action ?? failureAction(error));
  for (const bank of report.banks) if (bank.missing) result.set(bank.source,"review");
  for (const quote of report.quotes) {
    const source = quote.symbol.startsWith("crypto:") ? "crypto" : "stocks";
    if (quote.action || (["unavailable","last known"].includes(quote.status) && !result.has(source)))
      result.set(source,quote.action ?? "retry");
  }
  return result;
}

export async function runScheduled(id,{clock=()=>new Date(),sync=syncAll,wait=delay,notify=notifyAttention}={}) {
  const job = readJob(id);
  if (!job) return;
  const gate = new DatabaseSync(jobFile(id,"worker.sqlite"));
  try {
    try { gate.exec("BEGIN IMMEDIATE"); }
    catch (error) { if (error.errcode===5) return; throw error; }
    const now = clock(), previous = lastRun(id,job);
    // If a prior process died, the SQLite reservation is free but the run
    // still says running. Resume on the next wake instead of losing that day.
    const due = dueAt(job,previous.status==="running" ? {} : previous,now);
    if (!due) return;
    const active = ()=>readJob(id)?.generation===job.generation;
    const save = state=>writeLocal(jobFile(id,"run.json"),JSON.stringify(state));
    const state = {generation:job.generation,due:due.toISOString(),last_attempt:now.toISOString(),
      last_success:previous.last_success ?? null,status:"running",issues:[],notified:previous.notified};
    const pending = new Map();
    const check = ()=>{
      if (!active()) throw new Error("Schedule cancelled.");
      const reason = blocked(job);
      if (reason) throw Object.assign(new Error(reason),{reason});
    };
    function alert() {
      const keys = state.issues.map(issue=>issue.source+"."+issue.action);
      if (!readJob(id)?.notifications || keys.every(key=>state.notified?.includes(key))) return;
      try { notify(); state.notified=keys; delete state.notification_failed; }
      catch { state.notification_failed=true; }
    }
    if (!active()) return;
    save(state);
    try {
      let only;
      for (const pause of [0,60000,300000]) {
        if (pause) await wait(pause);
        check();
        readLedger(job.path).close();
        const report = await sync({path:job.path,only,beforeSource:check});
        check();
        for (const source of only ?? []) pending.delete(source);
        for (const [source,action] of issues(report)) pending.set(source,action);
        state.issues = [...pending].map(([source,action])=>({source,action}));
        only = state.issues.filter(item=>item.action==="retry").map(item=>item.source);
        if (!only.length) break;
        if (state.issues.some(item=>item.action!=="retry") && !pause) alert();
        save(state);
      }
      state.status = pending.size ? "attention" : "ok";
      if (!pending.size) {
        state.last_success=clock().toISOString();
        delete state.notified;
      }
    } catch (error) {
      if (!active()) return;
      state.status = error.reason ?? (error.code==="locked" ? "locked" : "unavailable");
      state.issues = [{source:"file",action:state.status}];
    }
    if (!active()) return;
    if (state.status!=="ok") {
      alert();
      state.notified = state.notified?.filter(key=>state.issues.some(i=>key===i.source+"."+i.action));
    }
    save(state);
    return state;
  } finally { gate.close(); }
}

// No interactive login, raw error payload or account information in OS logs.
if (process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
  try { await runScheduled(process.argv[2]); }
  catch { process.exitCode=1; }
}
