import { applyEdit, previewEdit } from "./fixtures/edits.mjs";
import { bookCommand } from "./book/commands.mjs";
import {accountSummary} from "./accounts.mjs";
import {createLedger, openLedger, saveSnapshot, syncWindow} from "./ledger.mjs";
import {change} from "./book/store.mjs";
import {recordPrice} from "./book/observations.mjs";
import {valuation} from "./valuation.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync, rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {observation, manualAccounts} from "./manual.mjs";
import {breakdown} from "./spending.mjs";

test("createAccount requires an unused name and leaves ordinary holding updates available",t=>{
  const dir = mkdtempSync(join(tmpdir(),"moneyfile-create-account-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const path = join(dir,"test.moneyfile");
  const cash = {account:"Pocket",accountType:"Cash",kind:"cash",balance:"25",asOf:"2025-04-03"};
  const create = {...cash,createAccount:true};
  const token = previewEdit(path,"holding",create);
  assert.equal(manualAccounts(cash.asOf,path).length,0);
  const {account_id:id} = bookCommand("apply",[token],{},path);
  assert.ok(id);
  assert.equal(manualAccounts(cash.asOf,path)[0].account_id,id);
  applyEdit(path,"rename",{nickname:"Wallet"},id);
  applyEdit(path,"plan",{kind:"goal",name:"Trip",target:"1000",asOf:cash.asOf});
  for (const account of [" pocket ","WALLET",id,"trip"]) {
    assert.throws(()=>previewEdit(path,"holding",{...create,account,balance:"50"}),/already in use/);
  }
  assert.throws(()=>previewEdit(path,"holding",{...create,createAccount:"yes"}),/true or false/);
  assert.throws(()=>previewEdit(path,"holding",{...create,kind:"quantity"}),/first position/);
  assert.equal(manualAccounts(cash.asOf,path)[0].cash_cents,2500);
  applyEdit(path,"holding",{...cash,account:"Wallet",balance:"40"});
  const [updated] = manualAccounts(cash.asOf,path);
  assert.equal(updated.account_id,id);
  assert.equal(updated.cash_cents,4000);
});

test("manual cash and positions retain dated history and independent holdings", t => {
  const dir = mkdtempSync(join(tmpdir(), "moneyfile-manual-"));
  t.after(() => rmSync(dir, {recursive:true,force:true}));
  const path = join(dir, "book.sqlite");
  const position = {kind:"position", account:"Example IRA", accountType:"Roth IRA", symbol:"AAPL", shares:"100", asOf:"2026-11-01"};
  const save=input=>applyEdit(path,"holding",input);
  const stale=previewEdit(path,"holding",{...position,shares:"1"});
  save(position);
  save({...position,symbol:"MSFT",shares:"0.125",totalCostBasis:"25.12"});
  save({...position,asOf:"2026-12-01",shares:"90"});
  save({...position,asOf:"2026-12-01",shares:"91"});
  save({kind:"cash",account:"Cash",accountType:"Savings",asOf:"2026-11-20",balance:"250.12",apy:"4.25"});
  assert.equal(manualAccounts("2026-11-30",path).find(r=>r.asset==="AAPL").quantity,"100");
  const now=manualAccounts("2026-12-01",path);
  assert.equal(now.length,3);
  assert.equal(now.find(r=>r.asset==="AAPL").quantity,"91");
  assert.equal(now.find(r=>r.asset==="MSFT").basis_cents,2512);
  assert.equal(now.find(r=>r.asset==="USD cash").cash_cents,25012);
  assert.equal(now.find(r=>r.asset==="USD cash").apy,"4.25");
  assert.throws(()=>save({...position,accountType:"Taxable"}),/different type/);
  assert.throws(()=>save({...position,asOf:"2026-02-30"}),/valid date/);
  assert.throws(()=>bookCommand("apply",[stale],{},path),/stale_preview/);
});
test("Quantity-only edits retain original NAV evidence and a newer quote still wins",async t=>{
  const dir = mkdtempSync(join(tmpdir(),"moneyfile-quantity-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const path = join(dir,"quantity.moneyfile");
  const position = {account:"Plan",accountType:"IRA",kind:"position",symbol:"ABC",shares:"2",asOf:"2025-01-01"};
  const update = { ...position,kind:"quantity",shares:"3",asOf:"2025-01-04" };
  const worth = day=>bookCommand("net-worth",[],{"as-of":day},path).accounts[0];
  applyEdit(path,"holding",{...position,totalCostBasis:"30",reportedPricePerShare:"15",navPerShare:"20",reinvestDividends:true});
  const original = worth(position.asOf).refs[0].price_ref;
  assert.throws(()=>previewEdit(path,"holding",{...update,symbol:"NEW"}),/No matching manual position/);
  assert.throws(()=>previewEdit(path,"holding",{...update,navPerShare:"35"}),/only updates/);
  assert.throws(()=>previewEdit(path,"holding",{...update,asOf:"2024-12-31"}),/No matching/);
  applyEdit(path,"holding",update);
  applyEdit(path,"holding",{...update,shares:"4"});
  assert.equal(worth("2025-01-03").amount_minor,"4000");
  const later = worth(update.asOf);
  assert.equal(later.amount_minor,"8000");
  assert.equal(later.refs[0].price_ref,original);
  assert.equal(later.refs[0].price_date,position.asOf);
  assert.equal(later.refs[0].position_date,update.asOf);
  const current = manualAccounts(update.asOf,path)[0];
  assert.equal(current.basis_cents,3000);
  assert.equal(current.reported_price,"15");
  assert.equal(current.reinvest_dividends,1);
  assert.equal(current.nav_as_of,position.asOf);
  const db = openLedger(path);
  try {
    recordPrice(db,change(db,"quote refresh"),"stock","ABC",{price:"25",as_of:"2025-01-03"},Date.parse(update.asOf));
  } finally { db.close(); }
  assert.equal(worth(update.asOf).amount_minor,"10000");
  const report = await valuation({view:"positions"},{path,day:update.asOf});
  assert.equal(report.cents,10000);
  assert.equal(report.rows[0].positions[0].priceDate,"2025-01-03");
});

test("an overview keeps exact payees separate and includes largest unresolved items", () => {
  const entries = [
    {label:"household",payee:"Alder's Example Garage",cents:12750},
    {label:"household",payee:"Alder's Example Garage",cents:-750},
    {label:"review",payee:"Example Savings Bank",cents:4500,date:"2026-11-06"},
  ];
  const report = breakdown({entries,start:"2026-11-01",end:"2026-11-30"});
  assert.match(report,/Alder's Example Garage  \$120\.00 · 2 posted/);
  assert.match(report,/Uncategorized · 2026-11-06 · Example Savings Bank · \$45\.00/);
});

test("account inventory includes both sources independently", t => {
  const dir = mkdtempSync(join(tmpdir(), "moneyfile-inventory-"));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const path = join(dir, "book.sqlite");
  assert.match(accountSummary(path, {details:true}), /No accounts recorded yet/);
  const db = createLedger(path);
  try {
    saveSnapshot(db, syncWindow(db, new Date()), [{id: "gold-card", name: "Gold Card", rows: new Map()}]);
  } finally { db.close(); }
  assert.match(accountSummary(path, {details:true}), /Gold Card · 0 transactions/);
  applyEdit(path,"holding",{kind:"cash", account:"Reserve", accountType:"Savings", balance:"22.33", asOf:"2020-01-01"});
  const combined = accountSummary(path, {details:true});
  assert.match(combined, /Synced from Robinhood[\s\S]+Gold Card/);
  assert.match(combined, /Manually reported[\s\S]+Reserve.*\$22\.33/);
});

test("holding edits keep reported price separate from basis and reject conflicting account types", t => {
  const dir = mkdtempSync(join(tmpdir(),"moneyfile-positions-"));
  t.after(()=>rmSync(dir,{recursive:true}));
  const path=join(dir,"book.sqlite");
  const holding={account:"Test IRA",accountType:"Traditional IRA",kind:"position",asOf:"2026-11-01",shares:"10.125",reportedPricePerShare:"5.40"};
  applyEdit(path,"holding",{...holding,symbol:"AAA",reinvestDividends:true});
  assert.throws(()=>applyEdit(path,"holding",{...holding,accountType:"Savings",symbol:"BBB"}),/different type/);
  assert.equal(manualAccounts(holding.asOf,path).length,1);
  applyEdit(path,"holding",{...holding,symbol:"BBB"});
  assert.deepEqual(manualAccounts(holding.asOf,path).map(r=>[r.reported_price,r.basis_cents,r.reinvest_dividends]),[["5.40",null,1],["5.40",null,null]]);
});

test("crypto quantities stay exact and distinct from shares with the same ticker", t => {
  const dir = mkdtempSync(join(tmpdir(),"moneyfile-crypto-"));
  t.after(() => rmSync(dir,{recursive:true}));
  const path = join(dir,"book.sqlite");
  const input = {account:"Example",accountType:"Investments",asOf:"2020-01-01",kind:"position",symbol:"ABC"};
  const crypto = {...input,units:"0.000000000000000001"};
  const stock = {...input,shares:"15"};
  assert.throws(() => observation({...input,units:"1",shares:"1"}),/omit shares/);
  for (let i=0; i<2; i++)
    for (const input of [crypto,stock]) applyEdit(path,"holding",input);
  assert.equal(manualAccounts(input.asOf,path).length,2);
  const summary = accountSummary(path, {details:true});
  assert.match(summary,/0\.000000000000000001 ABC · total basis unknown/);
  assert.match(summary,/15 shares ABC/);
});

test("a reported plan value includes its holdings and a fund NAV is distinct from price paid", t => {
  const dir = mkdtempSync(join(tmpdir(),"moneyfile-fund-"));
  t.after(() => rmSync(dir, {recursive:true}));
  const path = join(dir,"book.sqlite");
  const plan = {account:"Example plan", accountType:"Retirement plan", asOf:"2020-01-01"};
  const fund = {...plan, kind:"position", symbol:"ABCDE", shares:"10.123456", navPerShare:"12.34"};
  applyEdit(path,"holding",fund);
  assert.match(accountSummary(path), /1 position · priced.*\$124\.92/);
  const total = {...plan, kind:"accountValue", accountValue:"567.89"};
  for (let run = 0; run < 2; run++)
    for (const input of [total,fund]) applyEdit(path,"holding",input);
  const rows = manualAccounts(plan.asOf,path);
  assert.equal(rows.length,2);
  assert.equal(rows.find(r => r.total_cents != null).total_cents,56789);
  const position = rows.find(r => r.asset === "ABCDE");
  assert.equal(position.quantity,"10.123456");
  assert.equal(position.nav_per_share,"12.34");
  assert.equal(position.reported_price,null);
  assert.equal(position.basis_cents,null);
  assert.ok(rows.every(r => r.cash_cents === null));
  assert.deepEqual(manualAccounts("2019-12-31",path),[]);
  const overview = accountSummary(path);
  assert.equal(overview.split(plan.account).length - 1,1);
  assert.match(overview,/1 position/);
  assert.match(overview,/\$567\.89/);
  assert.doesNotMatch(overview,/ABCDE/);
  assert.match(accountSummary(path, {details:true}),/reported account total \$567\.89/);
  assert.match(accountSummary(path, {details:true}),/reported NAV \$12\.34\/share/);
});
