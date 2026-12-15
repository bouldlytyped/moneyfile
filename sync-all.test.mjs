import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync, rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {syncAll} from "./sync-all.mjs";
import {refreshHoldingPrices} from "./quotes.mjs";
import {applyEdit} from "./fixtures/edits.mjs";
import {createLedger} from "./ledger.mjs";
import {storeBrokerage, brokerageAt} from "./brokerage.mjs";

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(),"moneyfile-sync-"));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  return join(dir,"my.moneyfile");
}

test("sync scopes prices to open holdings and continues after a bank failure", async t => {
  const path = fixture(t), day = "2026-01-01";
  for (const [account,symbol,shares] of [["Main","ABC","2"],["Main","SOLD","0"],["IRA","ABC","1"],["IRA","XYZ","2"]]) {
    applyEdit(path,"holding",{account,accountType:"IRA",asOf:day,kind:"position",symbol,shares});
  }
  const calls = [], progress = [];
  const options = {path,onProgress:event => progress.push(event),lock:fn => fn(),bank:async name => {
    calls.push(name);
    if (name === "mercury") throw Error("fixture offline");
    return null;
  },prices:args => refreshHoldingPrices({...args,day,getKey:async () => "fixture",pace:async () => {},
    request:async url => {
      const symbol = url.searchParams.get("symbol");
      calls.push(symbol);
      return Response.json({"Global Quote":{"01. symbol":symbol,"05. price":"2","07. latest trading day":day}});
    }})};
  const all = await syncAll(options);
  assert.equal(all.ok,false);
  assert.deepEqual(all.errors,[{source:"mercury",message:"fixture offline"}]);
  assert.deepEqual(all.quotes.map(q => q.symbol).sort(),["stock:ABC","stock:XYZ"]);
  assert.deepEqual(calls,["robinhood","mercury","ABC","XYZ"]);
  assert.deepEqual(progress.map(e => [e.source,e.status]),[
    ["robinhood","checking"],["robinhood","skipped"],["mercury","checking"],["mercury","failed"],
    ["quotes","checking"],["quotes","fetching"],["quotes","fetching"],
  ]);
  assert.deepEqual(progress.at(-1),{source:"quotes",status:"fetching",provider:"Alpha Vantage",symbol:"stock:XYZ",index:2,total:2});

  applyEdit(path,"holding",{account:"Wallet",accountType:"Digital assets",asOf:day,kind:"position",symbol:"XYZ",units:"2"});
  calls.length = 0;
  progress.length = 0;
  const stocks = await syncAll({...options,connection:"stocks"});
  assert.deepEqual(stocks.quotes.map(q => q.symbol).sort(),["stock:ABC","stock:XYZ"]);
  const crypto = await syncAll({...options,connection:"crypto"});
  assert.deepEqual(crypto.quotes.map(q => q.symbol),["crypto:XYZ"]);
  assert.deepEqual(calls,[]);
  assert.ok(progress.every(e => e.status === "checking"));
});

test("a Connections sync runs just the selected bank under the grant lock",async t => {
  const calls = [], progress = [];
  const options = {
    path:fixture(t), lock:async fn => { calls.push("lock"); return fn(); },
    onProgress:e=>progress.push([e.source,e.status]),
    bank:async (name,month,{skipUnconnected,onAccount}) => {
      calls.push(name);
      assert.equal(skipUnconnected,false);
      onAccount("Joint checking");
      return {accounts:[{name:"Joint checking"}]};
    },
    bridge:async () => { calls.push("simplefin"); throw Error("Bridge offline"); },
    prices:async () => { calls.push("prices"); return []; },
  };
  const result = await syncAll({...options,connection:"mercury"});
  assert.equal(result.ok,true);
  assert.equal(result.banks[0].source,"mercury");
  const failed = await syncAll({...options,connection:"simplefin"});
  assert.equal(failed.ok,false);
  assert.deepEqual(failed.errors,[{source:"simplefin",message:"Bridge offline"}]);
  assert.deepEqual(calls,["lock","mercury","lock","simplefin"]);
  assert.deepEqual(progress,[["mercury","checking"],["mercury","fetching"],["mercury","complete"],
    ["simplefin","checking"],["simplefin","failed"]]);
});

test("syncing one brokerage account preserves the other account and its date", t => {
  const db = createLedger(fixture(t));
  try {
    const accounts = ["A","B"].map(key => ({key,name:key,total:"5",cash:"5",currency:"USD",positions:[],breakdown:{}}));
    storeBrokerage(db,"2026-01-01","2026-01-01T12:00:00Z",accounts);
    storeBrokerage(db,"2026-01-02","2026-01-02T12:00:00Z",[{...accounts[0],total:"6",cash:"6"}],undefined,true);
    assert.deepEqual(brokerageAt(db,"2026-01-02").accounts.map(a => [a.name,a.total_value,a.day]),
      [["A","6","2026-01-02"],["B","5","2026-01-01"]]);
  } finally { db.close(); }
});
