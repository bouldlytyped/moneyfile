import {randomUUID} from "node:crypto";
import {readFileSync,rmSync} from "node:fs";
import {join,resolve} from "node:path";
import {DatabaseSync} from "node:sqlite";
import {dataDirectory,writeLocal,privateDirectory} from "./platform.mjs";
import {digest,readLedger} from "./store.mjs";
import {fileIdentity} from "./bank-access.mjs";
import {protectionStatus} from "./protection.mjs";
import {nativeSchedule} from "./schedule-native.mjs";

export const scheduleId = path=>digest(resolve(path));
const clockPattern = /^([01]\d|2[0-3]):[0-5]\d$/;
export function jobFile(id,name) {
  if (!/^[a-f0-9]{64}$/.test(id)) throw new Error("Invalid schedule ID.");
  return join(dataDirectory(),"schedules",id,name);
}

function load(id,name) {
  try { return JSON.parse(readFileSync(jobFile(id,name),"utf8")); }
  catch (error) {
    if (error.code==="ENOENT") return null;
    throw new Error("Cannot read local sync schedule. Check the application data directory.");
  }
}

export function readJob(id) {
  const job = load(id,"schedule.json");
  if (job && (typeof job.path!=="string" || scheduleId(job.path)!==id ||
      !job.identity || !clockPattern.test(job.time) || !job.generation))
    throw new Error("Invalid local sync schedule.");
  return job;
}

export function lastRun(id,job) {
  const state = load(id,"run.json");
  return state?.generation===job.generation ? state : {};
}

// Calendar dates, not elapsed 24-hour intervals. One occurrence per local
// day, even if the clock repeats an hour. Coalesce missed days on login.
export function occurrence(time,now,offset=0) {
  const date = new Date(now);
  const [hour,minute] = time.split(":").map(Number);
  date.setDate(date.getDate()+offset);
  date.setHours(hour,minute,0,0);
  return date;
}

export function dueAt(job,state,now) {
  const today = occurrence(job.time,now);
  const due = today > now ? occurrence(job.time,now,-1) : today;
  return due > new Date(state.due ?? job.created) ? due : null;
}

export function blocked(job) {
  try {
    const identity = fileIdentity(job.path);
    if (!identity) return "missing";
    if (identity!==job.identity) return "replaced";
    const status = protectionStatus(job.path);
    if (status.remembered==="changed") return "replaced";
    if (status.protection==="encrypted" && status.remembered!=="on") return "locked";
  } catch { return "unavailable"; }
}

export const scheduleAdvice = {
  missing:"File missing. Restore it or turn off this schedule.",
  replaced:"File changed. Check its identity and set up the schedule again.",
  locked:"Unlock the credential store or enable auto-unlock with moneyfile remember.",
  unavailable:"Cannot open the file. Check access and run moneyfile verify.",
  attention:"Check sync health and Connections.",
  overdue:"Daily sync is overdue. Check the system scheduler and run Sync now.",
  running:"Sync in progress",
};

export function scheduleStatus(path,now=new Date()) {
  const id = scheduleId(path), job = readJob(id);
  if (!job) return {enabled:false};
  const state = lastRun(id,job);
  const due = dueAt(job,state,now);
  const next = occurrence(job.time,now);
  const stalled = state.status==="running" && now-Date.parse(state.last_attempt)>3600000;
  const problem = blocked(job) ?? (stalled || (due && now-due>15*60000) ? "overdue" : undefined);
  return {enabled:true,time:job.time,notifications:job.notifications,
    next_run:(next>now ? next : occurrence(job.time,now,1)).toISOString(),
    last_attempt:state.last_attempt ?? null,last_success:state.last_success ?? null,
    status:problem ?? state.status ?? "scheduled",issues:state.issues ?? [],
    ...(state.notification_failed && {notification_failed:true})};
}

export function scheduleText(status) {
  if (!status.enabled) return "Automatic sync is off.";
  const date = value => new Date(value).toLocaleString();
  return ["Daily at "+status.time+" local time · Notifications "+(status.notifications ? "on" : "off"),
    status.last_attempt && "Last attempt "+date(status.last_attempt),
    status.last_success && "Last success "+date(status.last_success),
    "Next scheduled run "+date(status.next_run),scheduleAdvice[status.status],
    status.notification_failed && "Desktop notification unavailable."].filter(Boolean).join("\n");
}

export function configureSchedule(path,action,options={}, {native=nativeSchedule,now=new Date()}={}) {
  path = resolve(path);
  const id = scheduleId(path);
  if (action==="status") return scheduleStatus(path,now);
  if (!["daily","off"].includes(action)) throw new Error("Use schedule daily, status or off.");
  const config = jobFile(id,"schedule.json");
  privateDirectory(join(dataDirectory(),"schedules",id));
  const gate = new DatabaseSync(jobFile(id,"settings.sqlite"));
  try {
    gate.exec("BEGIN IMMEDIATE");
    const previous = readJob(id);
    if (action==="off") {
      if (previous) {
        native(id,null);
        rmSync(config);
        rmSync(jobFile(id,"run.json"),{force:true});
      }
      return {enabled:false};
    }
    const time = options.time ?? previous?.time ?? "06:00";
    if (!clockPattern.test(time)) throw new Error("Use a local 24-hour time such as 06:00.");
    if (options.notifications!==undefined && !["on","off"].includes(options.notifications))
      throw new Error("Choose --notifications on or off.");
    const notifications = options.notifications===undefined ? previous?.notifications ?? true : options.notifications==="on";
    const job = {path,time,notifications,created:now.toISOString(),generation:randomUUID(),identity:fileIdentity(path)};
    const reason = blocked(job);
    if (reason) throw new Error(scheduleAdvice[reason]);
    readLedger(path).close();
    if (fileIdentity(path)!==job.identity) throw new Error(scheduleAdvice.replaced);
    if (previous && previous.time===time && previous.identity===job.identity && options.time===undefined && options.notifications!==undefined) {
      writeLocal(config,JSON.stringify({...previous,notifications}));
      return scheduleStatus(path,now);
    }
    writeLocal(config,JSON.stringify(job));
    try { native(id,time); }
    catch (error) {
      if (previous) writeLocal(config,JSON.stringify(previous));
      else rmSync(config,{force:true});
      try { native(id,previous?.time ?? null); }
      catch { throw new Error("Scheduler setup failed. Check your OS user scheduler and retry. "+error.message); }
      throw error;
    }
    return scheduleStatus(path,now);
  } finally { gate.close(); }
}
