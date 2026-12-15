import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync, readFileSync, rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {bookCommand} from "./book/commands.mjs";
import {accountInventory} from "./accounts.mjs";
import {createLedger, openLedger, saveSnapshot} from "./ledger.mjs";
import {syncAll} from "./sync-all.mjs";
import {bridgeReportText,syncBridgeReport} from "./simplefin.mjs";
import {refreshHoldingPrices} from "./quotes.mjs";
import {createFixture} from "./fixtures/test-ledger.mjs";
import {applyEdit} from "./fixtures/edits.mjs";
import {recordPrice} from "./book/observations.mjs";
import {change} from "./book/store.mjs";

// The noninteractive CLI also runs on Node 22, where the TUI isn't loaded.
const interactive = {skip:Number(process.versions.node.split(".")[0]) < 24};

async function launch(t, {prepare=createFixture, standalone=false, sync=()=>assert.fail("Unexpected sync"), ...services}={}) {
  const {createTestApp} = await import("tui");
  const {homeView} = await import("./home-tui.mjs");
  const {accountsView} = await import("./accounts-tui.mjs");
  const dir = mkdtempSync(join(tmpdir(),"moneyfile-tui-"));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  const path = join(dir,"example.moneyfile");
  prepare(path);
  const inventory = accountInventory(path);
  let quit = false;
  const stop = () => { quit = true; };
  const view = standalone ? accountsView(inventory,stop,path) : homeView(inventory,path,"Help text",stop,{
    sync,readPriceKeyStatus:()=>"missing",...services,
  });
  const app = createTestApp({...view,columns:80,rows:24});
  const press = (...keys) => {
    for (const key of keys) app.press(key);
    return app.screen().join("\n");
  };
  return {app,press,path,stopped:()=>quit};
}

test("Home uses the supplied wordmark only when all five lines fit",interactive,async t=>{
  const previous = process.env.MONEYFILE_PLAIN_LOGO;
  t.after(()=>{
    if (previous === undefined) delete process.env.MONEYFILE_PLAIN_LOGO;
    else process.env.MONEYFILE_PLAIN_LOGO = previous;
  });
  delete process.env.MONEYFILE_PLAIN_LOGO;
  const {app,press} = await launch(t);
  const lines = readFileSync(new URL("./design/brand/terminal/moneyfile.txt",import.meta.url),"utf8")
    .trimEnd().split(/\r?\n/);
  app.resize(46,20); // 42 columns inside the margins
  const {x,y} = app.find("┏━━┳━━┓");
  assert.equal(x,2);
  assert.deepEqual(app.screen().slice(y-1,y+4),lines.map(s=>"  "+s));
  assert.equal(app.cell(x,y).fg,"#d8fa66");
  assert.doesNotMatch(press(),/\x1b|…/);
  for (const [columns,rows] of [[45,20],[46,19]]) {
    app.resize(columns,rows);
    assert.match(press(),/^ +moneyfile$/m);
    assert.equal(app.find("┏━━"),null);
  }
  process.env.MONEYFILE_PLAIN_LOGO = "1";
  app.resize(80,24);
  assert.match(press(),/^ +moneyfile$/m);
  assert.equal(app.find("┏━━"),null);
});

test("Graphite & Citron covers margins, selections, text and editable fields",interactive,async t=>{
  const {app,press} = await launch(t);
  function colors(label,fg,bg="#171a18") {
    const {x,y} = app.find(label);
    const cell = app.cell(x,y);
    assert.equal(cell.fg,fg,label);
    assert.equal(cell.bg,bg,label);
  }
  assert.equal(app.cell(0,0).bg,"#171a18");
  colors("Balances","#f5ffdb","#3b5227");
  colors("[Enter]","#f5ffdb","#3b5227");
  colors("Transactions","#f6f6f0");
  colors("Search all accounts","#a1aa9c");
  press("down");
  colors("Balances","#f6f6f0");
  colors("Search all accounts","#f5ffdb","#3b5227");
  press("enter","/");
  colors("Find","#d8fa66");
  colors("Payee","#a1aa9c");
  app.type("Cedar");
  colors("Cedar","#f6f6f0");
});

test("Home opens an account, one movement, its receipt and history, then returns to the same rows",interactive, async t => {
  const {press,app,path,stopped} = await launch(t);
  const home = press();
  assert.ok(!home.includes(path));
  assert.match(home,/› Balances.*holdings[\s\S]*Transactions[\s\S]*Trends[\s\S]*Sync[\s\S]*Connections +Bank sync · [\s\S]*Settings/);
  assert.doesNotMatch(home,/example\.moneyfile|Last bank sync|Prices fetched|unavailable|net worth details|Agent access|Sync now|\bReview\b/);
  assert.equal(press("n"),home);
  assert.equal(app.find("Search all accounts").x,app.find("Monthly income").x);
  app.resize(55,14);
  assert.doesNotMatch(press(),/…/);
  app.resize(80,24);
  assert.match(press("?","end"),/Command guide[\s\S]*Help text/);
  assert.match(press("escape","enter","end"),/› Robinhood Gold Card[\s\S]*10 transactions/);
  const card = press("enter");
  assert.match(card,/Robinhood Gold Card\s+1 \/ 10/);
  assert.match(card,/Elm Cinema\s+Pending\s+-\$45.00/);
  assert.match(card,/Payment\s+Transfer\s+\+\$280.00/);
  assert.doesNotMatch(card,/Birch Software/);
  const pending = press("enter");
  assert.match(pending,/Pending authorization/);
  assert.doesNotMatch(pending,/c category|Evidence ev_|moneyfile explain/);
  const receipt = press("escape","down","down","down","enter");
  assert.match(receipt,/Cedar Hardware\s+-\$120.00/);
  assert.match(receipt,/Home supplies +\$80.00\s+Uncategorized · Household/);
  assert.match(receipt,/Studio tools +\$40.00\s+Uncategorized · Business/);
  assert.match(receipt,/Person +Alex\s+Card +•••• 0123/);
  assert.doesNotMatch(receipt,/moneyfile explain|Evidence ev_|Source activity|revisions/);
  assert.match(receipt.split("\n").at(-1),/c category   n note   h history   Esc back   q quit/);
  assert.match(press("h"),/Transaction history[\s\S]*Receipt recorded[\s\S]*Source activity/);
  assert.match(press("escape","escape"),/› 2026-11-10\s+Cedar Hardware/);
  app.resize(32,10);
  assert.match(press(),/› 11-10\s+Cedar/);
  assert.match(press("escape"),/› Robinhood Gold Card/);
  assert.match(press("escape"),/moneyfile[\s\S]*› Balances/);
  app.resize(20,8);
  assert.match(press(),/Enlarge terminal/);
  press("q");
  assert.ok(stopped());
});

test("Balances creates the first manual account only after a dated preview and refreshes Home",interactive,async t=>{
  const {press,app,path} = await launch(t,{prepare:path=>createLedger(path).close()});
  assert.match(press(),/Balances +Add a manual account/);
  assert.match(press("down","enter"),/› Add manual account +\[Enter\]/);
  assert.match(press("enter"),/New manual account[\s\S]*› Checking[\s\S]*Savings/);
  assert.match(press("down","enter","enter"),/Account name[\s\S]*Enter a name/);
  app.type("Quiet reserve");
  assert.match(press("enter"),/Quiet reserve · Savings[\s\S]*Current balance in USD/);
  app.type("1,32.41");
  assert.match(press("enter"),/Enter a dollar amount/);
  assert.match(press("escape"),/Quiet reserve/);
  press("enter");
  app.type("$1,032.41");
  const preview = press("enter","shift+enter");
  assert.match(preview,/Quiet reserve\s+Savings · \d{4}-\d\d-\d\d\s+Cash balance +\$1,032.41[\s\S]*Create account/);
  assert.match(press("escape"),/\$1,032.41/);
  assert.equal(accountInventory(path).netWorth.accounts.length,0);
  const balances = press("enter","enter");
  assert.match(balances,/Net worth +\$1,032.41[\s\S]*› Quiet reserve +Savings .*\$1,032.41[\s\S]*n new account/);
  const current = accountInventory(path);
  assert.equal(current.manual[0].day,current.netWorth.as_of);
  assert.equal(current.manual[0].cash_cents,103241);
  assert.equal(current.transactions,null);
  assert.match(press("escape"),/› Balances +Accounts and holdings/);
  assert.doesNotMatch(press(),/No accounts yet|Transactions/);
  const details = press("enter","enter");
  assert.match(details,/Quiet reserve[\s\S]*Savings · Manually reported\s+Balance +\$1,032.41\s+As of[\s\S]*r rename/);
  assert.doesNotMatch(details,/APY unknown/);
});

test("A manual investment can start with one holding and use the existing editor immediately",interactive,async t=>{
  const {press,app,path} = await launch(t,{standalone:true});
  press("n","end","up","up","enter");
  app.type("My nest egg");
  assert.match(press("enter"),/› First holding[\s\S]*Cash balance[\s\S]*Account total[\s\S]*My nest egg · Roth IRA/);
  assert.match(press("enter","escape"),/› First holding/);
  press("enter");
  app.type("qqq");
  press("enter");
  app.type(".625");
  assert.match(press("enter"),/My nest egg[\s\S]*QQQ · 0.625 shares[\s\S]*Create account/);
  assert.equal(accountInventory(path).manual.length,0);
  assert.match(press("enter"),/› My nest egg +Missing price/);
  const [first] = accountInventory(path).manual;
  assert.equal(first.account_type,"Roth IRA");
  assert.equal(first.cash_cents,null);
  assert.equal(first.total_cents,null);
  assert.match(press("enter"),/› QQQ +0.625[\s\S]*e edit/);
  press("e","enter");
  app.type("1");
  assert.match(press("enter","enter"),/› QQQ +1 /);
  assert.equal(accountInventory(path).manual[0].account_id,first.account_id);
});

test("Balances reveals a new zero account and distinguishes investment cash from a reported total",interactive,async t=>{
  const {press,app,path} = await launch(t,{prepare:path=>createLedger(path).close(),standalone:true});
  app.resize(28,10);
  assert.match(press(),/› Add account +\[Enter\]/);
  press("n","down","down","down","enter");
  app.type("Trading");
  press("enter","down","enter");
  app.type("0");
  assert.match(press("enter","enter"),/› Trading +\$0.00[\s\S]*n new +z zeros/);
  assert.match(press("enter"),/Cash .*\$0.00[\s\S]*No positions recorded[\s\S]*e edit/);
  assert.match(press("escape","z"),/All balances are zero[\s\S]*n new[\s\S]*z show zeros/);
  press("n","end","up","enter");
  app.type("Work");
  press("enter","end","enter");
  app.type("500");
  app.resize(80,24);
  assert.match(press("enter"),/401\(k\)[\s\S]*Account total +\$500.00[\s\S]*even when holdings change/);
  assert.match(press("enter","enter"),/Work · 401\(k\)[\s\S]*Reported value .*\$500.00[\s\S]*Cash +—/);
  assert.deepEqual(accountInventory(path).manual.map(r=>[r.account,r.cash_cents,r.total_cents]),
    [["Trading",0,null],["Work",null,50000]]);
});

test("New manual accounts reject provider names and stale previews and allow cancellation",interactive,async t=>{
  const {press,app,path} = await launch(t,{standalone:true});
  const start = press();
  press("n","enter");
  app.type("Robinhood gold card");
  assert.match(press("enter"),/name is already in use/);
  assert.equal(press("escape","escape"),start);
  press("n","enter");
  app.type("Everyday");
  press("enter");
  app.type("42");
  assert.match(press("enter"),/Create account/);
  applyEdit(path,"holding",{account:"Everyday",accountType:"Checking",kind:"cash",balance:"20"});
  assert.match(press("enter"),/file changed/);
  assert.deepEqual(accountInventory(path).manual.map(r=>r.cash_cents),[2000]);
});

test("Balances flags missing balances and prices and identifies excluded accounts once",interactive,async t => {
  const prepare = path => {
    createFixture(path);
    const asOf = "2025-10-01";
    applyEdit(path,"holding",{account:"My IRA",accountType:"IRA",kind:"position",symbol:"ABC",shares:"2",asOf});
    for (let i=1;i<=6;i++) applyEdit(path,"asset",{name:"Car "+i,type:"vehicle",fairMarketValue:"1234",asOf});
  };
  const {app,press} = await launch(t,{prepare});
  assert.doesNotMatch(press(),/\$7,404|Missing balance/);
  const details = press("enter");
  assert.match(details,/Net worth · 4 accounts to check +\$7,404\.00/);
  assert.match(details,/Assets +As of +\$7,404\.00[\s\S]*Not included/);
  assert.match(details,/Robinhood Gold Card +Missing balance/);
  const end = press("end","up");
  assert.match(end,/› My IRA +Missing price/);
  assert.equal(end.match(/My IRA/g).length,1);
  assert.doesNotMatch(end,/My IRA.*\$0\.00/);
  assert.match(press("enter"),/My IRA[\s\S]*r rename/);
  app.resize(28,10);
  assert.match(press("escape"),/4 accounts to check[\s\S]*› My IRA[\s\S]*Missing price/);
  assert.match(press("escape"),/› Balances[\s\S]*Transactions[\s\S]*Settings/);
});

test("Balances includes priced manual holdings without claiming positions or cash are missing",interactive,async t => {
  const prepare = path => {
    for (let i=1;i<=4;i++) applyEdit(path,"holding",{account:"IRA "+i,accountType:"IRA",kind:"position",
      symbol:"ABC",shares:"2",navPerShare:"25",asOf:"2025-12-05"});
    for (let i=1;i<=3;i++) applyEdit(path,"asset",{name:"Car "+i,type:"vehicle",fairMarketValue:"1000",asOf:"2025-12-06"});
  };
  const {app,press} = await launch(t,{prepare});
  const details = press("enter");
  assert.match(details,/Net worth +\$3,200\.00/);
  assert.match(details,/Assets +As of +\$3,200\.00/);
  assert.match(details,/IRA 1 +Prices.*2025-12-05 +\$50\.00/);
  assert.doesNotMatch(details,/incomplete|unknown|before|Missing|to check|Not included/i);
  const heading = app.find("Net worth");
  assert.ok(app.cell(heading.x,heading.y).bold);
});

test("Net worth distinguishes manual mortgage principal from property value and later changes",interactive,async t => {
  const prepare = path => {
    applyEdit(path,"asset",{name:"Primary residence",type:"property",fairMarketValue:"400000",asOf:"2025-12-06"});
    applyEdit(path,"plan",{kind:"mortgage",name:"Home",balance:"150000",asOf:"2025-11-30"});
    applyEdit(path,"plan",{kind:"mortgage",name:"Home",payment:"1200",asOf:"2025-12-12"});
  };
  const {app,press} = await launch(t,{prepare});
  const screen = press("enter");
  assert.match(screen,/Net worth +\$250,000\.00/);
  assert.match(screen,/Assets +As of +\$400,000\.00\s+› Primary residence +Property +2025-12-06 +\$400,000\.00/);
  assert.match(screen,/Debts +As of +-\$150,000\.00\s+Home +Mortgage.*2025-11-30 +-\$150,000\.00\s+Manual principal/);
  app.resize(28,10);
  assert.match(press("end").replace(/\s+/g," "),/Home -\$150,000\.00 As of 2025-11-30 Mortgage · Manual principal/);
});

test("Balances uses the report's rounded share and keeps full and partial values visible",interactive,async t=>{
  const prepare = path => {
    const asOf = "2025-12-01";
    applyEdit(path,"asset",{name:"House",type:"property",fairMarketValue:"101.01",asOf});
    const id = accountInventory(path).netWorth.accounts[0].account_id;
    applyEdit(path,"ownership",{percent:50,asOf},id);
    for (const [symbol,navPerShare] of [["ABC","10"],["XYZ",undefined]])
      applyEdit(path,"holding",{account:"IRA",accountType:"IRA",kind:"position",symbol,shares:"2",navPerShare,asOf});
    applyEdit(path,"plan",{kind:"loan",name:"Car",balance:"30",asOf});
    applyEdit(path,"plan",{kind:"goal",name:"Travel",target:"1000",asOf});
  };
  const {press,app} = await launch(t,{prepare});
  app.resize(150,32);
  const screen = press("enter");
  assert.match(screen,/Net worth · 1 account to check +\$40\.51/);
  assert.match(screen,/Assets .*\$70\.51/);
  assert.match(screen,/House +50% of \$101\.01 .*\$50\.51/);
  assert.match(screen,/IRA +Missing price .*\$20\.00/);
  assert.match(screen,/Debts .*-\$30\.00[\s\S]*Savings goals[\s\S]*Travel .*\$1,000\.00/);
  app.resize(28,10);
  assert.match(press("down").replace(/\s+/g," "),/› House .*\$50\.51.*50% of \$101\.01/);
});

test("Balances includes a transfer once and only when the report counts it",interactive,async()=>{
  const {balanceSheet} = await import("./worth-tui.mjs");
  const account = {account_id:"cash",name:"Cash",amount_minor:"100",full_amount_minor:"100",
    ownership_percent:100,refs:[],missing:[],method:"posted",as_of:"2026-11-12"};
  const report = {accounts:[account],as_of:account.as_of,in_transit_minor:"250",known_subtotal_minor:"100"};
  const before = balanceSheet({...report,transit_included:false},[]);
  assert.deepEqual(before.entries.map(row=>row.name),["Cash"]);
  assert.equal(before.entries[0].section.total,"$1.00");
  const after = balanceSheet({...report,transit_included:true,known_subtotal_minor:"350"},[]);
  assert.deepEqual(after.entries.map(row=>row.name),["Cash","Transfer in transit"]);
  assert.equal(after.entries[0].section.total,after.summary.value);
  assert.equal(after.entries[1].amount,"$2.50");
});

test("An ownership record alone cannot price a missing holding",interactive,async t=>{
  const prepare = path => {
    const asOf = "2025-12-01";
    applyEdit(path,"holding",{account:"Joint",accountType:"Brokerage",kind:"position",symbol:"ABC",shares:"1",asOf});
    applyEdit(path,"ownership",{percent:50,asOf},accountInventory(path).netWorth.accounts[0].account_id);
  };
  const {press} = await launch(t,{prepare});
  const balances = press("enter");
  assert.match(balances,/Net worth .*unavailable[\s\S]*Not included[\s\S]*Joint +Missing price[\s\S]*50% share/);
  assert.doesNotMatch(balances,/\$0\.00|show zeros/);
  const positions = press("enter");
  assert.match(positions,/Known value +—[\s\S]*› ABC +1 +— +—/);
  assert.doesNotMatch(positions,/\$0\.00/);
});

test("Holdings shows known values, keeps cash separate and drills into each observation",interactive,async t=>{
  const prepare = path => {
    const save = item=>applyEdit(path,"holding",{account:"Example IRA",accountType:"Roth IRA",asOf:"2025-12-10",...item});
    save({kind:"position",symbol:"AAA",shares:"12.5000",navPerShare:"24",totalCostBasis:"255",reinvestDividends:true});
    save({kind:"position",symbol:"BBB",shares:"40",navPerShare:"10.50",asOf:"2025-12-09",reinvestDividends:false});
    save({kind:"position",symbol:"CCC",shares:"5",reportedPricePerShare:"13.00"});
    save({kind:"cash",balance:"80",apy:"3.5"});
  };
  const {press,app} = await launch(t,{prepare});
  const holdings = press("enter","enter");
  assert.match(holdings,/Example IRA · Roth IRA +1 \/ 3/);
  assert.match(holdings,/Known value +\$800\.00\s+Cash · 2025-12-10 +\$80\.00/);
  assert.match(holdings,/Holdings +Quantity +Price +Market value\s+› AAA +12\.5 +\$24\.00 +\$300\.00/);
  assert.match(holdings,/BBB +40 +\$10\.50 +\$420\.00\s+CCC +5 +— +—\s+1 position missing a price/);
  assert.doesNotMatch(holdings,/cost basis|reinvestment|13\.00|unknown/i);
  assert.equal(holdings.match(/Example IRA/g).length,1);
  assert.equal(app.find("$300.00").x,app.find("$420.00").x);
  assert.equal(press("shift+enter"),holdings);
  const details = press("enter");
  assert.match(details,/Position details[\s\S]*Held on +2025-12-10[\s\S]*Price source +Reported fund price/);
  assert.match(details,/Total cost basis +\$255.00\s+Reported NAV +\$24.00\s+Dividend reinvestment +On/);
  assert.match(press("escape","down","enter"),/Price date +2025-12-09[\s\S]*Dividend reinvestment +Off/);
  assert.match(press("escape","down","enter"),/Market value +—[\s\S]*No local price[\s\S]*Reported price paid +\$13.00/);
  assert.match(press("escape","b"),/Account breakdown[\s\S]*Cash +\$80.00[\s\S]*APY +3.5%/);
  assert.match(press("escape"),/› CCC/);
  app.resize(28,10);
  assert.match(press("home"),/› AAA +\$300.00\s+12.5 × \$24.00[\s\S]*1 position missing a price/);
  assert.match(press("end","enter","end"),/Reported price paid\s+\$13.00/);
  assert.match(press("escape"),/› CCC/);
  app.resize(80,24);
  press("r");
  app.type("My retirement");
  assert.match(press("enter","enter"),/My retirement[\s\S]*› CCC/);
  assert.match(press("escape"),/› My retirement/);
});

test("Brokerage positions use local quotes, signed shorts and the broker total even with unpriced contracts",interactive,async t=>{
  const prepare = path => {
    const day = "2025-11-01";
    const db = createLedger(path);
    try {
      saveSnapshot(db,{revision:0,start:day,end:day,fetchedAt:day+"T20:00:00Z"},[],undefined,[
        {key:"main",name:"Robinhood Brokerage · Individual",currency:"USD",total:"890",cash:"90",
          breakdown:{Equities:"760",Options:"40"},positions:[
            {kind:"equity",instrument:"DDD",label:"DDD",quantity:"10",side:"short",average:"61.12345"},
            {kind:"option",instrument:"contract",label:"DDD 2026-01-15 100 call",quantity:"1",side:"long",average:null},
          ]},
      ]);
      recordPrice(db,change(db,"quote refresh"),"stock","DDD",{price:"62.50",as_of:"2025-11-02"},Date.parse("2025-11-03"));
    } finally { db.close(); }
  };
  const {press,path} = await launch(t,{prepare,standalone:true});
  const revision = accountInventory(path).netWorth.book_revision;
  const list = press("enter");
  assert.doesNotMatch(list,/e edit/);
  assert.equal(press("e"),list);
  assert.match(press("b"),/Synced from Robinhood · Read only/);
  press("escape");
  assert.match(list,/Reported value · 2025-11-01 +\$890.00\s+Cash +\$90.00/);
  assert.match(list,/› DDD · short +-10 +\$62.50 +-\$625.00/);
  assert.match(list,/DDD 2026-01-15 100 call +1 +— +—\s+1 position missing a price/);
  assert.match(press("enter"),/Side +short\s+Held on +2025-11-01[\s\S]*Price date +2025-11-02\s+Price source +Alpha Vantage \(last known\)\s+Average buy price +\$61.12345/);
  assert.match(press("escape","down","enter"),/Contracts +1[\s\S]*Individual option prices are unavailable/);
  assert.match(press("escape","b"),/Equities +\$760.00\s+Options +\$40.00/);
  assert.equal(accountInventory(path).netWorth.book_revision,revision);
});

test("Reported totals, ownership and separate stock and crypto quotes survive compact navigation",interactive,async t=>{
  const prepare = path=>{
    const save = item=>applyEdit(path,"holding",{account:"Joint",accountType:"Investment",asOf:"2025-12-01",...item});
    save({kind:"accountValue",accountValue:"200"});
    save({kind:"position",symbol:"XYZ",shares:"2",navPerShare:"3"});
    save({kind:"position",symbol:"XYZ",units:"0.123456789012345678"});
    save({kind:"cash",balance:"100"});
    applyEdit(path,"ownership",{percent:50,asOf:"2025-12-01"},accountInventory(path).netWorth.accounts[0].account_id);
    const db = openLedger(path);
    try {
      db.prepare("INSERT INTO crypto_quote_ids VALUES (?,?)").run("XYZ","example-coin");
      const mutation = change(db,"quote refresh");
      recordPrice(db,mutation,"stock","XYZ",{price:"4",as_of:"2025-12-02"},Date.parse("2025-12-03"));
      recordPrice(db,mutation,"coin","example-coin",{price:"10",as_of:"2025-12-02T10:25:30Z"},Date.parse("2025-12-03"));
    } finally {db.close();}
  };
  const {app,press} = await launch(t,{prepare,standalone:true});
  const list = press("enter");
  assert.match(list,/Reported value · 2025-12-01 +\$200.00[\s\S]*50% share +\$100.00/);
  assert.match(list,/› XYZ +2 +\$4.00 +\$8.00\s+XYZ · crypto +0.123456789012345678 +\$10.00 +\$1.23/);
  assert.match(press("enter"),/Unit price +\$4.00[\s\S]*Reported NAV +\$3.00/);
  assert.match(press("escape","down","enter"),/Crypto units +0.123456789012345678[\s\S]*Price source +CoinGecko/);
  app.resize(28,10);
  assert.match(press("escape"),/› XYZ · crypto +\$1.23\s+0.123456789012345678\s+× \$10.00/);
  assert.match(press("b","end"),/reported total already/i);
});

test("Holdings pages through a large portfolio, keeps zero quantities distinct and rounds the account once",interactive,async t=>{
  const prepare = path=>{
    for (let i=0;i<21;i++) applyEdit(path,"holding",{account:"Funds",accountType:"IRA",kind:"position",
      symbol:"F"+String(i).padStart(2,"0"),shares:i ? "0.005" : "0",navPerShare:"1",asOf:"2025-01-01"});
  };
  const {press,app} = await launch(t,{prepare,standalone:true});
  assert.match(press("enter"),/1 \/ 20[\s\S]*› F01[\s\S]*z closed/);
  const list = press("z","home");
  assert.match(list,/Known value +\$0.10[\s\S]*› F00 · closed +0 +— +\$0.00\s+F01 +0.005 +\$1.00 +\$0.01/);
  assert.doesNotMatch(list,/missing a price|F20/);
  assert.match(press("enter"),/Closed position/);
  assert.match(press("escape","pagedown"),/› F1\d /);
  assert.match(press("pageup"),/› F00/);
  assert.match(press("end"),/21 \/ 21[\s\S]*› F20/);
  app.resize(28,10);
  assert.match(press("enter","escape"),/› F20 +\$0.01/);
  assert.match(press("home"),/› F00/);
});

test("Edit holdings previews a new total, preserves fund terms and refreshes Balances under a nickname",interactive,async t=>{
  function prepare(path) {
    applyEdit(path,"holding",{account:"IRA",accountType:"Roth IRA",kind:"position",symbol:"AAA",shares:"2.5",
      totalCostBasis:"15.50",reportedPricePerShare:"6.2",navPerShare:"10",reinvestDividends:false,asOf:"2025-11-10"});
    applyEdit(path,"holding",{account:"IRA",accountType:"Roth IRA",kind:"cash",balance:"5",asOf:"2025-11-10"});
  }
  const {app,press,path} = await launch(t,{prepare});
  press("enter","enter","r");
  app.type("Pension");
  assert.match(press("enter","enter"),/Pension[\s\S]*Known value +\$30.00[\s\S]*e edit/);
  const before = accountInventory(path);
  assert.match(press("e"),/› Change quantity[\s\S]*Add holding[\s\S]*Remove holding/);
  assert.match(press("enter"),/AAA · 2.5 shares[\s\S]*Shares · new total/);
  app.type("3.75");
  assert.doesNotMatch(press("shift+enter"),/Save holding/);
  assert.match(press("enter"),/Shares +2.5 → 3.75[\s\S]*cost basis stays unchanged[\s\S]*Save holding/);
  assert.equal(accountInventory(path).netWorth.book_revision,before.netWorth.book_revision);
  assert.match(press("escape","escape","escape"),/› AAA +2.5 /);
  press("e","enter");
  app.type("3.75");
  press("enter","shift+enter");
  assert.equal(accountInventory(path).netWorth.book_revision,before.netWorth.book_revision);
  assert.match(press("enter"),/Known value +\$42.50[\s\S]*› AAA +3.75 +\$10.00 +\$37.50/);
  const details = press("enter");
  assert.match(details,/Price date +2025-11-10[\s\S]*Total cost basis +\$15.50\s+Reported price paid +\$6.20/);
  assert.match(details,/Dividend reinvestment +Off/);
  const after = accountInventory(path);
  assert.equal(after.netWorth.accounts.length,1);
  assert.equal(after.netWorth.accounts[0].account_id,before.netWorth.accounts[0].account_id);
  assert.equal(after.netWorth.accounts[0].refs[0].price_ref,before.netWorth.accounts[0].refs[0].price_ref);
  assert.equal(after.manual.find(r=>r.asset==="AAA").day,after.netWorth.as_of);
  assert.match(press("escape","escape"),/Net worth +\$42.50[\s\S]*› Pension .*\$42.50/);
});

test("Add and remove holdings keep crypto distinct, protect existing positions and allow restoring zeroes",interactive,async t=>{
  const prepare = path=>applyEdit(path,"holding",{account:"My IRA",accountType:"IRA",kind:"accountValue",
    accountValue:"500",asOf:"2025-11-01"});
  const {app,press,path} = await launch(t,{prepare,standalone:true});
  assert.match(press("enter"),/No positions recorded[\s\S]*e edit/);
  assert.match(press("e","enter"),/Add holding[\s\S]*› Shares/);
  app.type("qqq");
  press("enter");
  app.type("0");
  assert.match(press("enter"),/quantity above zero/);
  app.press("backspace");
  app.type("4.125");
  assert.match(press("enter"),/QQQ · .*[\s\S]*Shares +4.125[\s\S]*reported account total stay unchanged/);
  assert.match(press("enter"),/Reported value .*\$500.00[\s\S]*› QQQ +4.125 +— +—/);
  press("e","down","enter");
  app.type("qqq");
  assert.match(press("enter"),/Already held/);
  app.resize(28,10);
  assert.match(press("down","enter"),/Crypto units · new total/);
  app.type("0.000000000000000001");
  assert.match(press("enter","enter"),/› QQQ · crypto[\s\S]*0.000000000000000001/);
  const stored = ()=>accountInventory(path).manual.filter(r=>r.quantity!=null).map(r=>[r.asset,r.quantity]);
  assert.deepEqual(stored(),[["QQQ","4.125"],["crypto/QQQ","0.000000000000000001"]]);
  assert.match(press("e","end","enter"),/Remove holding[\s\S]*0.000000000000000001 → 0/);
  assert.match(press("escape","escape"),/› QQQ · crypto/);
  assert.notEqual(stored()[1][1],"0");
  app.resize(80,24);
  const list = press("e","end","enter","enter");
  assert.match(list,/1 \/ 1[\s\S]*› QQQ +4.125[\s\S]*z closed/);
  assert.doesNotMatch(list,/QQQ · crypto/);
  assert.deepEqual(stored(),[["QQQ","4.125"],["crypto/QQQ","0"]]);
  assert.match(press("z","end","e","enter"),/Restore holding[\s\S]*Crypto units/);
  app.type(".25");
  assert.match(press("enter","enter"),/› QQQ · crypto +0.25/);
  assert.deepEqual(stored(),[["QQQ","4.125"],["crypto/QQQ","0.25"]]);
  assert.match(press("escape"),/› My IRA +2 positions .*\$500.00/);
});

test("Closing the last holding keeps the correct account open even when its balance becomes zero",interactive,async t=>{
  function prepare(path) {
    const info = {account:"My IRA",accountType:"IRA",asOf:"2025-01-01"};
    applyEdit(path,"holding",{...info,kind:"position",symbol:"A",shares:"5",navPerShare:"10"});
    applyEdit(path,"holding",{...info,kind:"cash",balance:"0"});
    applyEdit(path,"asset",{name:"Home",type:"property",fairMarketValue:"4000",asOf:info.asOf});
  }
  const {press,path} = await launch(t,{prepare,standalone:true});
  assert.match(press("enter","e","end","enter","enter"),/My IRA[\s\S]*No open positions[\s\S]*z closed/);
  assert.match(press("escape"),/Net worth +\$4,000.00[\s\S]*› My IRA +0 positions .*\$0.00/);
  assert.match(press("enter","z","enter"),/Closed position/);
  assert.equal(bookCommand("net-worth",[],{"as-of":"2025-01-01"},path).known_subtotal_minor,"405000");
  assert.equal(accountInventory(path).netWorth.known_subtotal_minor,"400000");
});

test("Manual holding changes reject invalid quantities and stale previews",interactive,async t=>{
  const input = {account:"Savings plan",accountType:"IRA",kind:"position",symbol:"AAA",shares:"2",asOf:"2025-10-01"};
  const {press,app,path} = await launch(t,{prepare:path=>applyEdit(path,"holding",input),standalone:true});
  press("enter","e","enter");
  app.type("-2");
  assert.match(press("enter"),/nonnegative/);
  press("escape","enter");
  app.type("2.00");
  assert.match(press("enter"),/different quantity/);
  press("escape","enter");
  app.type("3");
  assert.match(press("enter"),/Save holding/);
  applyEdit(path,"holding",{...input,shares:"4"});
  assert.match(press("enter"),/file changed/i);
  assert.equal(accountInventory(path).manual[0].quantity,"4");
  assert.match(press("enter","e","end","enter"),/file changed/i);
  assert.equal(accountInventory(path).manual[0].quantity,"4");
});

test("global payee search keeps its filter across detail and lets the user type q",interactive, async t => {
  const {app,press,stopped} = await launch(t);
  app.resize(110,30);
  assert.match(press("down","enter"),/All accounts\s+1 \/ 15/);
  press("down","/");
  app.type("CeDAR");
  assert.match(press("enter"),/1 \/ 2[\s\S]*Cedar Hardware\s+Robinhood Gold Card/);
  assert.match(press("down","enter","escape"),/2 \/ 2[\s\S]*› 2026-10-10\s+Cedar Hardware/);
  assert.match(press("escape"),/2 \/ 15/);
  press("/");
  app.type("q");
  assert.match(press("enter"),/No matching payees/);
  assert.equal(stopped(),false);
  assert.match(press("escape","/","escape"),/All accounts/);
  const spending = press("escape","down","enter","enter");
  assert.match(spending,/Income & Spending +Household \[Tab\]/);
  assert.match(spending,/Net +-\$249.00\s+Spending\s+› Uncategorized/);
  assert.doesNotMatch(spending,/by category|Categories|coverage/i);
  assert.match(spending,/November 2026 ›\s+Cash flow\s+Income\s+\$0.00[\s\S]*Spending\s+\$249.00[\s\S]*Net\s+-\$249.00/);
  assert.match(press("left"),/October 2026[\s\S]*Uncategorized\s+\$200.00/);
  assert.match(press("right","tab"),/Income & Spending +Business \[Tab\][\s\S]*Spending\s+\$160.00/);
  assert.match(press("enter"),/Cedar Hardware · Studio tools.*\$40.00/);
  assert.match(press("enter"),/Receipt split[\s\S]*Studio tools/);
  assert.match(press("escape","escape","escape","escape","up","enter","tab"),/All accounts\s+1 \/ 10[\s\S]*› Uncategorized 10 +Transfers 0 +Overlaps 0/);
  assert.match(press("tab"),/› Transfers 0[\s\S]*No unmatched transfers/);
});

test("an account filters by payee and uncategorized status together and keeps splits until the last line is assigned",interactive,async t=>{
  const prepare = path => {
    createFixture(path);
    applyEdit(path,"category",{name:"Equipment"});
  };
  const {app,press} = await launch(t,{standalone:true,prepare});
  assert.match(press("end","enter"),/› All +Uncategorized.*\[Tab\]/);
  press("/");
  app.type("Elm");
  assert.match(press("enter"),/1 \/ 3[\s\S]*Pending/);
  const filtered = press("tab");
  assert.match(filtered,/Robinhood Gold Card +1 \/ 2[\s\S]*› Uncategorized 2[\s\S]*Payee contains “Elm”/);
  assert.doesNotMatch(filtered,/Pending|Cedar Hardware/);
  const card = press("escape");
  assert.match(card,/Robinhood Gold Card +1 \/ 7[\s\S]*› Uncategorized 7[\s\S]*c category.*r rename.*s scope/);
  assert.doesNotMatch(card,/Pending|Payment|Birch Software|Check awaiting/);
  assert.equal(card.match(/Cedar Hardware/g).length,2);
  assert.match(press("down","c","enter","home","enter","enter"),/2 \/ 7[\s\S]*› 2026-11-10 +Cedar Hardware/);
  const after = press("enter","c","down","enter","home","enter","enter");
  assert.match(after,/2 \/ 6[\s\S]*› Uncategorized 6[\s\S]*› 2026-11-07 +Alder Market/);
  assert.doesNotMatch(after,/2026-11-10/);
  app.resize(28,10);
  assert.match(press(),/› Uncategorized 6 +\[Tab\]/);
  assert.match(press("shift+tab"),/1 \/ 10[\s\S]*› All +\[Tab\][\s\S]*11-10 +Cedar/);
});

test("Balances aligns details, dates and balances across sections without repeating the selected row",interactive,async t => {
  const prepare = path => {
    createFixture(path);
    applyEdit(path,"asset",{name:"Primary residence",type:"property",fairMarketValue:"1234567",asOf:"2025-12-06"});
    applyEdit(path,"plan",{kind:"mortgage",name:"Home",balance:"420",asOf:"2025-11-30"});
  };
  const {app,press} = await launch(t,{prepare});
  app.resize(190,53);
  const screen = press("enter");
  assert.doesNotMatch(screen,/Transactions ›|Details ›/);
  assert.equal(screen.match(/Mercury Studio Checking/g).length,1);
  assert.match(screen,/Robinhood Gold Card +Missing balance · 10 transactions +— +—/);
  const card = app.find("Missing balance · 10");
  assert.equal(app.find("Property  ").x,card.x);
  assert.equal(app.find("Mortgage").x,card.x);
  assert.equal(app.find("2025-11-30").x,app.find("2025-12-06").x);
  assert.equal(app.find("$1,234,567.00").x+"$1,234,567.00".length,app.find("-$420.00").x+"-$420.00".length);
  assert.match(press("down"),/› Home +Mortgage · Manual principal +2025-11-30 +-\$420\.00/);
  app.resize(32,10);
  assert.match(press(),/› Home +-\$420\.00[\s\S]*As of 2025-11-30/);
});

test("Balances can reveal an all-zero list and hide it again",interactive,async t => {
  const prepare = path => applyEdit(path,"plan",{kind:"loan",name:"Paid off",balance:"0"});
  const {press} = await launch(t,{prepare,standalone:true});
  assert.match(press(),/All balances are zero\.[\s\S]*z show zeros/);
  assert.match(press("z"),/› Paid off.*\$0\.00/);
  assert.doesNotMatch(press("z","enter"),/Paid off/);
});

test("Account activity, transaction details and manual accounts keep the list width on resize",interactive,async t => {
  const prepare = path => {
    createFixture(path);
    applyEdit(path,"asset",{name:"Primary residence in the historic district near the river",
      type:"property",fairMarketValue:"400000",asOf:"2025-12-06"});
  };
  const {app,press} = await launch(t,{prepare,standalone:true});
  const divider = screen => screen.split("\n").find(line => line.includes("──"));
  app.resize(190,53);
  const wide = divider(press());
  assert.ok(wide.trim().length > 96);
  const activity = press("end","enter");
  assert.equal(divider(activity),wide);
  assert.equal(activity.match(/Elm Cinema.*Pending/g).length,1);
  assert.equal(activity.match(/\$45\.00/g).length,1);
  assert.equal(activity.match(/─+/g).length,1);
  assert.equal(divider(press("enter")),wide);
  app.resize(80,24);
  const smaller = divider(press());
  assert.equal(smaller.trim().length,72);
  assert.equal(divider(press("escape")),smaller);
  assert.equal(divider(press("escape","home","enter")),smaller);
  app.resize(190,53);
  assert.equal(divider(press()),wide);
});

test("standalone Balances hides zero balances by default and keeps their registers accessible",interactive,async t => {
  const prepare = path => {
    const db = createLedger(path);
    try {
      const rows = new Map();
      const date = "2026-11-01T12:00:00Z";
      for (let i=0;i<205;i++) {
        const id = String(i).padStart(3,"0");
        rows.set(id,{date,type:"DEBIT_CARD",status:i===150 ? "PENDING" : "POSTED",amount:"-1.00",merchant:"Shop "+id});
      }
      saveSnapshot(db,{start:"2026-11-01",end:"2026-11-01",revision:0},
        [{id:"bank",name:"Checking",currentBalance:"0.00",observedAt:date,rows}]);
    } finally { db.close(); }
    applyEdit(path,"plan",{kind:"loan",name:"Car",balance:"1000",rate:"3"});
  };
  const {press,app} = await launch(t,{prepare,standalone:true});
  assert.doesNotMatch(press(),/Checking|Bank and cash accounts/);
  assert.match(press("z"),/Checking +205 transactions +2026-11-01 +\$0\.00[\s\S]*› Car/);
  assert.match(press("home"),/› Checking/);
  assert.match(press("enter"),/1 \/ 205/);
  assert.match(press(),/Shop 017.*\n +↑↓ select/);
  assert.match(press("pagedown"),/18 \/ 205[\s\S]*› 2026-11-01\s+Shop 017/);
  assert.match(press("pageup"),/1 \/ 205/);
  app.resize(55,14);
  for (let i=0;i<100;i++) app.press("down");
  assert.match(press(),/101 \/ 205[\s\S]*› 2026-11-01\s+Shop 100/);
  assert.match(press("up"),/› 2026-11-01\s+Shop 099/);
  assert.match(press("end"),/205 \/ 205[\s\S]*Shop 204/);
  assert.match(press("home"),/1 \/ 205[\s\S]*Shop 000/);
  assert.match(press("tab","end"),/204 \/ 204[\s\S]*› Uncategorized 204[\s\S]*› 2026-11-01 +Shop 204/);
  assert.match(press("shift+tab"),/1 \/ 205[\s\S]*› All/);
  assert.match(press("escape","down","enter"),/Car[\s\S]*3% annual rate/);
});

const robinhoodDisclosure = "Moneyfile will only read from Robinhood. Robinhood may grant permission to trade, but Moneyfile never uses that permission.";

test("setup handles a missing file separately from an initialized empty file",interactive,async t => {
  let pending;
  const actions = [];
  const missing = await launch(t,{prepare:()=>{},inTerminal:task=>{ pending=task; },
    manageFile:(command,path)=>{ actions.push([command,path]); }});
  assert.match(missing.press(),/Welcome to Moneyfile[\s\S]*› Create a new moneyfile[\s\S]*Explore a sample/);
  missing.press("shift+enter");
  assert.equal(pending,undefined);
  missing.press("enter");
  await pending();
  assert.deepEqual(actions,[["init",missing.path]]);
  const empty = await launch(t,{prepare:path=>createLedger(path).close()});
  empty.app.resize(28,10);
  assert.match(empty.press(),/› Connections[\s\S]*Import guide[\s\S]*Sync/);
  assert.match(empty.press("enter"),/Robinhood[\s\S]*Other banks/);
  assert.match(empty.press("down","down"),/› Other banks.*\[Enter\][\s\S]*SimpleFIN Bridge/);
  empty.app.resize(80,24);
  const bridge = empty.press();
  assert.match(bridge,/Robinhood\s+Direct[\s\S]*Mercury\s+Direct[\s\S]*› SimpleFIN\s+Other banks/);
  assert.match(bridge,/paid service[\s\S]*read-only[\s\S]*bridge.simplefin.org → Supported institutions/);
  assert.match(empty.press("enter"),/Link your bank at bridge.simplefin.org/);
  const mercury = empty.press("escape","up");
  const robinhood = empty.press("home");
  assert.match(mercury,/Moneyfile syncs directly through Mercury’s MCP server\./);
  assert.match(robinhood,/Moneyfile syncs directly through Robinhood’s MCP server\./);
  assert.doesNotMatch(mercury + robinhood,/Sign in with|No AI agent/);
  const setup = empty.press("enter");
  assert.match(setup,/› Connect\s+\[Enter\]/);
  assert.ok(setup.replace(/\s+/g," ").includes(robinhoodDisclosure));
  empty.press("escape");
  assert.doesNotMatch(empty.press("escape"),/Spending|Transactions/);
});

test("Connections hands off owner actions, refreshes in place and confirms before disconnecting",interactive,async t => {
  const actions = [], synced = [];
  let pending, connections = [];
  const {press,app} = await launch(t,{
    readConnections:()=>({connections}),
    inTerminal:task=>{ pending = task; },
    manage:async (action,name) => {
      actions.push([action,name]);
      if (action === "login") {
        connections = [{name,status:"saved",account_count:1,
          logins:[{status:"saved",account_count:1,accounts:["Gold Card"]}]}];
        return {data:{authorized:true},message:"Authorized Robinhood."};
      }
      connections = [];
      return {data:{removed:1},message:"Disconnected Robinhood on this computer.\nYour records are still in your local moneyfile."};
    },
    sync:async ({connection}) => {
      synced.push(connection);
      return {ok:true,banks:[{source:connection,accounts:[{name:"Gold Card"}]}],quotes:[],errors:[]};
    },
  });
  assert.match(press("end","up"),/› Connections.*Bank sync/);
  assert.match(press("enter"),/› Robinhood.*Disconnected[\s\S]*SimpleFIN.*Not set up/);
  const setup = press("enter","shift+enter");
  assert.match(setup,/› Reconnect/);
  assert.ok(setup.replace(/\s+/g," ").includes(robinhoodDisclosure));
  assert.equal(pending,undefined);
  app.resize(28,10);
  assert.match(press(),/PgUp\/Dn more/);
  assert.match(press("pagedown"),/permission to\s+trade, but Moneyfile never\s+uses that permission\./);
  app.resize(80,24);
  press("enter");
  assert.deepEqual(actions,[]);
  await pending();
  app.frame.redraw();
  assert.deepEqual(actions,[["login","robinhood"]]);
  assert.match(press(),/› Sync Robinhood[\s\S]*Authorized Robinhood/);
  assert.doesNotMatch(press(),/Reconnect|Add login|Agentic|permission to trade/);
  const connected = press("escape");
  assert.match(connected,/Robinhood.*Login saved[\s\S]*Moneyfile will only read from Robinhood/);
  assert.doesNotMatch(connected,/Agentic|permission to trade|MCP server|Sign in with/);
  press("enter");
  assert.deepEqual(synced,[]);
  press("enter");
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(synced,["robinhood"]);
  assert.match(press(),/Sync complete[\s\S]*Gold Card/);
  assert.doesNotMatch(press(),/holdings to price|Back to Home/);
  const accounts = press("enter","down","enter");
  assert.match(accounts,/Robinhood accounts[\s\S]*Gold Card/);
  assert.doesNotMatch(accounts,/Mercury|n new account/);
  assert.equal(press("n"),accounts);
  assert.match(press("end","enter"),/Elm Cinema/);
  const disconnect = press("escape","escape","down","enter");
  assert.match(disconnect,/Disconnect Robinhood\?[\s\S]*› Cancel/);
  assert.match(disconnect,/This computer will stop syncing with Robinhood/);
  assert.match(disconnect,/You may also want to revoke permission in Robinhood/);
  app.resize(28,10);
  assert.match(press(),/You keep all your records/);
  app.resize(80,24);
  pending = undefined;
  assert.match(press("enter"),/› Disconnect…[\s\S]*Stop syncing on this computer and keep your records\./);
  assert.equal(pending,undefined);
  press("enter","down","enter");
  await pending();
  app.frame.redraw();
  assert.deepEqual(actions.at(-1),["disconnect","robinhood"]);
  assert.match(press(),/Disconnected Robinhood on this computer\.\s+Your records are still in your local moneyfile\./);
  assert.match(press("enter"),/› Reconnect/);
  const mercury = press("escape","down","enter");
  assert.match(mercury,/› Reconnect[\s\S]*Moneyfile can only read from Mercury\s+Sign in to one business at a time\./);
  assert.match(press("escape","escape"),/› Connections.*Bank sync/);
});

test("Connections sets up and replaces local price keys, then syncs just the selected prices",interactive,async t=>{
  const saved = new Set(), checks = [], prompts = [], synced = [];
  let pending, cancel = false;
  const {press,app} = await launch(t,{
    readPriceKeyStatus:id=>{ checks.push(id); return saved.has(id) ? "saved" : "missing"; },
    inTerminal:task=>{ pending=task; },
    setupPriceKey:id=>{
      prompts.push(id);
      if (cancel) throw Error("Credential entry cancelled.");
      saved.add(id);
    },
    sync:async ({connection})=>{
      synced.push(connection);
      const quotes = connection==="stocks" ? [{symbol:"stock:ABC",price:"35.25",status:"provider"}] : [];
      return {ok:true,banks:[],quotes,errors:[]};
    },
  });
  async function finishPrompt() {
    await pending();
    pending = undefined;
    app.frame.redraw();
    return press();
  }
  assert.deepEqual(checks,[]);
  const list = press("end","up","enter","home","down","down","down");
  assert.match(list,/› Alpha Vantage +Stock prices +API key required[\s\S]*CoinGecko +Crypto prices +API key optional/);
  assert.match(list,/alphavantage\.co\/support/);
  app.resize(28,10);
  assert.match(press("enter","shift+enter"),/› Set up key/);
  assert.equal(pending,undefined);
  app.resize(80,24);
  assert.match(press(),/Set up API key[\s\S]*hidden prompt/);
  assert.doesNotMatch(press(),/Sync prices/);
  assert.deepEqual(checks,["alphavantage","coingecko"]);
  press("enter");
  assert.deepEqual(prompts,[]);
  assert.match(await finishPrompt(),/› Sync prices[\s\S]*Replace API key[\s\S]*API key saved/);
  assert.deepEqual(prompts,["alphavantage"]);
  assert.deepEqual(synced,[]);
  cancel = true;
  press("down","enter");
  assert.match(await finishPrompt(),/Credential entry cancelled/);
  assert.match(press("enter"),/API key saved/);
  cancel = false;
  press("down","enter");
  assert.match(await finishPrompt(),/› Sync prices/);
  press("enter");
  await new Promise(resolve=>setImmediate(resolve));
  assert.match(press(),/Sync complete[\s\S]*Stock prices[\s\S]*stock:ABC/);
  assert.doesNotMatch(press(),/bank accounts/);
  assert.match(press("enter","escape"),/› Alpha Vantage +Stock prices +API key saved/);
  assert.match(press("down"),/without a key[\s\S]*coingecko\.com/);
  press("enter","enter");
  await new Promise(resolve=>setImmediate(resolve));
  assert.match(press(),/Crypto prices[\s\S]*No holdings to price/);
  assert.deepEqual(synced,["stocks","crypto"]);
  press("enter","down","enter");
  assert.match(await finishPrompt(),/API key saved/);
  assert.deepEqual(prompts,["alphavantage","alphavantage","alphavantage","coingecko"]);
  assert.match(press("escape"),/› CoinGecko +Crypto prices +API key saved/);
});

test("a missing stock key in Sync now focuses Alpha Vantage even with disconnected banks",interactive,async t=>{
  const {press} = await launch(t,{
    sync:async ({onProgress})=>{
      onProgress({source:"robinhood",status:"skipped"});
      return {ok:false,banks:[],errors:[],quotes:[
        {symbol:"stock:ABC",status:"unavailable",action:"prices",message:"Run moneyfile quotes setup."},
        {symbol:"stock:XYZ",status:"last known",price:"5",action:"prices",message:"Run moneyfile quotes setup."},
      ]};
    },
  });
  press("end","up","up","enter","enter");
  await new Promise(resolve=>setImmediate(resolve));
  const result = press();
  assert.match(result,/Sync needs attention[\s\S]*Connections → Alpha Vantage[\s\S]*Manage connections/);
  assert.doesNotMatch(result,/moneyfile quotes setup/);
  assert.match(press("enter"),/› Alpha Vantage +Stock prices +API key required/);
  assert.match(press("enter"),/› Set up API key/);
});

test("price setup stays available when bank registration or key status is unavailable",interactive,async t=>{
  let pending;
  const {press,app} = await launch(t,{
    readConnections:()=>{throw Error("Registration unavailable.");},
    readPriceKeyStatus:()=>"unknown",
    inTerminal:task=>{pending=task;},
    setupPriceKey:()=>{throw Error("Cannot save the Alpha Vantage key.");},
  });
  assert.match(press("end","up","enter"),/Alpha Vantage +Stock prices +Check credentials[\s\S]*Registration unavailable/);
  assert.match(press("home","enter","down"),/› Set up API key[\s\S]*Setup replaces any existing key/);
  press("enter");
  await pending();
  app.frame.redraw();
  assert.match(press(),/Cannot save the Alpha Vantage key/);
  assert.doesNotMatch(press("enter","escape"),/API key saved/);
});

test("Disconnect uses the provider name and explains the choice of Mercury logins",interactive,async t => {
  const {press} = await launch(t,{
    readConnections:()=>({connections:[
      {name:"mercury",status:"saved",logins:[{business:"Alder"},{business:"Birch"}]},
      {name:"simplefin",status:"saved",account_count:1,logins:[{status:"saved"}]},
    ]}),
  });
  const help = press("end","up","enter","home","down");
  assert.match(help,/Moneyfile can only read from Mercury/);
  assert.doesNotMatch(help,/Each business/);
  const mercury = press("enter","end","up","enter");
  assert.match(mercury,/› Cancel[\s\S]*Continue[\s\S]*choose one Mercury business or all of them/);
  assert.match(mercury,/This computer will stop syncing with Mercury for the selected businesses/);
  assert.match(mercury,/You may also want to revoke permission in Mercury/);
  assert.match(press("enter","escape","down"),/Moneyfile can only read from accounts connected through SimpleFIN Bridge/);
  const bridge = press("enter","end","up","enter");
  assert.match(bridge,/This computer will stop syncing with SimpleFIN/);
  assert.match(bridge,/You may also want to revoke permission in SimpleFIN/);
  assert.doesNotMatch(bridge,/business|Continue/);
});

test("connection problems stay local and a cancelled setup can leave a saved login",interactive,async t => {
  let pending, saved = false;
  const {press,app} = await launch(t,{
    readConnections:()=>({connections:[
      {name:"robinhood",status:"changed",logins:[{status:"changed",accounts:[]}]},
      {name:"mercury",status:"mixed",logins:[
        {business:"Alder",status:"saved",accounts:["Savings"],account_count:1},
        {business:"Birch",status:"missing",accounts:[],account_count:null},
      ]},
      ...(saved ? [{name:"simplefin",status:"saved",logins:[{status:"saved",accounts:[],account_count:null}]}] : []),
    ]}),
    inTerminal:task=>{ pending = task; },
    manage:async (action,provider) => {
      assert.equal(provider,"simplefin");
      assert.equal(action,"connect");
      saved = true;
      throw new Error("Selection cancelled.");
    },
  });
  const changed = press("end","up","enter","enter");
  assert.match(changed,/File changed/);
  assert.doesNotMatch(changed,/› Reconnect|Sync Robinhood/);
  const logins = press("escape","down","enter").replace(/\s+/g," ");
  assert.match(logins,/› Manage logins.*Choose a login to reconnect or add a new one\./);
  assert.match(press("down","enter"),/Alder · saved[\s\S]*Savings[\s\S]*Birch · missing/);
  press("escape","escape","down","enter","enter");
  await pending();
  app.frame.redraw();
  assert.match(press(),/Selection cancelled/);
  assert.match(press("enter"),/› Add accounts[\s\S]*Finish setup/);
  const offline = await launch(t,{readConnections:()=>{throw Error("Registration unavailable.");}});
  assert.match(offline.press("end","up","enter"),/Registration unavailable/);
  assert.match(offline.press("enter","home","enter"),/Robinhood Gold Card/);
});

test("Mercury offers a separate login while a saved Robinhood login stays single",interactive,async t => {
  const actions = [];
  let pending;
  const {app,press} = await launch(t,{
    readConnections:()=>({connections:["mercury","robinhood"].map(name=>({
      name,status:"saved",account_count:1,logins:[{status:"saved",accounts:["Daily"],account_count:1}],
    }))}),
    inTerminal:task=>{pending=task;},
    manage:async (action,name)=>{
      actions.push([action,name]);
      return {data:{authorized:true},message:"Authorized Mercury."};
    },
  });
  assert.doesNotMatch(press("end","up","enter","enter"),/Add login|Reconnect/);
  const mercury = press("escape","down","enter","down");
  assert.match(mercury,/› Add login[\s\S]*Sign in to another Mercury business/);
  assert.doesNotMatch(mercury,/Reconnect|may still ask/);
  press("enter");
  await pending();
  app.frame.redraw();
  assert.deepEqual(actions,[["add","mercury"]]);
  assert.match(press(),/› Sync Mercury/);
});

test("SimpleFIN setup syncs immediately, discovers new accounts and only asks to reconnect on rejected access",interactive,async t => {
  const day = new Date("2026-11-29T20:00:00Z");
  const account = name => ({name,id:name,conn_id:"c",currency:"USD",balance:"10.00",
    "balance-date":day.getTime()/1000,transactions:[]});
  const offered = [account("Daily")];
  let status = 200, pending, savedCount = 0;
  const request = async () => Response.json({connections:[],accounts:offered,errlist:[]},{status});
  const bridge = options => syncBridgeReport({...options,now:day,request,access:"https://demo:fixture@bridge.simplefin.org/simplefin"});
  const actions = [];
  const {app,press,path} = await launch(t,{
    prepare:p=>createLedger(p).close(),
    readConnections:()=>({connections:savedCount ? [{name:"simplefin",status:"saved",account_count:savedCount,
      logins:[{status:"saved",accounts:offered.slice(0,savedCount).map(a=>a.name),account_count:savedCount}]}] : []}),
    inTerminal:task=>{pending=task;},
    manage:async action=>{
      actions.push(action);
      if (status === 403) throw Object.assign(new Error("SimpleFIN login saved. Selection cancelled."),{loginSaved:true});
      const data = await bridge({path,select:()=>"checking"});
      savedCount = data.accounts.length;
      return {data,message:bridgeReportText(data,{setup:true})};
    },
    sync:options=>syncAll({...options,bridge,lock:f=>f()}),
  });
  const finish = async () => {
    await pending();
    app.frame.redraw();
    return press();
  };
  const sync = async () => {
    press("enter");
    await new Promise(resolve=>setImmediate(resolve));
    return press();
  };
  press("enter","down","down","enter","enter");
  assert.match(await finish(),/SimpleFIN connected[\s\S]*Synced 1 account[\s\S]*Daily[\s\S]*View accounts/);
  assert.match(press("enter"),/SimpleFIN accounts[\s\S]*Daily/);
  const menu = press("escape");
  assert.match(menu,/› Sync SimpleFIN/);
  assert.doesNotMatch(menu,/Reconnect|Choose accounts|Add accounts|setup token/);
  assert.match(await sync(),/All accounts are linked/);
  assert.deepEqual(actions,["connect"]);
  press("enter");
  offered.push(account("Savings"));
  assert.match(await sync(),/1 account available to add[\s\S]*Add accounts  \[Enter\]/);
  assert.equal(accountInventory(path).transactions.accounts.length,1);
  press("enter");
  assert.match(await finish(),/Synced 2 accounts/);
  assert.deepEqual(actions,["connect","accounts"]);
  assert.equal(accountInventory(path).transactions.accounts.length,2);
  press("escape");
  status = 429;
  assert.match(await sync(),/Request limit/);
  assert.doesNotMatch(press("enter"),/Reconnect/);
  status = 403;
  assert.match(await sync(),/Reconnect SimpleFIN/);
  const reconnect = press("enter");
  assert.match(reconnect,/› Reconnect[\s\S]*Get a new setup token at bridge\.simplefin\.org to reconnect\./);
  assert.doesNotMatch(reconnect,/Link your bank/);
  press("enter");
  assert.match(await finish(),/login saved\. Selection cancelled/);
  assert.match(press("enter"),/› Sync SimpleFIN/);
});

test("bank sync can match a file account or cancel without leaving a pending sync",interactive,async t => {
  const answers = [];
  const {app,press,stopped} = await launch(t,{sync:async ({chooseAccount})=>{
    const answer = await chooseAccount({provider:"robinhood",name:"Gold Card",kind:"credit_card",
      candidates:[{id:"file:1",name:"Personal",scope:"household"},{id:"file:2",name:"Personal",scope:"household"}]});
    answers.push(answer);
    return {ok:true,banks:[],quotes:[],errors:[]};
  }});
  const choice = press("end","up","up","enter","enter");
  assert.match(choice,/Match Robinhood account[\s\S]*file:1[\s\S]*file:2[\s\S]*Gold Card/);
  press("down","enter");
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(answers,["file:2"]);
  press("escape","enter","enter");
  app.resize(20,8);
  press("escape");
  await new Promise(resolve=>setImmediate(resolve));
  app.resize(80,24);
  assert.match(press(),/Nothing to sync/);
  press("escape","enter","enter","q");
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(answers,["file:2",undefined,undefined]);
  assert.equal(stopped(),false);
});

test("Opening Sync shows its actions without starting a refresh",interactive,async t => {
  let calls = 0;
  const sync = async () => {
    calls++;
    return {ok:true,banks:[],quotes:[],errors:[]};
  };
  const {press,app} = await launch(t,{sync});
  app.resize(190,53);
  assert.match(press(),/› Balances.*\[Enter\]/);
  const home = press("end","up","up","shift+enter");
  assert.match(home,/› Sync\s+Update now or daily\s+\[Enter\]/);
  assert.match(press("enter","shift+enter"),/› Sync now[\s\S]*Automatic sync[\s\S]*Sync health/);
  assert.equal(calls,0);
  assert.match(press("enter"),/Syncing…/);
  assert.equal(calls,1);
  await new Promise(resolve=>setImmediate(resolve));
  assert.match(press(),/Nothing to sync[\s\S]*No bank accounts refreshed[\s\S]*Manage connections  \[Enter\]/);
  const button = app.find("Manage connections");
  assert.ok(button.y < 15);
  assert.ok(app.cell(button.x,button.y).bold);
  assert.match(press("enter"),/› Robinhood.*Disconnected/);
  assert.match(press("escape"),/› Sync.*\[Enter\]/);
  assert.equal(calls,1);
});

test("Sync now runs once and reports partial failure even on a narrow terminal",interactive,async t => {
  const calls = [];
  let finish;
  const sync = options => new Promise(resolve => { calls.push(options); finish = resolve; });
  const {press,app,path,stopped} = await launch(t,{sync});
  app.resize(28,10);
  assert.match(press("end","up","up","enter"),/› Sync now\s+\[Enter\]/);
  assert.equal(calls.length,0);
  assert.match(press("enter"),/Checking connections/);
  press("enter","escape","q");
  assert.equal(calls.length,1);
  assert.equal(calls[0].path,path);
  assert.equal(stopped(),false);
  finish({ok:false,banks:[],quotes:[],errors:[{source:"quotes",message:"Offline"}]});
  await new Promise(resolve=>setImmediate(resolve));
  assert.match(press(),/Sync needs attention[\s\S]*Offline[\s\S]*Back to Home  \[Enter\]/);
  assert.match(press("escape"),/› Sync/);
});

test("live sync follows the active service and lists saved accounts before prices, with Back always visible",interactive,async t => {
  const bank = Promise.withResolvers(), price = Promise.withResolvers();
  const sync = options => syncAll({...options,lock:f => f(),
    bank:async (name,month,{onAccount}) => {
      if (name === "mercury") throw Error("Mercury unavailable");
      onAccount("Joint checking");
      await bank.promise;
      const db = openLedger(options.path);
      try {
        const accounts = saveSnapshot(db,{start:"2026-12-01",end:"2026-12-01",revision:1,fetchedAt:"2026-12-01T20:12:34Z"},
          [{id:"home-checking",externalId:"fixture-rh-1",name:"Joint checking",rows:new Map()}]);
        return {accounts,brokerage:[{name:"IRA",positions:3}]};
      } finally { db.close(); }
    },
    prices:async ({onRequest}) => {
      onRequest({provider:"Alpha Vantage",symbol:"stock:ABC",index:1,total:25});
      await price.promise;
      return Array.from({length:25},(_,i)=>({symbol:"stock:T"+i,price:"20",source:"Alpha Vantage",
        as_of:"2026-11-30",status:i ? "cached" : "provider"}));
    },
  });
  const {app,press} = await launch(t,{sync});
  const before = press("end","up","enter").match(/Last bank sync.*/)[0];
  assert.match(press("escape","end","up","up","enter","enter"),/› Robinhood\s+Joint checking/);
  bank.resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.match(press(),/Robinhood · 2 accounts refreshed[\s\S]*Mercury · Needs attention[\s\S]*Prices\s+1 \/ 25\s+Alpha Vantage · stock:ABC/);
  price.resolve();
  await new Promise(resolve => setImmediate(resolve));
  const screen = press();
  assert.match(screen,/Sync needs attention[\s\S]*2 accounts refreshed[\s\S]*Joint checking · No transaction changes/);
  assert.match(screen,/IRA · 3 open positions[\s\S]*Mercury unavailable[\s\S]*Prices · 1 fetched · 24 cached/);
  assert.match(screen,/Manage connections  \[Enter\]/);
  app.resize(28,10);
  assert.match(press("end"),/stock:T24[\s\S]*Connections/);
  app.resize(80,24);
  const after = press("enter");
  assert.match(after,/› Mercury/);
  assert.notEqual(after.match(/Last bank sync.*/)[0],before);
  assert.match(after,/Last bank sync.*:12:34/);
  assert.match(press("escape"),/› Sync /);
});

test("Connections keeps import, price and bank times separate and Home names the newest source",interactive,async t=>{
  const {path} = await launch(t);
  const {createTestApp} = await import("tui");
  const {homeView} = await import("./home-tui.mjs");
  const inventory = accountInventory(path);
  inventory.transactions.lastImport = "2026-12-02T17:45:23-05:00";
  inventory.lastPriceFetch = "2026-12-02T21:40:32Z";
  const app = createTestApp({...homeView(inventory,path,"",()=>{},{
    readConnections:()=>({connections:[]}),readPriceKeyStatus:()=>"missing",
  }),columns:80,rows:24});
  const home = app.screen().join("\n");
  assert.match(home,/Connections +Import · /);
  assert.doesNotMatch(home,/Last import|Prices fetched|Last bank sync/);
  for (const key of ["end","up","enter"]) app.press(key);
  const times = app.screen().filter(line=>/Last import|Prices fetched|Last bank sync/.test(line));
  assert.match(times.join("\n"),/Last import.*:23.*\n +Prices fetched.*:32.*\n +Last bank sync/);
  assert.equal(new Set(times.map(line=>line.indexOf("Dec "))).size,1);
});

test("a price-only refresh explains revalued holdings and preserves bank freshness, including after a restart",interactive,async t => {
  const day = "2025-11-01";
  const prepare = path => {
    createFixture(path);
    applyEdit(path,"holding",{account:"My IRA",accountType:"IRA",kind:"position",symbol:"ABC",shares:"2",asOf:"2025-10-25"});
  };
  let fetches = 0;
  const now = Date.parse("2026-12-02T19:18:17Z");
  const sync = options => syncAll({...options,lock:f => f(),bank:async () => null,
    prices:args => refreshHoldingPrices({...args,day,now,getKey:async () => "test",pace:async () => {},
      request:async () => {
        fetches++;
        return Response.json({"Global Quote":{"01. symbol":"ABC","05. price":"20","07. latest trading day":day}});
      }}),
  });
  const {app,press,path} = await launch(t,{sync,prepare});
  app.resize(190,53);
  const before = press("end","up","enter").match(/Last bank sync.*/)[0];
  press("escape","end","up","up","enter","enter");
  await new Promise(resolve=>setImmediate(resolve));
  assert.match(press(),/No bank accounts refreshed[\s\S]*Not connected to this file[\s\S]*My IRA · Unpriced → \$40.00[\s\S]*Prices · 1 fetched/);
  const home = press("escape");
  assert.doesNotMatch(home,/example\.moneyfile|Last bank sync|Prices fetched|\$40\.00/);
  assert.match(home,/Connections +Prices · .*:18/);
  const times = press("down","enter");
  assert.equal(times.match(/Last bank sync.*/)[0],before);
  assert.match(times,/Prices fetched.*:18:17/);
  const details = press("escape","home","enter");
  assert.match(details,/Net worth .*\$40\.00/);
  assert.match(details,/My IRA +Prices .*2025-11-01 +\$40\.00/);
  assert.doesNotMatch(details,/incomplete|unknown|Missing price/i);
  press("escape");
  const saved = accountInventory(path);
  assert.equal(saved.lastPriceFetch,new Date(now).toISOString());
  assert.equal(saved.transactions.lastSync,"2026-12-01T20:00:00Z");
  app.resize(28,11);
  assert.match(press("end","up","up"),/› Sync\s+\[Enter\]/);
  app.resize(80,24);
  assert.match(press(),/› Sync .*\[Enter\][\s\S]*Connections +Prices/);
  press("enter","enter");
  await new Promise(resolve=>setImmediate(resolve));
  assert.match(press(),/Prices · 1 cached/);
  assert.doesNotMatch(press(),/Holding values changed/);
  assert.equal(fetches,1);
  assert.equal(accountInventory(path).lastPriceFetch,saved.lastPriceFetch);
});

test("Unlock choice defaults to asking, requires deliberate opt-in and explains access",interactive,async()=>{
  const {createTestApp} = await import("tui");
  const {unlockChoice} = await import("./file-tui.mjs");
  for (const [keys,expected] of [[["enter"],false],[["down","escape"],false],[["down","enter"],true]]) {
    const choices = [];
    const app = createTestApp({...unlockChoice(on=>choices.push(on)),columns:80,rows:24});
    const screen = app.screen().join("\n").replace(/\s+/g," ");
    assert.match(screen,/› Ask for my passphrase each time .*Automatically unlock on this computer/);
    assert.match(screen,/local agents read and edit your entire moneyfile.*schedule daily sync separately/);
    app.resize(28,10);
    assert.match(app.screen().join(" ").replace(/\s+/g," "),/agents read and edit your entire moneyfile/);
    app.press("shift+enter");
    assert.deepEqual(choices,[]);
    for (const key of keys) app.press(key);
    assert.deepEqual(choices,[expected]);
  }
});

function openAccess(press) {
  press("end","enter");
  for (let i=0;i<12 && !/› Agent access/.test(press());i++) press("down");
  return press("enter");
}

test("Settings explains agent access before handing off to the owner and refreshes both states",interactive,async t => {
  let pending, remembered = "off";
  const actions = [];
  const {app,press} = await launch(t,{
    readStatus:() => ({protection:"encrypted",remembered}),
    inTerminal:task => { pending = task; },
    manageAccess:command => {
      actions.push(command);
      remembered = command === "remember" ? "on" : "off";
    },
  });
  assert.doesNotMatch(press(),/Agent access/);
  const off = openAccess(press).replace(/\s+/g," ");
  const heading = app.find("Auto-unlock is off");
  assert.ok(app.cell(heading.x,heading.y).bold);
  assert.match(off,/Agents and apps.*read and edit the entire moneyfile/);
  assert.match(off,/Enter your passphrase once.*file stays encrypted.*Turn on auto-unlock/);
  press("shift+enter","escape");
  assert.equal(pending,undefined);
  press("enter","enter");
  assert.deepEqual(actions,[]);
  await pending();
  app.frame.redraw();
  assert.match(press(),/› Agent access/);
  const on = press("enter").replace(/\s+/g," ");
  const onHeading = app.find("Auto-unlock is on");
  assert.ok(app.cell(onHeading.x,onHeading.y).bold);
  assert.match(on,/removes the saved key.*ask for your passphrase/);
  assert.match(on,/Open sessions and bank connections keep their access.*Turn off auto-unlock/);
  app.resize(28,10);
  assert.match(press(),/Turn off +\[Enter\]/);
  assert.match(press("escape"),/› Agent access +\[Enter\]/);
  press("enter","enter");
  await pending();
  app.frame.redraw();
  assert.match(press(),/› Agent access +\[Enter\]/);
  assert.deepEqual(actions,["remember","forget"]);
});

test("Agent access handles plain files, cancellation and unavailable credential metadata",interactive,async t => {
  const plain = await launch(t);
  assert.match(openAccess(plain.press),/unencrypted[\s\S]*moneyfile protect/);
  let pending, remembered = "off";
  const {app,press} = await launch(t,{
    readStatus:() => ({protection:"encrypted",remembered}),
    inTerminal:task => { pending = task; },
    manageAccess:() => { throw Error("Credential entry cancelled."); },
  });
  openAccess(press);
  press("enter");
  await pending();
  app.frame.redraw();
  assert.match(press(),/Credential entry cancelled/);
  assert.match(press("escape"),/› Agent access/);
  remembered = "unknown";
  assert.match(press("enter"),/Could not verify auto-unlock/);
  remembered = "changed";
  assert.match(press("escape","enter"),/file at this path changed/);
});

test("r previews and saves an account nickname without breaking payee search, detail or Back",interactive,async t => {
  const {app,press,path} = await launch(t);
  assert.match(press("enter","end","enter"),/Robinhood Gold Card[\s\S]*r rename/);
  press("/");
  app.type("Cedar");
  assert.match(press("enter","down"),/2 \/ 2/);
  const editor = press("r");
  assert.match(editor,/Rename account[\s\S]*New name/);
  assert.doesNotMatch(editor,/nickname|Saved in this moneyfile only/i);
  app.type("Everyday q card");
  const preview = press("enter");
  assert.match(preview,/Current name\s+Robinhood Gold Card\s+New name\s+Everyday q card[\s\S]*Save name/);
  assert.doesNotMatch(preview,/nickname|Only the name in this moneyfile changes/i);
  assert.equal(accountInventory(path).transactions.accounts.find(a=>a.id==="gold-card").name,"Robinhood Gold Card");
  assert.match(press("escape"),/Robinhood Gold Card/);
  press("r");
  app.type("Everyday q card");
  assert.match(press("enter","shift+enter"),/Save name/);
  assert.match(press("enter"),/Everyday q card +2 \/ 2/);
  assert.match(press("enter"),/Transaction[\s\S]*Everyday q card/);
  assert.match(press("escape","escape","escape"),/› Everyday q card/);
  assert.match(press("escape","enter","end","enter","r"),/Original name · Robinhood Gold Card/);
  assert.match(press("enter"),/Original name\s+Robinhood Gold Card[\s\S]*Restore name/);
  assert.match(press("enter"),/Robinhood Gold Card +1 \/ 10/);
  assert.equal(accountInventory(path).transactions.accounts.find(a=>a.id==="gold-card").name,"Robinhood Gold Card");
});

test("r works in the detail view for each manual account and plan kind",interactive,async t => {
  const prepare = path => {
    const asOf = "2025-01-01";
    applyEdit(path,"holding",{account:"Wallet",accountType:"Cash",kind:"cash",balance:"50",asOf});
    applyEdit(path,"holding",{account:"Retirement",accountType:"IRA",kind:"position",symbol:"ABC",shares:"3",asOf});
    applyEdit(path,"asset",{name:"Car",type:"vehicle",fairMarketValue:"500",asOf});
    applyEdit(path,"plan",{name:"House",kind:"mortgage",balance:"100",asOf});
    applyEdit(path,"plan",{name:"Travel",kind:"goal",target:"200",asOf});
    applyEdit(path,"plan",{name:"Roof",kind:"expected_expense",target:"300",asOf});
  };
  const {app,press,path} = await launch(t,{prepare,standalone:true});
  for (const name of ["Wallet","Car","House","Retirement","Travel","Roof"]) {
    assert.match(press("enter"),/r rename/);
    press("r");
    app.type("My "+name);
    assert.match(press("enter","enter"),new RegExp("My "+name));
    assert.match(press("escape"),new RegExp("› My "+name));
    press("down");
  }
  const after = accountInventory(path);
  assert.ok(after.netWorth.accounts.every(a=>a.name.startsWith("My ")));
  assert.ok(after.plans.every(p=>p.name.startsWith("My ")));
});

test("a brokerage nickname survives a new snapshot and stale previews cannot overwrite it",interactive,async t => {
  function snapshot(db,revision,name,total) {
    const day = "2025-01-0"+(revision+1);
    saveSnapshot(db,{revision,start:day,end:day,fetchedAt:day+"T20:00:00Z"},[],undefined,
      [{key:"retirement",name,currency:"USD",total,cash:total,positions:[],breakdown:{}}]);
  }
  const prepare = path => {
    const db = createLedger(path);
    try { snapshot(db,0,"Robinhood Brokerage · Roth IRA","100"); }
    finally { db.close(); }
  };
  const {app,press,path} = await launch(t,{prepare,standalone:true});
  const id = accountInventory(path).brokerage.accounts[0].account_id;
  press("enter","r");
  app.type("Retirement");
  assert.match(press("enter","enter"),/Retirement/);
  press("r");
  app.type("Different name");
  assert.match(press("enter"),/Save name/);
  const db = openLedger(path);
  try { snapshot(db,1,"New label · Roth IRA","200"); }
  finally { db.close(); }
  assert.match(press("enter"),/file changed/i);
  const {brokerage,netWorth} = accountInventory(path);
  assert.equal(brokerage.accounts.length,1);
  assert.equal(brokerage.accounts[0].account_id,id);
  assert.equal(brokerage.accounts[0].name,"Retirement");
  assert.equal(netWorth.accounts[0].original_name,"New label · Roth IRA");
  assert.equal(netWorth.accounts[0].amount_minor,"20000");
});

test("c previews one receipt line, keeps the payee search and refreshes history and account edits",interactive,async t => {
  const prepare = path => {
    createFixture(path);
    applyEdit(path,"category",{name:"Equipment"});
  };
  const {app,press,path} = await launch(t,{prepare});
  press("enter","end","enter","/");
  app.type("Cedar");
  press("enter","enter");
  const receipt = () => bookCommand("transactions",[],{payee:"Cedar"},path).transactions;
  const before = receipt();
  assert.match(press("c"),/Choose a receipt line[\s\S]*› Home supplies/);
  assert.match(press("down","enter"),/Studio tools · \$40.00[\s\S]*Expense +Tab Business/);
  const preview = press("home","enter");
  assert.match(preview,/Equipment · Business[\s\S]*Save change/);
  assert.deepEqual(receipt(),before);
  assert.match(press("escape","escape","escape"),/Transaction[\s\S]*Studio tools/);
  assert.deepEqual(receipt(),before);
  assert.match(press("c","down","enter","home","enter","shift+enter"),/Save change/);
  assert.match(press("enter"),/Studio tools +\$40.00\s+Equipment · Business/);
  const [updated,other] = receipt();
  assert.deepEqual(other,before[1]);
  assert.deepEqual(updated.lines[0],before[0].lines[0]);
  assert.equal(updated.lines[1].category,"Equipment");
  assert.equal(updated.lines[1].scope_id,"business");
  assert.equal(updated.amount_minor,before[0].amount_minor);
  assert.equal(updated.evidence_id,before[0].evidence_id);
  assert.match(press("h"),/Line corrected[\s\S]*Equipment \(you\)/);
  assert.match(press("escape","escape"),/1 \/ 2[\s\S]*Payee contains “Cedar”/);
  press("escape","r");
  app.type("Daily");
  assert.match(press("enter"),/Save name/);
});

test("transaction notes preview, flag, and leave the Flagged tab after follow-up",interactive,async t=>{
  const {app,press,path} = await launch(t);
  const flagged = ()=>bookCommand("transactions",[],{"needs-review":true},path).transactions;
  assert.match(press("down","enter","tab","enter","n"),/Transaction note/);
  app.type("Request receipt");
  assert.match(press("down","enter"),/Request receipt[\s\S]*Needs review[\s\S]*Save changes/);
  assert.equal(flagged().length,0);
  assert.match(press("enter"),/Flag +Needs review\s+Note +Request receipt/);
  const [row] = flagged();
  assert.equal(row.note,"Request receipt");
  assert.match(press("escape","tab","tab","tab"),/› Flagged 1/);
  assert.match(press("enter","n","up","enter","enter"),/No flagged transactions/);
  assert.equal(flagged().length,0);
  assert.equal(bookCommand("explain",[row.transaction_id],{},path).note,row.note);
});

test("Transactions creates and applies a category together and refreshes the filtered and full lists",interactive,async t => {
  const {app,press,path} = await launch(t);
  const categories = () => bookCommand("categories",[],{},path).categories.map(c=>c.name);
  press("down","enter","tab","/");
  app.type("Check");
  const choices = press("enter","enter","c");
  assert.match(choices,/n new category +t mark transfer/);
  assert.doesNotMatch(choices,/› Needs review|New expense category…|New income category…|Unmatched transfer/);
  assert.match(press("tab","n"),/New category[\s\S]*Expense · Business/);
  app.type("Equipment");
  assert.match(press("enter"),/Equipment · Business[\s\S]*Save this transaction only/);
  assert.ok(!categories().includes("Equipment"));
  press("escape","escape","escape");
  assert.ok(!categories().includes("Equipment"));
  assert.match(press("c","tab","n"),/Category name/);
  app.type("Equipment");
  assert.match(press("enter","enter"),/All accounts +0 results[\s\S]*No matching payees/);
  assert.match(press("escape"),/All accounts +1 \/ 9[\s\S]*› Uncategorized 9/);
  assert.ok(categories().includes("Equipment"));
  const [check] = bookCommand("transactions",[],{payee:"Check"},path).transactions;
  assert.equal(check.lines[0].scope_id,"business");
  assert.equal(check.lines[0].category,"Equipment");
  assert.equal(bookCommand("verify",[],{},path).ok,true);
});

test("a scope-only correction updates history, narrow screens keep shortcuts and stale changes are blocked",interactive,async t=>{
  const {app,press,path} = await launch(t);
  press("down","enter","/");
  app.type("Elm");
  const screen = press("enter","down","enter");
  assert.match(screen,/Category +Uncategorized\s+Scope +Household/);
  app.resize(28,10);
  assert.match(press("end").split("\n").at(-1),/c cat n note h history Esc$/);
  app.resize(80,24);
  assert.match(press("c","tab","enter","enter"),/Scope +Business/);
  assert.match(press("h"),/Classification corrected[\s\S]*Business \(you\)/);
  assert.match(press("escape","c","tab","enter"),/Save change/);
  applyEdit(path,"category",{name:"Other"});
  assert.match(press("enter"),/Activity changed/);
  const result = bookCommand("transactions",[],{payee:"Elm"},path);
  assert.equal(result.transactions[1].lines[0].scope_id,"business");
});

test("Transactions previews a payee and account rule and keeps future Stripe deposits out of Uncategorized",interactive,async t=>{
  const bank = (id,rows) => ({id,name:id==="business"?"Business checking":"Personal checking",kind:"checking",
    scope:id==="business"?"business":"household",rows:new Map(rows.map(([key,day,merchant,type="DEPOSIT"]) => [
      key,{date:"2026-01-"+day+"T12:00:00Z",merchant,type,amount:"50",status:"POSTED",description:"Deposit "+day},
    ]))});
  const history = [
    ["original","01","Stripe"],["second","02"," stripe "],["manual","03","Stripe"],
    ["split","04","Stripe"],["other","05","Stripe Express"],["payment","06","Stripe","ROBINHOOD_TRANSFER"],
  ];
  const prepare = path => {
    const db = createLedger(path);
    try {
      saveSnapshot(db,{start:"2026-01-01",end:"2026-01-06",revision:0},[
        bank("business",history),bank("personal",[["other","01","Stripe"]]),
      ]);
    } finally {db.close();}
    const rows = bookCommand("transactions",[],{account:"business"},path).transactions;
    applyEdit(path,"categorize",{category:"income",scope:"household"},rows[3].lines[0].ref);
    applyEdit(path,"receipt",{lines:[
      {description:"First",scope:"household",amount_minor:"-3000"},
      {description:"Second",scope:"business",amount_minor:"-2000"},
    ]},rows[2].lines[0].ref);
  };
  const {press,app,path} = await launch(t,{prepare});
  const read = (cmd,flags={}) => bookCommand(cmd,[],flags,path);
  const before = read("transactions");
  const screen = press("down","enter","tab");
  assert.match(screen,/Uncategorized 6 +Transfers 1 +Overlaps 0/);
  assert.match(press("down","down","down","down","c","n"),/Income · Business/);
  app.type("Ticketing income");
  assert.match(press("enter"),/r +Preview rule[\s\S]*Save this transaction only/);
  const preview = press("r");
  assert.match(preview,/Create rule[\s\S]*Business checking[\s\S]*Ticketing income · Business/);
  assert.match(preview,/Money in only[\s\S]*d +Include both directions/);
  assert.match(press("d"),/Money in and out/);
  assert.match(press("d"),/Money in only/);
  assert.match(press("m"),/1 change[\s\S]*Exact description/);
  assert.match(press("a"),/1 change[\s\S]*\$50.00 only[\s\S]*Exact description/);
  assert.match(press("m"),/2 changes[\s\S]*\$50.00 only/);
  assert.match(preview,/2 existing transactions will change +· +\+\$100.00/);
  assert.match(press("escape"),/Save this transaction only/);
  assert.deepEqual(read("transactions"),before);
  assert.equal(read("rules").rules.length,0);
  assert.ok(!read("categories").categories.some(c=>c.name==="Ticketing income"));
  assert.match(press("r","shift+enter"),/Save and apply rule/);
  assert.match(press("enter"),/Uncategorized 4 +Transfers 1/);
  const [rule] = read("rules").rules;
  assert.equal(rule.match_payee,"stripe");
  assert.equal(rule.match_account_id,"business");
  assert.equal(rule.match_direction,"inflow");
  assert.equal(rule.scope_id,"business");
  assert.equal(read("categories").categories.find(c=>c.id===rule.category_id).kind,"income");
  assert.equal(read("transactions",{category:rule.category_id}).page.total,2);
  for (const row of read("transactions").transactions) {
    if (row.account_id==="business" && row.day<="2026-01-02") continue;
    assert.deepEqual(row,before.transactions.find(t=>t.evidence_id===row.evidence_id));
  }
  const db = openLedger(path);
  try {
    saveSnapshot(db,{start:"2026-01-07",end:"2026-01-08",revision:1},[
      bank("business",[["new","07","STRIPE"],["transfer","08","Stripe","ROBINHOOD_TRANSFER"]]),
      bank("personal",[["new","07","STRIPE"]]),
    ]);
  } finally {db.close();}
  const result = read("transactions",{category:rule.category_id});
  assert.equal(result.page.total,3);
  assert.ok(result.transactions.every(r=>r.account_id==="business" && r.lines[0].scope_id==="business"));
  const [posting] = bookCommand("explain",[result.transactions[0].transaction_id],{},path).revisions;
  assert.ok(posting.postings.some(p=>p.decisions.some(d=>d.origin==="rule" && d.rule_version_id===rule.id)));
  assert.equal(read("transactions",{status:"unmatched"}).page.total,2);
  assert.equal(read("verify").ok,true);
});

test("compact Transactions keeps rule consent separate and lets a new category change type while typing",interactive,async t=>{
  const {app,press,path} = await launch(t);
  app.resize(28,10);
  assert.match(press("down","enter","tab","c"),/Expense +Tab Household/);
  assert.match(press("n"),/Expense · Household/);
  app.type("Tickets");
  assert.match(press("down"),/Income · Household[\s\S]*Tickets/);
  assert.match(press("up"),/Expense · Household/);
  const preview = press("enter");
  assert.match(preview,/This one only +\[Enter\][\s\S]*r rule/);
  assert.match(press("r"),/Create rule · 2 changes[\s\S]*Money out only[\s\S]*Save rule +\[Enter\]/);
  assert.match(press("a"),/Create rule · 1 change[\s\S]*\$30.00 only/);
  press("escape","enter");
  assert.equal(bookCommand("rules",[],{},path).rules.length,0);
  assert.equal(bookCommand("transactions",[],{payee:"Elm",status:"uncategorized"},path).page.total,1);
});

test("Spending refreshes both category totals and contributing entries after a correction",interactive,async t=>{
  const {press,app} = await launch(t);
  assert.match(press("down","down","enter","enter","enter"),/Elm Cinema.*\$30.00/);
  assert.match(press("enter","c","right"),/Income +Tab Household/);
  press("left","n");
  app.type("Movies");
  assert.match(press("enter"),/New expense category[\s\S]*Movies/);
  const next = press("enter");
  assert.doesNotMatch(next,/Elm Cinema/);
  assert.match(next,/Uncategorized +\$219.00/);
  assert.match(press("escape"),/Spending +\$249.00[\s\S]*Movies +\$30.00[\s\S]*› Uncategorized +\$219.00/);
  app.resize(28,10);
  assert.match(press(),/Income & Spending\s+Household \[Tab\]/);
  assert.match(press("up"),/› Movies +\$30.00[\s\S]*←→ month/);
});

test("Transactions lets a person unlink a transfer and preview both sides before matching again",interactive,async t=>{
  const {press,path} = await launch(t);
  assert.match(press("down","enter","down","enter"),/u unlink/);
  assert.match(press("u"),/Unlink transfer[\s\S]*Restore both payments/);
  assert.match(press("enter"),/Unmatched transfer/);
  assert.match(press("escape","tab","tab"),/› Transfers 2/);
  assert.match(press("m","enter"),/Match transfer[\s\S]*\+?\$280.00[\s\S]*\$280.00/);
  assert.match(press("escape","escape"),/› Transfers 2/);
  assert.match(press("m","enter","enter"),/› Transfers 0[\s\S]*No unmatched transfers/);
  assert.equal(bookCommand("verify",[],{},path).ok,true);
});

test("Overlaps can be compared with a booked payment and resolved from Transactions",interactive,async t=>{
  const {press,path} = await launch(t);
  const {runFileImport} = await import("./file-import.mjs");
  const {writeFileSync} = await import("node:fs");
  const file = path+".csv";
  writeFileSync(file,"Date,Description,Amount\n2026-11-05,Alder Market,150.00\n");
  await runFileImport(file,{ledgerPath:path,options:{account:"gold-card",sign:"positive",apply:true}});
  assert.match(press("down","enter","tab","tab","tab"),/› Overlaps 1[\s\S]*m resolve/);
  assert.match(press("m"),/Keep separate[\s\S]*Possible duplicate/);
  assert.match(press("enter"),/Mark duplicate[\s\S]*Alder Market/);
  assert.match(press("enter"),/› Overlaps 0/);
  assert.equal(bookCommand("review",[],{},path).held.length,0);
  assert.equal(bookCommand("verify",[],{},path).ok,true);
});

test("Trends keeps the selected month and scope through navigation, edits and resize",interactive,async t=>{
  const {press,app}=await launch(t);
  const trends=press("down","down","enter");
  assert.match(trends,/Trends +Household \[Tab\]\s+─+\s+Month +Income +Spending +Net/);
  assert.match(trends,/› Nov 2026 +\$0.00 +\$249.00 +-\$249.00\s+Oct 2026 +\$0.00 +\$200.00 +-\$200.00/);
  assert.doesNotMatch(trends,/average|coverage/i);
  assert.match(press("down","tab"),/Business \[Tab\][\s\S]*› Oct 2026 +\$0.00 +\$110.00/);
  assert.match(press("tab"),/All \[Tab\][\s\S]*Nov 2026 +\$0.00 +\$409.00[\s\S]*› Oct 2026 +\$0.00 +\$310.00/);
  app.resize(28,10);
  assert.match(press("shift+tab"),/Business \[Tab\][\s\S]*› Oct 2026\s+Income +\$0.00\s+Spending +\$110.00\s+Net +-\$110.00/);
  app.resize(80,24);
  assert.match(press("s","escape","enter"),/Business \[Tab\][\s\S]*October 2026[\s\S]*Uncategorized +\$110.00/);
  assert.match(press("enter"),/Cedar Hardware · Studio.*\$20.00/);
  assert.match(press("escape","escape"),/Trends[\s\S]*› Oct 2026/);
  assert.match(press("t"),/Income & Spending[\s\S]*October 2026/);
  assert.match(press("right","shift+tab","t","enter","enter","enter"),/Elm Cinema/);
  assert.match(press("c","tab","enter","enter"),/Uncategorized +\$219.00/);
  assert.match(press("escape","escape"),/Trends[\s\S]*› Nov 2026 +\$0.00 +\$219.00 +-\$219.00/);
  assert.match(press("escape"),/› Trends/);
});

test("Category history shows the past six months, same-day comparisons and zero months, then opens the payments",interactive,async t=>{
  t.mock.timers.enable({apis:["Date"],now:Date.parse("2026-12-13T18:00:00Z")});
  const prepare=path=>{
    const db=createLedger(path);
    try {
      const rows=new Map();
      const purchase=(date,amount)=>rows.set(date,{date:"2026-"+date+"T16:00:00Z",type:"DEBIT_CARD",
        amount:"-"+amount,merchant:"Juniper Pizza",status:"POSTED"});
      for (const [date,amount] of [["05-01","1"],["06-01","111.35"],["07-01","198"],["09-02","361.75"],
        ["12-01","28.80"],["12-02","32.65"],["12-09","21.50"],["12-13","43"]]) purchase(date,amount);
      for (const day of ["01","04","07","10","14","18","21","24","27"]) {
        purchase("11-"+day,"31.80");
        if (day<"21") purchase("10-"+day,"31.80");
      }
      saveSnapshot(db,{start:"2026-05-01",end:"2026-12-13",revision:0},[{id:"bank",name:"Checking",kind:"checking",rows}]);
    } finally {db.close();}
    const category=applyEdit(path,"category",{name:"Takeout"}).category_id;
    applyEdit(path,"rule",{payee:"Juniper Pizza",category,scope:"household",from_day:"2026-01-01",reapply:true});
  };
  const {press,app,path}=await launch(t,{prepare});
  const trend=press("down","down","enter");
  assert.match(trend,/c category/);
  assert.match(press("c"),/Categories[\s\S]*Jun–Nov +Avg\/month[\s\S]*› Takeout +\$191\.35/);
  assert.equal(press("escape"),trend);
  assert.doesNotMatch(press("c","shift+enter"),/Trends \/ Takeout/);
  const current=press("enter");
  assert.match(current,/Trends \/ Takeout \[c\][\s\S]*Jun–Nov average +\$191\.35 \/ month/);
  assert.match(current,/Month +Count +Avg each +Total\s+› Dec to date +▒+ +4 +\$31\.49 +\$125\.95/);
  assert.match(current,/Dec vs Nov 1–13 +0 +-\$0\.31 +-\$1\.25/);
  const november=press("down");
  assert.match(november,/› Nov 2026 +█+ +9 +\$31\.80 +\$286\.20\s+Oct 2026 +█+ +6 +\$31\.80 +\$190\.80/);
  assert.match(november,/Nov vs Oct +\+3 +\$0\.00 +\+\$95\.40/);
  assert.match(november,/Aug 2026 +0 +— +\$0\.00/);
  assert.equal(app.find("Count").x+5,app.find("+3 ").x+2);
  assert.equal(press("c","escape"),november);
  assert.equal(press("enter").match(/Juniper Pizza/g).length,9);
  assert.match(press("enter"),/Juniper Pizza[\s\S]*\$31\.80/);
  assert.match(press("escape","left"),/Takeout +\$190\.80[\s\S]*October 2026/);
  assert.match(press("left","left"),/August 2026[\s\S]*No payments this month/);
  assert.match(press("escape"),/› Aug 2026 +0 +— +\$0\.00/);
  app.resize(28,10);
  assert.match(press("end"),/› May 2026 +\$1\.00[\s\S]*First recorded month/);
  assert.match(press("home","down"),/› Nov 2026 +\$286\.20[\s\S]*Nov vs Oct +\+\$95\.40\s+9 purchases +\$31\.80 avg/);
  app.resize(80,24);
  assert.match(press("escape"),/› Nov 2026 +\$0\.00 +\$286\.20/);
  assert.match(press("enter","c"),/Trends \/ Takeout[\s\S]*› Nov 2026/);
  assert.match(press("down","escape"),/October 2026[\s\S]*› Takeout +\$190\.80/);
  const report=bookCommand("trends",[],{category:"Takeout"},path);
  assert.equal(report.monthly_average_minor,"19135");
  assert.equal(report.months[0].previous_to_date.amount_minor,"12720");
  assert.equal(report.months[0].previous_to_date.end,"2026-11-13");
});

test("Category history follows scopes and refreshes after a payment leaves the category",interactive,async t=>{
  const {press,path}=await launch(t);
  const start=press("down","down","enter","c","enter");
  assert.match(start,/Trends \/ Uncategorized.*Household[\s\S]*› Nov 2026 +█+ +4 +\$67.25 +\$249.00/);
  assert.match(press("tab"),/Business \[Tab\][\s\S]*› Nov 2026 +█+ +2 +\$80.00 +\$160.00/);
  assert.match(press("tab"),/All \[Tab\][\s\S]*› Nov 2026 +█+ +5 +\$85.80 +\$409.00/);
  assert.match(press("tab","enter","enter"),/Elm Cinema/);
  assert.match(press("c","tab","enter","enter"),/Uncategorized +\$219.00/);
  assert.match(press("escape"),/Trends \/ Uncategorized[\s\S]*› Nov 2026 +█+ +3 +\$79.67 +\$219.00/);
  assert.equal(bookCommand("trends",[],{category:"expense"},path).months[0].amount_minor,"21900");
  assert.match(press("shift+tab","shift+tab"),/Business \[Tab\][\s\S]*\$190.00/);
  assert.match(press("escape"),/Trends +Business \[Tab\][\s\S]*› Nov 2026 +\$0.00 +\$190.00/);
});

test("A net refund extends left of zero and a stale drill cannot mix two monthly reports",interactive,async t=>{
  const prepare=path=>{
    createFixture(path);
    const category=applyEdit(path,"category",{name:"Meals"}).category_id;
    const rows=bookCommand("transactions",[],{},path).transactions;
    for (const day of ["2026-11-07","2026-10-20"]) {
      const row=rows.find(r=>r.day===day);
      applyEdit(path,"categorize",{category},row.lines[0].ref);
    }
  };
  const {press,path}=await launch(t,{prepare});
  const screen=press("down","down","enter","c","enter");
  assert.match(screen,/Trends \/ Meals[\s\S]*› Nov 2026 +█+│ +0 +— +-\$20\.00\s+Oct 2026 +│█+ +1 +\$40\.00 +\$40\.00/);
  assert.match(press("enter"),/Meals +-\$20\.00[\s\S]*Alder Market/);
  applyEdit(path,"category",{name:"Books"});
  assert.match(press("left"),/file changed/);
  assert.match(press("escape"),/Meals +-\$20\.00[\s\S]*November 2026[\s\S]*Alder Market/);
  assert.match(press("escape","c","down","enter"),/Trends \/ Uncategorized/);
});

test("Trends scrolls through a continuous calendar and keeps the current month when switching views",interactive,async t=>{
  const prepare=path=>{
    const db=createLedger(path);
    try {
      const rows=new Map([["2024-02-29","-90"],["2026-01-01","12345.67"]].map(([day,amount])=>
        [day,{date:day+"T16:00:00Z",type:"ACH",amount,merchant:"Sample",status:"POSTED"}]));
      saveSnapshot(db,{start:"2024-02-01",end:"2026-01-31",revision:0},[
        {id:"home",name:"Checking",kind:"checking",rows},
      ]);
    } finally {db.close();}
  };
  const {press,app}=await launch(t,{prepare});
  const screen=press("down","down","enter");
  assert.doesNotMatch(screen,/Household|Tab|Feb 2024/);
  assert.match(screen,/› Jan 2026 +\$12,345.67 +\$0.00 +\+\$12,345.67\s+Dec 2025 +\$0.00 +\$0.00 +\$0.00/);
  assert.match(press("end"),/› Feb 2024 +\$0.00 +\$90.00 +-\$90.00/);
  assert.match(press("up","enter"),/March 2024[\s\S]*No posted activity/);
  assert.match(press("escape","home"),/› Jan 2026/);
  assert.match(press("t","right","t"),/› Feb 2026 +\$0.00 +\$0.00 +\$0.00/);
  app.resize(28,10);
  assert.match(press("down"),/› Jan 2026[\s\S]*Net +\+\$12,345.67/);
});

test("Spending groups mixed months under separate headings and scrolls past headings on small screens",interactive,async t=>{
  const prepare = path => {
    const db = createLedger(path);
    try {
      const rows = new Map([["rent","-100"],["pay","300"]].map(([key,amount])=>
        [key,{date:"2026-11-13T12:00:00Z",merchant:key,type:"ACH",amount,status:"POSTED"}]));
      saveSnapshot(db,{start:"2026-11-01",end:"2026-11-13",revision:0},[
        {id:"cash",name:"Checking",kind:"checking",confirmedCoverage:false,rows},
      ]);
    } finally {db.close();}
  };
  const {press,app}=await launch(t,{prepare});
  assert.match(press("down","down"),/› Trends +Monthly income and spending/);
  const month=press("enter","enter");
  assert.match(month,/Income & Spending/);
  assert.doesNotMatch(month,/coverage|by category|Categories|Household|Business|Tab/i);
  assert.equal(press("tab"),month);
  assert.match(month,/Cash flow\s+Income +\$300.00\s+Spending +\$100.00\s+Net +\$200.00\s+Income\s+› Uncategorized +\$300.00\s+Spending\s+Uncategorized +\$100.00/);
  assert.match(press("enter"),/Income[\s\S]*pay +Checking +\$300.00/);
  press("escape");
  app.resize(28,10);
  assert.match(press(),/Cash flow[\s\S]*Income +1 \/ 2\s+› Uncategorized +\$300.00/);
  assert.match(press("down"),/Spending +2 \/ 2\s+› Uncategorized +\$100.00[\s\S]*←→ month/);
  assert.match(press("c"),/Spending[\s\S]*› Nov 2026 +█+ +\$100\.00/);
  assert.match(press("c","down","enter"),/Income[\s\S]*› Nov 2026 +█+ +\$300\.00/);
  assert.match(press("escape"),/Income +1 \/ 2[\s\S]*› Uncategorized +\$300.00/);
  assert.match(press("left"),/No posted activity/);
});

test("Income & Spending shows scopes after the first business edit and ignores unused legacy scopes",interactive,async t=>{
  for (const legacy of [false,true]) {
    const prepare = path => {
      const db=createLedger(path);
      try {
        assert.deepEqual(db.prepare("SELECT id FROM scopes").all().map(r=>r.id),["household"]);
        if (legacy) db.exec("INSERT INTO scopes VALUES ('business','Business','business')");
        const rows=new Map([["one",{date:"2026-11-10T16:00:00Z",type:"DEBIT_CARD",amount:"-12",merchant:"Cafe",status:"POSTED"}]]);
        saveSnapshot(db,{start:"2026-11-01",end:"2026-11-30",revision:0},[
          {id:"home",name:"Checking",kind:"checking",rows},
        ]);
      } finally {db.close();}
    };
    const {press,app,path}=await launch(t,{prepare});
    app.resize(28,10);
    assert.match(press("down","down"),/› Trends +\[Enter\]/);
    assert.doesNotMatch(press("enter","enter","tab"),/Household|Business|Tab/);
    app.resize(80,24);
    assert.doesNotMatch(press("enter"),/Household|Business/);
    assert.match(press("enter","c","tab","enter"),/Uncategorized · Business/);
    assert.match(press("enter","escape"),/Income & Spending +Household \[Tab\][\s\S]*No posted activity/);
    assert.match(press("tab"),/Business \[Tab\][\s\S]*Uncategorized +\$12.00/);
    assert.match(press("left"),/Business \[Tab\][\s\S]*No posted activity/);
    assert.match(press("right","enter","enter","c","tab","enter","enter"),/Scope +Household/);
    assert.match(press("escape","escape"),/Income & Spending[\s\S]*Uncategorized +\$12.00/);
    assert.doesNotMatch(press("tab"),/Household|Business|Tab/);
    assert.equal(bookCommand("verify",[],{},path).ok,true);
  }
});

test("an enabled business rule makes the second scope available before its first match",interactive,async t=>{
  const prepare=path=>{
    const db=createLedger(path);
    try {
      saveSnapshot(db,{start:"2026-11-01",end:"2026-11-30",revision:0},[
        {id:"home",name:"Checking",kind:"checking",rows:new Map()},
      ]);
    } finally {db.close();}
  };
  const {press,path}=await launch(t,{prepare});
  const rule=applyEdit(path,"rule",{payee:"Software",scope:"business",from_day:"2026-11-01"});
  assert.match(press("down","down","enter","tab"),/Trends +Business \[Tab\]/);
  press("escape");
  applyEdit(path,"rule",{id:rule.rule_id,enabled:false});
  assert.doesNotMatch(press("enter","tab"),/Household|Business|Tab/);
});

test("create, rename, assign and drill into shared categories across scopes",interactive,async t=>{
  const {press,path,app}=await launch(t);
  const scopes=()=>bookCommand("scopes",[],{},path).scopes;
  assert.match(press("down","down","enter","enter","s"),/Scopes[\s\S]*Household[\s\S]*Business[\s\S]*All/);
  press("n");
  app.type("Studio");
  assert.match(press("enter"),/Create scope[\s\S]*Studio/);
  assert.equal(scopes().length,2);
  assert.match(press("enter"),/Studio \[Tab\][\s\S]*No posted activity/);
  const id=scopes().find(s=>s.name==="Studio").id;
  press("s","r");
  app.type("Shows");
  assert.match(press("enter","enter"),/Shows \[Tab\]/);
  assert.equal(scopes().find(s=>s.id===id).name,"Shows");
  assert.match(press("tab"),/All \[Tab\][\s\S]*Spending +\$409.00/);
  assert.match(press("shift+tab"),/Shows \[Tab\]/);
  assert.match(press("escape","escape","up","up","enter","home"),/Mercury Studio Checking/);
  const rows=press();
  const at=rows.split("\n").filter(l=>/transactions? +2026/.test(l)).findIndex(l=>l.includes("Mercury"));
  for (let i=0;i<at;i++) press("down");
  assert.match(press("enter","s"),/Account scope[\s\S]*Mercury Studio Checking[\s\S]*Business +default/);
  assert.match(press(),/b  Use Studio LLC/);
  assert.match(press("b"),/Default scope\s+Studio LLC[\s\S]*create a new scope/);
  press("escape");
  assert.equal(scopes().length,3);
  assert.match(press("down","enter"),/Default scope\s+Shows[\s\S]*2 existing payments will move/);
  assert.match(press("enter","enter"),/Scope +Shows/);
  assert.match(press("c"),/Tab Shows/);
  assert.match(press("tab"),/Tab Household/);
  assert.match(press("shift+tab"),/Tab Shows/);
  press("n");
  app.type("Software");
  assert.match(press("enter","enter"),/Category +Software\s+Scope +Shows/);
  assert.match(press("escape","escape","escape","down","down","enter","enter","tab","tab"),/Shows \[Tab\][\s\S]*Software +\$120.00/);
  assert.match(press("tab","enter"),/Software +\$120.00[\s\S]*Birch Software +Shows/);
});

test("Settings dispatches file actions and a temporary sample hides live connections",interactive,async t=>{
  let pending;
  const actions=[];
  const {press,path} = await launch(t,{inTerminal:task=>{pending=task;},
    manageFile:(command,path)=>{ actions.push([command,path]); }});
  const settings=press("end","enter");
  assert.match(settings,/Settings[\s\S]*Save a backup[\s\S]*Agent access/);
  press("end","up","enter");
  await pending();
  assert.deepEqual(actions,[["sample",path]]);
  const sample=await launch(t,{sample:true});
  assert.match(sample.press(),/Sample moneyfile.*temporary/);
  assert.doesNotMatch(sample.press(),/Connections|Sync now|Agent access|Settings/);
  assert.match(sample.press("down","down","enter"),/Trends/);
});

test("Sync exposes automatic sync and offline health without enabling a job",interactive,async t=>{
  const {press}=await launch(t);
  assert.doesNotMatch(press("end","enter"),/Automatic sync/);
  const sync=press("escape","up","up","enter");
  assert.match(sync,/Sync now[\s\S]*Automatic sync[\s\S]*Sync health/);
  assert.match(press("down","enter"),/Enable daily sync[\s\S]*Automatic sync is off/);
  assert.match(press("escape","down","enter"),/No sync attempts recorded/);
});

test("Backups shows the current folder, daily setting and available snapshots",interactive,async t=>{
  let pending, action;
  const {press,path} = await launch(t,{inTerminal:task=>{pending=task;},
    manageFile:(...args)=>{ action=args; }});
  const {saveBackup} = await import("./book/backup.mjs");
  const {destination} = saveBackup(path);
  press("end","enter");
  for (let i=0;i<9 && !/› Backups/.test(press());i++) press("down");
  assert.match(press("enter"),/Save now[\s\S]*Daily backups off/);
  assert.match(press("down","enter"),/Snapshots[\s\S]*manual/);
  if (!process.env.MONEYFILE_LEDGER_PATH) {
    press("enter");
    await pending();
    assert.deepEqual(action,["restore",path,destination]);
  }
  press("escape","down","enter");
  await pending();
  assert.deepEqual(action,["backups",path,"daily"]);
});
