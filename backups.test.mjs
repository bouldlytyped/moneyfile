import test from "node:test";
import assert from "node:assert/strict";
import {copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {DatabaseSync} from "node:sqlite";
import {backupBook,backups,beforeChange,saveBackup} from "./book/backup.mjs";
import {bookCommand} from "./book/commands.mjs";
import {authenticate,protect,protectionStatus} from "./book/protection.mjs";
import {createLedger,openLedger} from "./book/store.mjs";
import {createFixture} from "./fixtures/test-ledger.mjs";
import {applyEdit,legacyRules} from "./fixtures/edits.mjs";
import {selectFile} from "./book/selection.mjs";
import {saveSnapshot} from "./ledger.mjs";

function profile(dir) {
  mkdirSync(dir,{recursive:true});
  Object.assign(process.env,{HOME:dir,USERPROFILE:dir,XDG_DATA_HOME:dir,LOCALAPPDATA:dir});
}

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(),"moneyfile-backups-"));
  const original = {...process.env};
  profile(dir);
  t.after(()=>{
    for (const key of ["HOME","USERPROFILE","XDG_DATA_HOME","LOCALAPPDATA"]) {
      if (original[key]===undefined) delete process.env[key];
      else process.env[key] = original[key];
    }
    rmSync(dir,{recursive:true,force:true});
  });
  const path = join(dir,"family.daily.moneyfile");
  return {dir,path,run:(cmd,args=[],flags={})=>bookCommand(cmd,args,flags,path)};
}

test("daily rotation protects manual backups and recent safety backups", t=>{
  const {path,dir} = setup(t);
  createLedger(path).close();
  const folder = join(dir,"Family copies");
  assert.deepEqual(backups(path),{keep:0,daily:false,directory:join(dir,"Backups"),
    safety_keep:5,recovery_days:7,snapshot_count:0,total_bytes:0});
  for (const keep of ["-1","0.5","1e2","366",""]) assert.throws(()=>backups(path,["set"],{keep}));
  backups(path,["set"],{directory:folder,keep:"2"});
  const manual = saveBackup(path).destination;
  const named = saveBackup(path,join(folder,"special.moneyfile")).destination;
  function snapshot(day,reason) {
    const db = openLedger(path);
    try {
      db.exec("BEGIN IMMEDIATE");
      return beforeChange(db,reason,new Date(2026,0,day,12));
    } finally { db.close(); }
  }
  const safety = snapshot(1,"rule");
  assert.equal(snapshot(1),undefined);
  const first = snapshot(2);
  assert.equal(snapshot(2),undefined);
  const other = first.replace(/\.daily\.[^.]+\.moneyfile$/,".daily.moneyfile");
  copyFileSync(first,other);
  const second = snapshot(3);
  assert.ok(existsSync(first));
  const third = snapshot(4);
  assert.ok(!existsSync(first));
  assert.ok(existsSync(second));
  applyEdit(second,"category",{name:"Saved changes"});
  backups(path,["set"],{keep:"1"});
  assert.ok(existsSync(third));
  const fourth = snapshot(5);
  assert.ok(!existsSync(third));
  const fifth = snapshot(6);
  assert.ok(!existsSync(fourth));
  for (const file of [manual,named,safety,other,second,fifth]) assert.ok(existsSync(file),file);
  const copies = backups(path,["list"]).snapshots;
  assert.equal(copies.length,5);
  assert.ok(copies.every(row=>Number.isFinite(Date.parse(row.created))));
  assert.equal(copies.find(row=>row.path===safety).kind,"before-rule");
  backups(path,["set"],{keep:"0"});
  assert.equal(snapshot(7),undefined);
  assert.ok(existsSync(snapshot(7,"import")));
  backups(path,["reset"]);
  assert.ok(existsSync(fifth));
});

test("safety rotation keeps five recent copies plus the first on seven active days, with daily backups off",t=>{
  const {path,run} = setup(t);
  const db = createLedger(path);
  const days = [];
  try {
    db.exec("BEGIN IMMEDIATE");
    for (const day of [1,3,5,7,9,11,13,15,17]) {
      days.push(Array.from({length:8},(_,hour)=>beforeChange(db,hour%2 ? "rule" : "batch",new Date(2026,1,day,hour))));
    }
  } finally { db.close(); }
  const kept = [...days.slice(-7).map(d=>d[0]),...days.at(-1).slice(-5)];
  const list = run("backups",["list"]);
  assert.deepEqual(list.snapshots.map(s=>s.path).sort(),kept.sort());
  assert.equal(list.snapshot_count,12);
  assert.equal(list.total_bytes,kept.reduce((n,p)=>n+statSync(p).size,0));
  assert.equal(run("backups",["prune"]).remove_count,0);
});

test("rotation spares upgrades, manual, edited, linked, opened, busy and untracked copies",t=>{
  const {path,dir,run} = setup(t);
  createLedger(path).close();
  legacyRules(path,1);
  const edit = i=>applyEdit(path,"rule",{id:"shop",payee:"Shop",scope:"household",priority:i,reapply:true}).backup;
  const upgrade = edit(1);
  assert.match(upgrade,/before-upgrade/);
  const manual = saveBackup(path).destination;
  const first = edit(2), modified = edit(3), linked = edit(4), opened = edit(5), busy = edit(6);
  const copy = first.replace(/\.before-rule\.[^.]+\./,".before-rule.");
  copyFileSync(first,copy);
  applyEdit(modified,"category",{name:"Edit"});
  linkSync(linked,join(dir,"keep.moneyfile"));
  selectFile(opened);
  writeFileSync(busy+"-wal","");
  for (let i=7;i<20;i++) edit(i);
  for (const p of [upgrade,manual,first,modified,linked,opened,busy,copy]) assert.ok(existsSync(p),p);
  assert.equal(run("backups",["prune"],{"include-legacy":true}).remove_count,0);
});

test("pruning old safety copies checks provenance, revision and stale inventories before deleting",t=>{
  const {path,dir,run} = setup(t);
  createLedger(path).close();
  const make = i=>applyEdit(path,"rule",{payee:"Shop",scope:"household",priority:i,reapply:true}).backup;
  const old = [];
  for (let i=0;i<10;i++) {
    profile(join(dir,"previous"+i));
    old.push(make(i));
  }
  profile(dir);
  const other = old[1].replace(/\.before-rule\.[^.]+\./,".before-rule.");
  copyFileSync(old[1],other);
  applyEdit(old[2],"category",{name:"Personal copy"});
  assert.equal(run("backups",["prune"]).remove_count,0);
  const preview = ()=>run("backups",["prune"],{"include-legacy":true});
  const plan = preview();
  assert.equal(plan.remove_count,3);
  assert.equal(plan.legacy_count,9);
  assert.ok(old.every(p=>existsSync(p)));
  const manual = saveBackup(path).destination;
  assert.throws(()=>run("apply",[plan.token]),/stale_preview/);
  assert.ok(old.every(p=>existsSync(p)));
  const result = run("apply",[preview().token]);
  assert.equal(result.removed_count,3);
  assert.equal(result.removed_bytes,plan.remove_bytes);
  assert.equal(run("verify").book_revision,10);
  assert.throws(()=>run("apply",[plan.token]),/stale_preview/);
  assert.ok([old[0],old[2],manual,other,...old.slice(-5)].every(p=>existsSync(p)));
  assert.ok([old[1],old[3],old[4]].every(p=>!existsSync(p)));
  make(11);
  assert.ok(!existsSync(old[5]));
  assert.ok(existsSync(old[0]));
});

test("previews, failed attempts, retries and stale edits respect backup boundaries",t=>{
  const {path,dir,run} = setup(t);
  createLedger(path).close();
  const directory = join(dir,"external disk");
  run("backups",["set"],{directory,keep:"7"});
  const preview = run("category",[],{input:'{"name":"Garden"}'});
  const stale = run("category",[],{input:'{"name":"Travel"}'});
  assert.equal(preview.backup_on_apply,true);
  assert.deepEqual(run("backups",["list"]).snapshots,[]);
  renameSync(directory,directory+".away");
  const apply = () => run("apply",[preview.token]);
  assert.throws(()=>backups(path,["list"]),/folder unavailable/);
  assert.throws(apply,/folder unavailable/);
  assert.equal(run("verify").book_revision,0);
  assert.ok(!existsSync(directory));
  renameSync(directory+".away",directory);
  const receipt = apply();
  assert.equal(bookCommand("verify",[],{},receipt.backup).book_revision,0);
  assert.deepEqual(apply(),receipt);
  assert.throws(()=>run("apply",[stale.token]),/stale_preview/);
  assert.equal(applyEdit(path,"category",{name:"Travel"}).backup,undefined);
  assert.equal(run("backups",["list"]).snapshots.length,1);
  const destination = join(dir,"old.moneyfile");
  writeFileSync(destination+"-wal","old");
  assert.throws(()=>backupBook(path,destination),/side files/);
  assert.ok(!existsSync(destination));
  renameSync(path,path+".old");
  assert.equal(backups(path,["list"]).snapshots[0].path,receipt.backup);
  assert.throws(()=>backups(path,["set"],{keep:"1"}),/missing/);
  createLedger(path).close();
  assert.equal(backups(path).daily,false);
  assert.notEqual(backups(path).directory,directory);
});

test("a bank sync can be the first write of the day",t=>{
  const {path} = setup(t);
  const db = createLedger(path);
  try {
    backups(path,["set"],{keep:"7"});
    saveSnapshot(db,{start:"2026-01-01",end:"2026-01-31",revision:0},[]);
    const [row] = backups(path,["list"]).snapshots;
    assert.equal(bookCommand("verify",[],{},row.path).book_revision,0);
    assert.equal(bookCommand("verify",[],{},path).book_revision,1);
  } finally { db.close(); }
});

test("restore an older encrypted snapshot in a separate profile after a folder handoff",
  {skip:!DatabaseSync.prototype.serialize},t=>{
  const {path,dir,run} = setup(t);
  createFixture(path);
  const check = run("review").items.find(item=>item.payee==="Check awaiting classification");
  applyEdit(path,"categorize",{scope:"household"},check.ref);
  applyEdit(path,"rule",{payee:"Elm Cinema",scope:"business",from_day:"2027-01-01"});
  const password = "Synthetic portable ledger 🌍";
  protect(path,label=>label.startsWith("Save this recovery") ? label.split("\n")[1] : password);
  authenticate(path,()=>password);
  const directory = join(dir,"Dropbox","Moneyfile copies");
  backups(path,["set"],{directory,keep:"1"});
  const before = run("verify");
  const {backup} = applyEdit(path,"category",{name:"Later change"});
  assert.ok(!readFileSync(backup).includes(Buffer.from("Cedar Hardware")));
  assert.equal(run("verify").book_revision,before.book_revision+1);
  const second = join(dir,"other user");
  profile(second);
  const cloud = join(second,"Library","Mobile Documents","com~apple~CloudDocs");
  mkdirSync(cloud,{recursive:true});
  const archive = join(cloud,"Older snapshot.moneyfile");
  copyFileSync(backup,archive);
  const bytes = readFileSync(archive);
  const restored = join(second,"Recovered.moneyfile");
  const partial = join(cloud,"Partial.moneyfile");
  writeFileSync(partial,bytes.subarray(0,100));
  assert.throws(()=>run("restore",[partial,restored]));
  assert.ok(!existsSync(restored));
  assert.deepEqual(run("recent").paths,[]);
  assert.throws(()=>authenticate(archive,()=>"wrong"),/incorrect/);
  authenticate(archive,()=>password);
  const copy = run("restore",[archive,restored]);
  assert.equal(copy.book_revision,before.book_revision);
  assert.equal(copy.ok,true);
  assert.deepEqual(readFileSync(archive),bytes);
  assert.equal(protectionStatus(restored).remembered,"off");
  assert.equal(backups(restored).daily,false);
  assert.equal(bookCommand("rules",[],{},restored).rules.length,1);
  assert.equal(bookCommand("explain",[check.ref],{},restored).revisions.length,2);
  assert.deepEqual(bookCommand("connections",[],{},restored).connections,[]);
  assert.throws(()=>run("restore",[archive,restored]),/new filename/);
});
