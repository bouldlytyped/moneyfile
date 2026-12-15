import { createLedger } from "./book/store.mjs";
import {netWorth} from "./book/worth.mjs";
import { applyEdit } from "./fixtures/edits.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {DatabaseSync} from "node:sqlite";
import {bridgeReportText,claimToken,syncBridgeReport} from "./simplefin.mjs";
import {bookCommand} from "./book/commands.mjs";
import {runFileImport} from "./file-import.mjs";
import {syncedAccountSummary} from "./ledger.mjs";
import {periodEntries} from "./spending.mjs";

const access="https://example:fixture@bridge.simplefin.org/simplefin";

test("a card imported before or after SimpleFIN counts once and a confirmed match keeps the original split", async t => {
  const dir = mkdtempSync(join(tmpdir(),"moneyfile-link-"));
  t.after(() => rmSync(dir,{recursive:true}));
  const rows = [["02","Alder Market","-60.00"],["14","Elm Cinema","-23.00"],["15","Alder Market","-40.00"]];
  writeFileSync(join(dir,"card.csv"),"Date,Description,Amount\n" +
    rows.map(([day,payee,amount]) => ["2026-11-"+day,payee,amount].join(",")).join("\n"));
  const transactions = rows.map(([day,payee,amount]) => ({
    id:"bank-"+day, posted:Date.parse("2026-11-"+day+"T19:00:00Z")/1000,payee,amount,
  }));
  const request = async () => Response.json({connections:[],errlist:[],accounts:[{...raw,name:"Card",transactions}]});
  for (const order of ["file first","bank first","separate"]) {
    const path = join(dir,order+".moneyfile");
    createLedger(path).close();
    const sync = options => syncBridgeReport({path,now,request,access,select:()=>"credit_card",...options});
    const run = (cmd,...args) => bookCommand(cmd,args,{},path);
    const review = () => run("review","2026-11").items;
    const total = () => review().reduce((n,r) => n + Number(r.amount_minor),0);
    if (order === "bank first") await sync();
    const account = order === "file first" ? "My own nickname" : "Card";
    await runFileImport("card.csv",{cwd:dir,ledgerPath:path,
      options:{account,kind:"credit_card",sign:"negative",apply:true}});
    const id = run("net-worth").accounts[0].account_id;
    if (order !== "bank first") {
      const revision = run("verify").book_revision;
      let choice;
      await assert.rejects(sync(), error => {
        assert.equal(error.code,"account_choice_required");
        [choice] = error.choices;
        assert.deepEqual(choice.candidates.map(c=>c.id),[id]);
        return true;
      });
      await assert.rejects(sync({chooseAccount:()=>undefined}),/cancelled/);
      await assert.rejects(sync({accountChoices:{[choice.source_id]:"wrong"}}),/Choose an existing/);
      assert.equal(run("verify").book_revision,revision);
      assert.equal(total(),12300);
      if (order === "separate") {
        await sync({accountChoices:{[choice.source_id]:"new"}});
        assert.equal(run("net-worth").accounts.length,2);
        assert.equal(total(),24600);
        assert.equal((await sync()).accounts[0].added,0);
        continue;
      }
      applyEdit(path,"receipt",{lines:[
        {description:"Food",scope:"household",amount_minor:"5000"},
        {description:"Tools",scope:"business",amount_minor:"1000"},
      ]},review()[0].ref);
      applyEdit(path,"categorize",{scope:"business"},review().find(r=>r.payee==="Elm Cinema").ref);
      const linked = await sync({chooseAccount:() => id});
      assert.equal(linked.accounts[0].held_for_review,3);
      assert.equal(linked.accounts[0].linked_account_id,id);
    }
    assert.deepEqual(run("net-worth").accounts.map(a=>a.account_id),[id]);
    assert.equal(total(),12300);
    const holds = run("review").held;
    assert.equal(holds.length,3);
    for (const h of holds) {
      assert.equal(h.candidates.length,1);
      const resolved = applyEdit(path,"overlap",{decision:"duplicate",target:h.candidates[0]},h.evidence_id);
      if (order === "file first" && h.day === "2026-11-02") {
        assert.equal(resolved.before.length,1);
        assert.deepEqual(resolved.after.map(r=>[r.scope,r.amount_minor]),[["household","5000"],["business","1000"]]);
      }
    }
    assert.equal((await sync()).accounts[0].added,0);
    assert.equal(total(),12300);
    assert.equal(run("review").held.length,0);
    if (order === "file first") {
      assert.deepEqual(review().filter(r=>r.scope_id==="business").map(r=>r.amount_minor),["1000","2300"]);
      assert.equal(review()[1].description,"Tools");
      const category = applyEdit(path,"category",{name:"Studio expenses"}).category_id;
      const cinema = review().find(r=>r.payee==="Elm Cinema");
      applyEdit(path,"categorize",{category},cinema.ref);
      const decisions = run("explain",cinema.ref).revisions.at(-1).postings[1].decisions;
      assert.equal(new Set(decisions.map(d=>d.evidence_id)).size,2);
      assert.equal(review().find(r=>r.ref===cinema.ref).scope_id,"business");
      transactions[1].amount = "-24.00";
      await sync();
      assert.equal(total(),12400);
      assert.deepEqual(run("review").held.map(h=>h.day),["2026-11-14"]);
      assert.equal(review().find(r=>r.ref===cinema.ref).scope_id,"household");
      assert.equal(review().find(r=>r.ref===cinema.ref).category_id,category);
      transactions[1].amount = "-23.00";
      await sync();
      assert.equal(run("review").held.length,0);
      assert.equal(review().find(r=>r.ref===cinema.ref).scope_id,"business");
    }
    assert.equal(run("verify").ok,true);
  }
});
const now=new Date("2026-11-29T20:00:00Z"), posted=Number(now)/1000-86400;
const raw={conn_id:"c1",name:"Card",id:"1",currency:"USD",balance:"-210.00","balance-date":posted,transactions:[
  {id:"a",posted,amount:"-130.25",description:"Store",transacted_at:posted-86400,memo:"Counter",mcc:"1234"},
  {id:"b",posted,amount:"100.00",description:"AUTOPAY PAYMENT"},
  {id:"c",posted,amount:"12.00",description:"Credit"},
  {id:"d",posted,amount:"30.00",description:"Purchase refund"},
  {id:"auto",posted,amount:"11.22",description:"Recurring Automatic Payment"},
  {id:"e",posted:0,pending:true,amount:"-2.00",description:"Pending"},
  {id:"future",posted:posted+3*86400,amount:"-42.00",description:"Beyond requested end"},
]};
test("Bridge claim is HTTPS and restricted to official credential endpoints",async()=>{
  const encode=text=>Buffer.from(text).toString("base64");
  await assert.rejects(claimToken(encode("https://example.com/simplefin/claim/x"),()=>assert.fail()),/Expected/);
  const result=await claimToken(encode("https://bridge.simplefin.org/simplefin/claim/demo"),async(url,opts)=>{
    assert.equal(opts.method,"POST");assert.equal(opts.redirect,"error");
    return new Response(access);
  });
  assert.equal(result,access);
});
test("two selected cards import once, preserve corrections, classify payments and report unconfirmed history",async t=>{
  const dir=mkdtempSync(join(tmpdir(),"moneyfile-bridge-"));
  let db;
  t.after(()=>{ db?.close(); rmSync(dir,{recursive:true}); });
  const path=join(dir,"book.sqlite");
  createLedger(path).close();
  const data={connections:[{conn_id:"c1",org_name:"One"},{conn_id:"c2",org_name:"Two"}],errlist:[],
    accounts:[raw,{...raw,conn_id:"c2",transactions:[]},{...raw,id:"unused",name:"Another account"}]};
  const request=async(url,opts)=>{
    assert.equal(url.username,"");assert.equal(url.password,"");
    assert.equal(opts.headers.Authorization,"Basic "+Buffer.from("example:fixture").toString("base64"));
    assert.equal(url.searchParams.get("version"),"2");
    return Response.json(data);
  };
  const options={path,now,request,access};
  await assert.rejects(syncBridgeReport(options),/Finish SimpleFIN setup/);
  const select = name => name.endsWith("Card") ? "credit_card" : undefined;
  const setup = await syncBridgeReport({...options,select});
  assert.equal(setup.linked,2);
  assert.equal(setup.available,1);
  assert.match(bridgeReportText(setup,{setup:true}),/Linked 2 accounts[\s\S]*Synced 2 accounts[\s\S]*5 added[\s\S]*1 account skipped/);
  db=new DatabaseSync(path);
  const purchase=periodEntries(db,"2026-11-01","2026-11-30").find(r=>r.payee==="Store");
  const [entry]=bookCommand("transactions",[],{details:true,payee:"Store"},path).transactions;
  assert.deepEqual(entry.details,{transacted_at:"2026-11-27T20:00:00.000Z",memo:"Counter",mcc:"1234"});
  assert.equal(entry.day,"2026-11-28");
  applyEdit(path,"categorize",{scope:"business"},purchase.ref);
  const refresh = await syncBridgeReport(options);
  assert.equal(refresh.linked,0);
  assert.equal(refresh.available,1);
  assert.match(bridgeReportText(refresh),/0 added, 0 updated[\s\S]*1 account available to add/);
  const entries=periodEntries(db,"2026-11-01","2026-11-30");
  assert.deepEqual(Object.fromEntries(entries.map(e=>[e.payee,[e.label,e.cents]])),{
    Store:["business",13025],"AUTOPAY PAYMENT":["transfer",-10000],"Recurring Automatic Payment":["transfer",-1122],
    Credit:["review",-1200],"Purchase refund":["household",-3000]});
  assert.equal(db.prepare("SELECT count(*) n FROM current_coverage").get().n,0);
  assert.match(syncedAccountSummary(path),/SimpleFIN/);
  assert.equal(netWorth(db,"2026-12-31").known_subtotal_minor,"-42000");
  const revision=db.prepare("SELECT revision FROM sync_state").get().revision;
  data.errlist.push({msg:"Reconnect at the Bridge"});
  await assert.rejects(syncBridgeReport(options),/Reconnect/);
  assert.equal(db.prepare("SELECT revision FROM sync_state").get().revision,revision);
});
