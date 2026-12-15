import test from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {mkdtempSync,readFileSync,renameSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {bookCommand} from "./book/commands.mjs";
import {transactionId} from "./book/store.mjs";
import {openLedger,saveSnapshot} from "./ledger.mjs";
import {applyEdit,legacyRules} from "./fixtures/edits.mjs";
import {createFixture} from "./fixtures/test-ledger.mjs";

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(),"moneyfile-category-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const path = join(dir,"test.moneyfile");
  createFixture(path);
  const run = (cmd,args=[],flags={})=>bookCommand(cmd,args,flags,path);
  const apply = (...args)=>applyEdit(path,...args);
  const create = (name,kind)=>apply("category",{name,kind}).category_id;
  const usage = id=>run("category",["usage",id]);
  const cli = (...args)=>{
    const result = spawnSync(process.execPath,["bin/moneyfile.mjs",...args,"--json"],{
      encoding:"utf8",env:{...process.env,MONEYFILE_LEDGER_PATH:path},
    });
    assert.equal(result.status,0,result.stderr);
    return JSON.parse(result.stdout);
  };
  return {path,dir,run,apply,create,usage,cli};
}

const card = (key,line)=>transactionId("gold-card",key,line);
const cinema = card("nov-cinema"), refund = card("nov-refund");
const home = card("nov-hardware",1), studio = card("nov-hardware",2);

test("category trends net refunds, count split purchases once, and explain only matching lines",t=>{
  const {apply,create,cli,run}=setup(t);
  const id=create("Takeout");
  for (const ref of [home,studio,refund]) apply("categorize",{category:id},ref);
  const overview=cli("trends","--scope","all");
  assert.ok(!("categories" in overview.months[0]));
  assert.ok(cli("describe","trends").fields.includes("category"));
  const history=cli("trends","--category","takeOUT","--scope","all");
  assert.equal(history.category.category_id,id);
  assert.equal(history.monthly_average_minor,"5000");
  assert.deepEqual(history.months.map(m=>[m.amount_minor,m.transaction_count,m.positive_count,m.average_minor]),[
    ["10000",2,1,"12000"],["0",0,0,null],
  ]);
  const {entries,page}=cli("explain",history.months[0].explain_ref).periods[0];
  assert.equal(page.total,3);
  assert.deepEqual(entries.map(e=>e.ref),[home,studio,refund]);
  assert.deepEqual(cli("explain",history.months[1].explain_ref).periods[0].entries,[]);
  const household=cli("trends","--category",id).months[0];
  assert.equal(household.amount_minor,"6000");
  assert.equal(household.average_minor,"8000");
  const income=create("Takeout","income");
  assert.throws(()=>run("trends",[],{category:"Takeout"}),/by ID/);
  assert.equal(run("trends",[],{category:income}).months[0].amount_minor,"0");
  assert.throws(()=>run("trends",[],{category:"Uncategorized"}),/expense or income/);
  assert.throws(()=>run("trends",[],{category:"Unknown"}),/Unknown category/);
  const uncategorized=run("trends",[],{category:"expense"}).months[0];
  assert.ok(run("explain",[uncategorized.explain_ref]).periods[0].entries.every(e=>e.type==="expense" && e.category_id===null));
  apply("category",{name:"Prepared food"},"rename",id);
  assert.equal(run("trends",[],{category:id}).category.name,"Prepared food");
  assert.throws(()=>run("explain",[history.months[0].explain_ref]),/revision_unavailable/);
});

test("category usage counts split payments once, nets refunds and pages only the lines",t=>{
  const {path,apply,create,cli,usage} = setup(t);
  const id = create("Supplies");
  for (const ref of [home,studio,refund]) apply("categorize",{category:id},ref);
  apply("rule",{id:"shop",payee:"Cedar Hardware",category:id});
  const before = readFileSync(path);
  assert.equal(cli("describe","category").actions.usage.effect,"read");
  const report = cli("category","usage",id,"--limit","1","--offset","1");
  assert.equal(report.transaction_count,2);
  assert.equal(report.line_count,3);
  assert.equal(report.amount_minor,"10000");
  assert.equal(report.page.total,3);
  assert.deepEqual(report.lines.map(l=>l.ref),[studio]);
  assert.deepEqual(report.by_scope.map(s=>[s.scope_id,s.amount_minor]),[["household","6000"],["business","4000"]]);
  assert.deepEqual(report.rules,[{rule_id:"shop",version:1,enabled:1}]);
  assert.deepEqual(readFileSync(path),before);
  const income = create("Sales","income");
  apply("categorize",{category:income},refund);
  assert.equal(usage(income).amount_minor,"2000");
});

test("rename keeps the ID and rule history, releases the old spelling and upgrades only on apply",t=>{
  const {path,apply,create,cli,usage,run} = setup(t);
  const id = create("Gymnastics");
  apply("categorize",{category:id},cinema);
  apply("rule",{id:"sports",payee:"Club",category:id});
  legacyRules(path,4);
  const before = readFileSync(path);
  const preview = cli("category","rename",id,"--input",'{"name":"Youth sports"}');
  assert.equal(preview.previous_name,"Gymnastics");
  assert.equal(preview.usage.transaction_count,1);
  assert.deepEqual(preview.schema_upgrade,{from:4,to:5});
  assert.deepEqual(readFileSync(path),before);
  const saved = cli("apply",preview.token);
  assert.equal(saved.category_id,id);
  assert.deepEqual(cli("apply",preview.token),saved);
  assert.equal(bookCommand("category",["usage",id],{},saved.backup).category.name,"Gymnastics");
  assert.equal(usage(id).history[0].previous_name,"Gymnastics");
  assert.equal(run("transactions",[],{category:id}).transactions[0].lines[0].category,"Youth sports");
  assert.equal(run("rules").rules[0].version,1);
  assert.equal(create(" YOUTH SPORTS "),id);
  assert.notEqual(create("Gymnastics"),id);
  assert.throws(()=>apply("category",{name:"GYMNASTICS"},"rename",id),/already in use/);
  assert.throws(()=>apply("category",{name:"Other"},"rename","expense"),/Built-in/);
  assert.throws(()=>apply("category",{name:"New",kind:"income"},"rename",id),/Only the category name/);
});

test("archive retains history and filtering, removes suggestions and prevents new assignments until restored",t=>{
  const {run,apply,create,cli,usage} = setup(t);
  const id = create("Cinema");
  apply("categorize",{category:id},cinema);
  const suggestion = ()=>run("review").items.find(i=>i.ref===card("oct-cinema")).suggestion;
  assert.equal(suggestion().category,id);
  apply("rule",{id:"movies",payee:"Elm Cinema",category:id});
  assert.throws(()=>run("category",["archive",id]),/movies/);
  apply("rule",{id:"movies",enabled:false});
  const archive = cli("category","archive",id);
  assert.equal(cli("apply",archive.token).archived,true);
  assert.equal(suggestion(),null);
  assert.equal(usage(id).amount_minor,"3000");
  assert.equal(run("transactions",[],{category:id}).page.total,1);
  assert.equal(run("categories").categories.some(c=>c.id===id),false);
  assert.equal(cli("categories","--all").categories.find(c=>c.id===id).state,"archived");
  assert.throws(()=>create("Cinema"),/restore/);
  assert.throws(()=>apply("categorize",{category:id},refund),/category ID/);
  assert.throws(()=>apply("rule",{id:"movies",enabled:true}),/category ID/);
  assert.equal(cli("apply",cli("category","restore",id).token).archived,false);
  assert.equal(usage(id).category.state,"active");
  assert.equal(suggestion().category,id);
  assert.equal(run("rules").rules[0].enabled,0);
});

test("merge moves receipt lines, manual corrections and rule versions atomically across syncs",t=>{
  const {path,run,create,apply,usage,cli} = setup(t);
  const source = create("Electricity"), target = create("Utilities"), final = create("Home");
  for (const ref of [home,cinema]) apply("categorize",{category:source},ref);
  apply("categorize",{category:target},studio);
  apply("rule",{id:"market",payee:"Alder Market",account:"gold-card",direction:"outflow",
    min_amount_minor:"5000",category:source,priority:7,from_day:"2026-01-01",reapply:true});
  apply("rule",{id:"off",account:"gold-card",category:source,description:"bill",description_mode:"contains",enabled:false});
  const original = readFileSync(path);
  const preview = cli("category","merge",source,target);
  assert.equal(preview.backup_on_apply,true);
  assert.equal(preview.changed.length,4);
  assert.equal(preview.destination.before.amount_minor,"4000");
  assert.deepEqual(preview.destination.after,{transaction_count:4,line_count:5,amount_minor:"40000"});
  assert.deepEqual(readFileSync(path),original);
  const saved = cli("apply",preview.token,"--summary");
  assert.equal(saved.changed,undefined);
  assert.equal(saved.book_revision,preview.base_revision+1);
  assert.equal(run("apply",[preview.token]).changed.length,4);
  assert.deepEqual(run("backups",["list"]).snapshots.filter(s=>s.kind==="before-category").map(s=>s.path),[saved.backup]);
  assert.equal(bookCommand("category",["usage",source],{},saved.backup).line_count,4);
  assert.equal(usage(source).category.merged_into,target);
  assert.equal(usage(source).line_count,0);
  assert.equal(usage(target).line_count,5);
  const [active,disabled] = run("rules").rules;
  assert.equal(active.category_id,target);
  assert.equal(active.match_min_amount_minor,"5000");
  assert.equal(active.version,2);
  assert.equal(disabled.category_id,target);
  assert.equal(disabled.match_description_mode,"contains");
  assert.equal(disabled.enabled,0);
  const history = run("explain",[cinema]).revisions;
  assert.deepEqual(history.slice(-2).map(e=>e.postings[1].category_id),[source,target]);
  assert.equal(history.at(-1).postings[1].decisions.find(d=>d.field==="category").origin,"user");
  assert.throws(()=>create("Electricity"),/merged/);
  assert.throws(()=>apply("category",{},"restore",source),/merged/);
  apply("category",{},"merge",target,final);
  assert.equal(usage(source).category.merged_into,final);
  apply("categorize",{scope:"business"},home);
  const db = openLedger(path);
  try {
    const payment = (day,merchant,amount)=>({date:day+"T12:00:00-08:00",type:"PURCHASE",status:"POSTED",merchant,amount});
    saveSnapshot(db,{start:"2026-11-01",end:"2026-12-02",revision:1},[{
      id:"gold-card",kind:"credit_card",name:"Card",rows:new Map([
        ["nov-cinema",payment("2026-11-20","Elm Cinema","35")],
        ["nov-market",payment("2026-11-05","Alder Market","160")],
        ["dec-market",payment("2026-12-02","Alder Market","90")],
      ]),
    }]);
  } finally { db.close(); }
  const refs = usage(final).lines.map(l=>l.ref);
  for (const ref of [home,studio,cinema,card("nov-market"),card("dec-market")]) assert.ok(refs.includes(ref));
  assert.equal(run("verify").ok,true);
});

test("category edits reject stale previews, unsafe merges, dependent undo and missing backups",t=>{
  const {dir,run,create,apply,path} = setup(t);
  const batch = apply("batch",{changes:[{command:"category",input:{name:"Heating"}}]});
  const source = batch.created_categories[0].id;
  const target = create("Utilities"), income = create("Rent","income");
  const merge = (...args)=>run("category",["merge",...args]);
  assert.throws(()=>merge(source,income),/same kind/);
  assert.throws(()=>merge(source,source),/different/);
  assert.throws(()=>merge(source,"loan_fees"),/Built-in/);
  assert.throws(()=>merge(source,"missing"),/Unknown category/);
  assert.throws(()=>apply("batch",{changes:[{command:"category",args:["archive",source]}]}),/Only category creation/);
  const stale = merge(source,target);
  apply("category",{name:"Gas"},"rename",source);
  assert.throws(()=>run("apply",[stale.token]),/stale_preview/);
  assert.throws(()=>run("undo",[String(batch.batch_id)]),/Undo conflict/);
  const blocked = join(dir,"Backups");
  renameSync(blocked,join(dir,"saved"));
  writeFileSync(blocked,"unavailable");
  const before = readFileSync(path);
  const preview = merge(source,target);
  assert.throws(()=>run("apply",[preview.token]),/backup|directory|EEXIST/i);
  assert.deepEqual(readFileSync(path),before);
});
