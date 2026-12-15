import test from "node:test";
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {DatabaseSync} from "node:sqlite";
import {mkdtempSync,rmSync,readFileSync,renameSync,copyFileSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {backups} from "./book/backup.mjs";
import {saveSnapshot} from "./ledger.mjs";
import {createLedger,openLedger} from "./book/store.mjs";
import {createProtected} from "./book/protection.mjs";
import {scheduleId,configureSchedule,jobFile,scheduleStatus,readJob} from "./book/schedule.mjs";
import {jobDefinition} from "./book/schedule-native.mjs";
import {runScheduled} from "./book/scheduled-sync.mjs";
import {loginChanged,syncHealth,trackSync} from "./book/sync-health.mjs";
import {bookCommand} from "./book/commands.mjs";
import {syncAll} from "./sync-all.mjs";

const start = new Date(2026,11,4,7);
const day = (d,hour=7) => new Date(2026,11,d,hour);
const ok = {ok:true,banks:[],errors:[],quotes:[]};
function fixture(t,encrypted=false) {
  const dir=mkdtempSync(join(tmpdir(),"moneyfile-daily-"));
  const env={HOME:dir,USERPROFILE:dir,XDG_DATA_HOME:dir,LOCALAPPDATA:dir};
  const prior=Object.keys(env).map(key=>[key,process.env[key]]);
  Object.assign(process.env,env);
  t.after(()=>{
    for (const [key,value] of prior) {
      if (value===undefined) delete process.env[key];
      else process.env[key]=value;
    }
    rmSync(dir,{recursive:true,force:true});
  });
  const path=join(dir,"Household & studio.moneyfile"), id=scheduleId(path);
  if (encrypted) {
    const db=createLedger();
    try { createProtected(path,db,label=>label.startsWith("Save this recovery") ? label.split("\n")[1] : "synthetic passphrase"); }
    finally { db.close(); }
  } else createLedger(path).close();
  const calls=[], alerts=[];
  const native=(...args)=>calls.push(args);
  const configure=(action="daily",flags={})=>configureSchedule(path,action,flags,{native,now:start});
  const run=(when,options={})=>runScheduled(id,{clock:()=>when,notify:(...args)=>alerts.push(args),
    wait:async()=>assert.fail("unexpected retry"),sync:async()=>ok,...options});
  return {dir,path,id,calls,alerts,configure,run};
}

test("daily schedule is opt in, local, validates options, rolls back a failed update and can be removed while missing",async t=>{
  const {path,id,calls,configure,run}=fixture(t);
  assert.deepEqual(configure("status"),{enabled:false});
  for (const options of [{time:"24:00"},{time:"3:5"},{notifications:"yes"}])
    assert.throws(()=>configure("daily",options));
  assert.equal(calls.length,0);
  const status=configure("daily",{time:"08:05",notifications:"off"});
  assert.equal(status.notifications,false);
  assert.equal(status.next_run,new Date(2026,11,4,8,5).toISOString());
  assert.deepEqual(calls,[[id,"08:05"]]);
  assert.equal(bookCommand("status",[],{},path).schedule.time,"08:05");
  assert.throws(()=>configureSchedule(path,"daily",{time:"11:45"},{native:(_,time)=>{
    if (time==="11:45") throw Error("fixture scheduler failure");
  }}),/fixture scheduler/);
  assert.equal(readJob(id).time,"08:05");
  assert.equal(await run(start),undefined);
  renameSync(path,path+".old");
  assert.equal(configure("status").status,"missing");
  assert.equal(configure("off").enabled,false);
  assert.equal(await run(day(6)),undefined);
  assert.deepEqual(calls.at(-1),[id,null]);
  assert.equal(readJob(id),null);
});

test("worker catches up once, skips overlapping and duplicate launches, and retries only temporary errors",async t=>{
  const {path,id,alerts,configure,run}=fixture(t);
  configure();
  assert.equal(await run(start),undefined);
  const waits=[],attempts=[];
  const when=day(8,4);
  const result=await run(when,{
    wait:async ms=>waits.push(ms),
    async sync(options) {
      assert.equal(options.path,path);
      attempts.push(options.only);
      assert.equal(await run(when),undefined);
      if (attempts.length===3) return ok;
      return {...ok,ok:false,errors:[{source:"mercury",message:"private detail"}]};
    },
  });
  assert.deepEqual(attempts,[undefined,["mercury"],["mercury"]]);
  assert.deepEqual(waits,[60000,300000]);
  assert.equal(result.last_success,when.toISOString());
  assert.equal(result.due,day(7,6).toISOString());
  assert.equal(alerts.length,0);
  assert.equal(await run(when),undefined);
  assert.equal((await run(day(8))).status,"ok");
  assert.equal(scheduleStatus(path,day(9)).status,"overdue");
  assert.doesNotMatch(readFileSync(jobFile(id,"run.json"),"utf8"),/private detail/);
});

test("login, account choice and incomplete results alert once until resolved without exposing financial details",async t=>{
  const {path,id,alerts,configure,run}=fixture(t);
  configure();
  await run(day(5));
  const sync=async()=>({...ok,ok:false,
    errors:[{source:"robinhood",action:"login",message:"secret"},{source:"mercury",code:"account_choice_required",choices:["private"]}],
    banks:[{source:"simplefin",missing:1}],quotes:[{symbol:"stock:ABC",status:"last known",action:"prices"}]});
  for (const d of [6,7]) {
    const result=await run(day(d),{sync});
    assert.equal(result.status,"attention");
    assert.equal(result.last_success,day(5).toISOString());
    assert.deepEqual(result.issues.map(i=>i.action),["login","match","review","prices"]);
  }
  assert.deepEqual(alerts,[[]]);
  assert.doesNotMatch(readFileSync(jobFile(id,"run.json"),"utf8"),/secret|private|ABC/);
  await run(day(8));
  await run(day(9),{sync});
  assert.equal(alerts.length,2);
  configure("daily",{notifications:"off"});
  await run(day(10),{sync});
  assert.equal(alerts.length,2);
  assert.equal(scheduleStatus(path,day(10)).status,"attention");
});

test("moved or replaced ledgers fail closed before contacting any provider",async t=>{
  const {path,configure,run,alerts}=fixture(t);
  configure();
  const sync=()=>assert.fail("unexpected fetch");
  renameSync(path,path+".backup");
  assert.equal((await run(day(5),{sync})).status,"missing");
  copyFileSync(path+".backup",path);
  assert.equal((await run(day(6),{sync})).status,"replaced");
  assert.equal(alerts.length,2);
});

test("encrypted jobs require explicit remembered access even with a cached session",{skip:!DatabaseSync.prototype.serialize},t=>{
  const {configure,calls}=fixture(t,true);
  assert.throws(()=>configure(),/moneyfile remember/);
  assert.equal(calls.length,0);
});

test("health is scoped to the file, survives failure and never records private exception data",async t=>{
  const {path}=fixture(t);
  const attempt=(when,fn)=>trackSync(path,"simplefin",fn,()=>when);
  const before=readFileSync(path);
  await attempt(start,()=>null);
  assert.deepEqual(syncHealth(path),[]);
  await attempt(start,()=>({accounts:[{}]}));
  assert.equal(syncHealth(path,day(5))[0].stale,false);
  assert.equal(syncHealth(path,day(6))[0].stale,true);
  await attempt(day(6),()=>({accounts:[{}],missing:1}));
  assert.equal(syncHealth(path)[0].status,"partial");
  await assert.rejects(attempt(day(7),()=>{throw Object.assign(Error("secret"),{bankAction:"connect"});}));
  const [row]=syncHealth(path,day(7));
  assert.deepEqual(row,{source:"simplefin",status:"attention",action:"connect",stale:true,
    last_attempt:day(7).toISOString(),last_success:start.toISOString()});
  assert.deepEqual(readFileSync(path),before);
  loginChanged(path,"simplefin",false);
  assert.equal(syncHealth(path)[0].status,"disconnected");
  renameSync(path,path+".old");
  copyFileSync(path+".old",path);
  assert.deepEqual(syncHealth(path),[]);
});

test("persistent network errors alert only after retries and failures to notify stay visible",async t=>{
  const {configure,run,alerts}=fixture(t);
  configure();
  const waits=[];
  const options={sync:async()=>({...ok,ok:false,errors:[{source:"mercury",message:"offline"}]}),
    wait:async ms=>{assert.equal(alerts.length,0);waits.push(ms);}};
  const first=await run(day(5),{...options,notify:()=>{throw Error("no display");}});
  assert.equal(first.notification_failed,true);
  assert.deepEqual(waits,[60000,300000]);
  await run(day(6),options);
  assert.equal(alerts.length,1);
});

test("aggregate retries skip successful banks and price sources",async t=>{
  const {path}=fixture(t);
  const seen=[];
  const report=await syncAll({path,only:["mercury"],lock:fn=>fn(),
    bank:name=>{seen.push(name);return {accounts:[]};},prices:()=>assert.fail("unexpected prices")});
  assert.equal(report.ok,true);
  assert.deepEqual(seen,["mercury"]);
});

test("native job definitions use explicit user-session arguments and catch-up triggers",t=>{
  const {dir,id}=fixture(t);
  const mac=jobDefinition("darwin",id,"07:05","/My & Tools/node","/app /sync.mjs");
  assert.match(mac.plist,/My &amp; Tools/);
  assert.match(mac.plist,/Hour<\/key><integer>7.*Minute<\/key><integer>5/);
  if (process.platform==="darwin") {
    const file=join(dir,"job.plist");
    writeFileSync(file,mac.plist);
    execFileSync("/usr/bin/plutil",["-lint",file]);
  }
  const linux=jobDefinition("linux",id,"07:05","/My % Tools/node","/home/$user/worker.mjs");
  assert.ok(linux.service.includes('"/My %% Tools/node" "/home/$$user/worker.mjs"'));
  assert.match(linux.timer,/OnCalendar=.*07:05:00\nPersistent=true/);
  const windows=jobDefinition("win32",id,"07:05","C:\\Sam's Tools\\node.exe","C:\\App Folder\\worker.mjs");
  assert.match(windows.script,/Sam''s Tools/);
  assert.match(windows.script,/StartWhenAvailable/);
  assert.match(windows.script,/LogonType Interactive/);
});

test("mixed failures notify once and a disabled job cannot retry",async t=>{
  const {configure,run,alerts}=fixture(t);
  configure();
  let runs=0;
  const sync=async()=>++runs===1 ? {...ok,ok:false,errors:[
    {source:"robinhood",action:"login"},{source:"mercury",message:"offline"}]} : ok;
  const result=await run(day(6),{sync,wait:async()=>assert.equal(alerts.length,1)});
  assert.equal(result.status,"attention");
  assert.deepEqual(result.issues,[{source:"robinhood",action:"login"}]);
  assert.equal(alerts.length,1);
  runs=0;
  await run(day(7),{sync,wait:async()=>configure("off")});
  assert.equal(runs,1);
  assert.equal(configure("status").enabled,false);
});

test("a standalone scheduled process uses its bound file with no matching default or connected banks",async t=>{
  const {configure,id,path}=fixture(t);
  configure();
  const {fileURLToPath}=await import("node:url");
  const worker=fileURLToPath(new URL("./book/scheduled-sync.mjs",import.meta.url));
  const file=jobFile(id,"schedule.json");
  const job=readJob(id);
  job.created="2001-01-01T00:00:00Z";
  job.notifications=false;
  writeFileSync(file,JSON.stringify(job));
  const result=execFileSync(process.execPath,[worker,id],{env:{...process.env,MONEYFILE_LEDGER_PATH:path+".does-not-exist"}});
  assert.equal(result.length,0);
  assert.equal(scheduleStatus(path).status,"ok");
});

test("a missing backup drive prompts for attention without retrying or leaking its path",async t=>{
  const {path,dir,id,alerts,configure,run} = fixture(t);
  configure();
  const directory = join(dir,"Private snapshots");
  backups(path,["set"],{directory,keep:"7"});
  renameSync(directory,directory+".away");
  const sync = () => syncAll({path,connection:"mercury",lock:fn=>fn(),
    bank:source=>trackSync(path,source,()=>{
      const db = openLedger(path);
      try { saveSnapshot(db,{start:"2026-01-01",end:"2026-01-31",revision:0},[]); }
      finally { db.close(); }
      return {accounts:[]};
    })});
  const result = await run(day(5),{sync});
  assert.deepEqual(result.issues,[{source:"mercury",action:"backup"}]);
  assert.equal(syncHealth(path)[0].action,"backup");
  assert.equal(alerts.length,1);
  assert.doesNotMatch(readFileSync(jobFile(id,"run.json"),"utf8"),/Private snapshots/);
  renameSync(directory+".away",directory);
  assert.equal((await run(day(6),{sync})).status,"ok");
  assert.equal(backups(path,["list"]).snapshots.length,1);
});
