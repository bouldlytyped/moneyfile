import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createFixture } from "./fixtures/test-ledger.mjs";
import { applyEdit } from "./fixtures/edits.mjs";
import { createLedger, saveSnapshot } from "./ledger.mjs";
import { transactionId } from "./book/store.mjs";
import { readShorthand } from "./book/cli.mjs";

function setup(t) {
  const root = mkdtempSync(join(tmpdir(),"moneyfile-agent-cli-"));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const path = join(root,"test.moneyfile");
  const bin = fileURLToPath(new URL("./bin/moneyfile.mjs",import.meta.url));
  const invoke = (...args)=>spawnSync(process.execPath,[bin,...args,"--json"],{
    encoding:"utf8",cwd:root,env:{...process.env,HOME:root,USERPROFILE:root,LOCALAPPDATA:root,
      XDG_DATA_HOME:root,MONEYFILE_LEDGER_PATH:path},
  });
  function run(...args) {
    const result = invoke(...args);
    assert.equal(result.status,0,result.stderr);
    return JSON.parse(result.stdout);
  }
  return {path,run,invoke};
}

test("CLI guide, typed options and compact rows retain editable references", t=>{
  const {path,run,invoke} = setup(t);
  createFixture(path);
  applyEdit(path,"note",{note:"Check receipt",needs_review:true},transactionId("home-checking","nov-check"));
  assert.match(run("describe","--guide").guide,/transactions.*--compact/);
  const help = run("describe","transactions");
  assert.equal(help.options.compact,"boolean");
  assert.equal(help.options.status,"string");
  assert.match(invoke("compare","--category","bad").stderr,/--category.*--scope/);
  const full = run("transactions","--details"), small = run("transactions","--details","--compact");
  assert.ok(JSON.stringify(small).length<JSON.stringify(full).length);
  assert.deepEqual(small.page,full.page);
  assert.ok(small.transactions.some(r=>r.needs_review && r.note_ref));
  for (const [i,row] of full.transactions.entries()) {
    const item = small.transactions[i];
    for (const key of ["day","account_id","amount_minor","status","needs_review","details"])
      assert.deepEqual(item[key],row[key],key);
    for (const key of ["transaction_id","note_ref","note","counterpart"])
      if (row[key]) assert.deepEqual(item[key],row[key],key);
    assert.deepEqual(item.lines.map(l=>l.ref),row.lines.map(l=>l.ref));
  }
});

test("context finds earlier payees, nearby activity and opposite amounts without editing", t=>{
  const {path,run} = setup(t);
  const db = createLedger(path);
  try {
    const rows = new Map([
      ["purchase","2025-03-18T16:00:00Z","Art class","-160"],
      ["fee","2025-03-18T16:00:02Z","Processor","-4.80"],
      ["refund","2025-03-19T16:00:00Z","Reimbursement","160"],
      ["later","2025-03-20T17:00:00Z","Processor","-6"],
    ].map(([id,date,merchant,amount])=>[id,{date,merchant,amount,type:"ACH",status:"POSTED"}]));
    saveSnapshot(db,{start:"2025-03-01",end:"2025-03-31",revision:0,fetchedAt:"2025-04-02T12:00:00Z"},
      [{id:"main",name:"Checking",kind:"checking",rows}]);
  } finally { db.close(); }
  const before = readFileSync(path);
  const get = (id,...args)=>run("context",transactionId("main",id),...args).history;
  const near = get("fee","--match","nearby");
  assert.equal(near.length,1);
  assert.equal(near[0].seconds_before,2);
  assert.equal(near[0].exact_ratio_bps,"300");
  assert.deepEqual(get("fee")[0].reasons,["nearby"]);
  assert.deepEqual(get("later").map(r=>r.reasons),[["payee"]]);
  assert.deepEqual(get("later","--match","nearby"),[]);
  assert.equal(get("refund","--match","amount")[0].opposite_amount,true);
  assert.deepEqual(get("refund")[0].reasons,["amount"]);
  assert.deepEqual(readFileSync(path),before);
});

test("read shorthands convert unambiguous dates and typed option names only", t=>{
  const {path,run} = setup(t);
  createFixture(path);
  const date = {command:"transactions",args:["2024-02"]};
  assert.deepEqual(readShorthand(date),{command:"transactions",args:[],flags:{from:"2024-02-01",to:"2024-02-29"}});
  assert.deepEqual(readShorthand({command:"value",args:["2025-10-31"],flags:{scope:"all"}}),
    {command:"value",args:["all"],flags:{"as-of":"2025-10-31"}});
  assert.deepEqual(readShorthand({command:"spending",args:["2026-11"],flags:{group_by:"category"}}).flags,{"group-by":"category"});
  assert.deepEqual(readShorthand({command:"transactions",args:["Shop","2026-11"],flags:{payee:"Shop"}}),
    {command:"transactions",args:[],flags:{payee:"Shop",from:"2026-11-01",to:"2026-11-30"}});
  assert.deepEqual(readShorthand({command:"review",args:["review","2026-11"]}).args,["2026-11"]);
  for (const ambiguous of [{...date,flags:{from:"2024-01-01"}},{...date,command:"apply"},{...date,command:"categorize"},
    {...date,input:{}},{...date,args:["Shop"]},{command:"value",flags:{all:true,retirement:true}},
    {command:"net-worth",flags:{as_of:"2025-01-01","as-of":"2025-01-01"}}])
    assert.equal(readShorthand(ambiguous),ambiguous);
  assert.deepEqual(run("transactions","2026-11"),run("transactions","--from","2026-11-01","--to","2026-11-30"));
  assert.deepEqual(run("net-worth","2026-11-30"),run("net-worth","--as-of","2026-11-30"));
});
