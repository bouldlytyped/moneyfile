import test from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {bookCommand} from "./book/commands.mjs";
import {transactionId} from "./book/store.mjs";
import {createFixture} from "./fixtures/test-ledger.mjs";
import {legacyRules} from "./fixtures/edits.mjs";
import {openLedger, saveSnapshot} from "./ledger.mjs";

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(),"moneyfile-batch-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const path = join(dir,"test.moneyfile");
  createFixture(path);
  const run = (cmd,args=[],input)=>bookCommand(cmd,args,{input:JSON.stringify(input)},path);
  const preview = (...changes)=>run("batch",[],{changes});
  const commit = proposal=>run("apply",[proposal.token]);
  const undo = receipt=>run("undo",[String(receipt.batch_id)]);
  const cli = (args,input)=>{
    const result = spawnSync(process.execPath,["bin/moneyfile.mjs",...args,"--json"],{
      encoding:"utf8",input,env:{...process.env,MONEYFILE_LEDGER_PATH:path},
    });
    assert.equal(result.status,0,result.stderr);
    return JSON.parse(result.stdout);
  };
  return {dir,path,run,preview,commit,undo,cli};
}

const market = transactionId("gold-card","nov-market");
const cinema = transactionId("gold-card","nov-cinema");
const supplies = transactionId("gold-card","nov-hardware",1);
const food = {command:"category",as:"food",input:{name:"Groceries"}};
const rule = {command:"rule",input:{id:"market",payee:"Alder Market",direction:"outflow",
  category:"$food",from_day:"2026-01-01",reapply:true}};
const edit = (ref,input)=>({command:"categorize",ref,input});

test("a saved preview covers the final effect of rules, scopes and split lines in one revision",t=>{
  const {dir,path,run,cli,commit,undo} = setup(t);
  legacyRules(path,3);
  const original = readFileSync(path);
  const file = join(dir,"changes.json");
  const changes = [food,rule,edit(market,{scope:"business"}),edit(supplies,{category:"$food"})];
  writeFileSync(file,JSON.stringify({changes}));
  assert.deepEqual(cli(["describe","batch"]).commands,["category","categorize","rule","transfer"]);
  const preview = cli(["batch","--input",file]);
  assert.deepEqual(preview.schema_upgrade,{from:3,to:4});
  assert.equal(preview.backup_on_apply,true);
  assert.deepEqual(readFileSync(path),original);
  assert.equal(run("backups",["list"]).snapshots.length,0);
  assert.equal(preview.operation_count,4);
  assert.equal(preview.impact.changed_transactions,3);
  assert.equal(preview.rules[0].matching_existing,2);
  const [business,household] = preview.impact.by_scope;
  assert.deepEqual([business.before.spending_minor,business.after.spending_minor],["27000","42000"]);
  assert.deepEqual([household.before.spending_minor,household.after.spending_minor],["44900","29900"]);
  assert.equal(household.after.categories.find(c=>c.name==="Groceries").amount_minor,"18000");
  writeFileSync(file,"[]");
  const receipt = cli(["apply","--input","-"],JSON.stringify(preview));
  assert.deepEqual(receipt.changed,preview.changed);
  assert.equal(receipt.book_revision,preview.base_revision+1);
  assert.equal(receipt.batch_id,receipt.book_revision);
  assert.equal(bookCommand("verify",[],{},receipt.backup).book_revision,preview.base_revision);
  assert.deepEqual(commit(preview),receipt);
  assert.deepEqual(run("backups",["list"]).snapshots.map(s=>s.kind),["before-upgrade"]);

  commit(run("categorize",[cinema],{scope:"business"}));
  const reverse = undo(receipt);
  assert.deepEqual(reverse.changed.map(c=>c.after),receipt.changed.map(c=>c.before));
  writeFileSync(file,JSON.stringify(reverse));
  const done = cli(["apply","--input",file,"--summary"]);
  assert.equal(done.undone_batch_id,receipt.batch_id);
  assert.equal(run("batches").batches[0].undone_at_revision,done.book_revision);
  assert.equal(done.changed,undefined);
  assert.match(done.backup,/before-undo/);
  assert.equal(run("rules").rules[0].enabled,0);
  assert.equal(run("categories").categories.some(c=>c.name==="Groceries"),false);
  assert.equal(run("review",["2026-11"]).items.find(i=>i.ref===cinema).scope,"business");
  assert.throws(()=>undo(receipt),/already been undone/);
  assert.equal(commit(reverse).book_revision,done.book_revision);
  commit(run("categorize",[market],{scope:"business"}));
  assert.equal(run("review",["2026-11"]).items.find(i=>i.ref===market).category_id,"expense");
  assert.equal(commit(run("category",[],food.input)).category_id,receipt.created_categories[0].id);
  assert.ok(run("categories").categories.some(c=>c.name==="Groceries"));
  assert.equal(run("verify").ok,true);
});

test("an invalid item, a conflicting rule or an unavailable backup cannot partially apply a batch",t=>{
  const {dir,path,preview,commit,run} = setup(t);
  legacyRules(path,1);
  const original = readFileSync(path);
  const valid = edit(market,{category:"$food"});
  assert.throws(()=>preview(),/nonempty/);
  assert.throws(()=>preview(food,valid,{command:"batch"}),/item 3/);
  assert.throws(()=>preview(food,valid,edit(cinema,{category:"missing"})),/item 3.*Unknown category/);
  assert.throws(()=>preview(valid,food),/item 1.*alias/);
  assert.throws(()=>preview(food,valid,valid),/item 3.*Repeated/);
  assert.throws(()=>preview(food,rule,rule),/item 3.*Repeated rule/);
  assert.throws(()=>preview(food,rule,{command:"rule",input:{...rule.input,id:"other",category:"expense"}}),/item 3.*Conflicting/);
  assert.throws(()=>run("undo",["1"]),/Unknown batch/);
  const proposal = preview(food,valid);
  assert.deepEqual(proposal.schema_upgrade,{from:1,to:4});
  assert.deepEqual(readFileSync(path),original);
  writeFileSync(join(dir,"Backups"),"unavailable");
  assert.throws(()=>commit(proposal),/backup|directory|EEXIST/i);
  assert.deepEqual(readFileSync(path),original);
});

test("a changed proposal rolls back on apply and stale previews cannot replace newer work",t=>{
  const {run,preview,commit,undo,cli} = setup(t);
  const proposal = cli(["batch","--input","-","--summary"],JSON.stringify([food,rule]));
  assert.equal(proposal.changed,undefined);
  assert.equal(proposal.input,undefined);
  const operation = JSON.parse(Buffer.from(proposal.token,"base64url"));
  operation.input.changes[0].input.name = "Other";
  assert.throws(()=>commit({token:Buffer.from(JSON.stringify(operation)).toString("base64url")}),/stale_preview/);
  assert.equal(run("verify").book_revision,proposal.base_revision);
  assert.equal(run("rules").rules.length,0);
  const stale = preview(edit(cinema,{scope:"business"}));
  const receipt = commit(proposal);
  assert.throws(()=>commit(stale),/stale_preview/);
  const reverse = undo(receipt);
  commit(run("categorize",[market],{scope:"business"}));
  assert.throws(()=>commit(reverse),/stale_preview/);
  assert.throws(()=>undo(receipt),/Undo conflict.*transaction/);
  assert.equal(run("verify").book_revision,receipt.book_revision+1);
});

test("undo protects categories and rules that later edits depend on",t=>{
  const {run,preview,commit,undo} = setup(t);
  const created = commit(preview(food));
  commit(run("categorize",[cinema],{category:created.created_categories[0].id}));
  assert.throws(()=>undo(created),/Undo conflict.*category/);
  const saved = commit(preview({command:"rule",input:{id:"a",payee:"Alder Market",scope:"business"}}));
  commit(run("rule",[],{id:"a",enabled:false}));
  assert.throws(()=>undo(saved),/Undo conflict.*rule/);
});

test("undo stops if an import used a batch rule or a new account default would change the result",t=>{
  const {path,run,preview,commit,undo} = setup(t);
  const moved = commit(preview(edit(market,{scope:"business"})));
  commit(run("account-scope",["gold-card"],{scope:"business"}));
  assert.throws(()=>undo(moved),/Undo conflict.*defaults/);
  const saved = commit(preview({command:"rule",input:{payee:"Elm Cinema",from_day:"2026-12-01",scope:"household"}}));
  const db = openLedger(path);
  try {
    saveSnapshot(db,{start:"2026-12-02",end:"2026-12-02",revision:1},[{
      id:"gold-card",kind:"credit_card",name:"Card",rows:new Map([["new",{
        date:"2026-12-02T15:00:00Z",type:"PURCHASE",status:"POSTED",merchant:"Elm Cinema",amount:"10",
      }]]),
    }]);
  } finally { db.close(); }
  assert.throws(()=>undo(saved),/Undo conflict.*rule/);
  assert.equal(run("verify").ok,true);
});

test("undo restores prior rules and corrections and separates both sides of a transfer",t=>{
  const {run,preview,commit,undo} = setup(t);
  commit(run("rule",[],{...rule.input,category:"expense",amount_minor:"15000",scope:"business"}));
  commit(run("categorize",[cinema],{scope:"business"}));
  const payment = run("transactions").transactions.find(row=>row.day==="2026-11-27");
  const pair = commit(run("unmatch",[payment.transaction_id])).transactions;
  const before = run("review",["2026-11"]).items;
  const receipt = commit(preview(food,rule,edit(cinema,{scope:"household"}),
    {command:"transfer",args:pair}));
  assert.equal(run("review",["2026-11"]).items.filter(i=>pair.includes(i.ref)).length,0);
  assert.equal(run("rules").rules[0].version,2);
  commit(undo(receipt));
  const restored = run("rules").rules[0];
  assert.equal(restored.version,3);
  assert.equal(restored.match_min_amount_minor,"15000");
  assert.equal(restored.scope_id,"business");
  assert.deepEqual(run("review",["2026-11"]).items,before);
  assert.equal(run("verify").ok,true);
});
