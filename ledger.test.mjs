import { applyEdit, previewEdit } from "./fixtures/edits.mjs";
import { bookCommand } from "./book/commands.mjs";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { openLedger, saveSnapshot, syncWindow, syncedAccountSummary } from "./ledger.mjs";
import { createLedger, readLedger } from "./book/store.mjs";
import { breakdown, readSpending } from "./spending.mjs";
import { snapshot } from "./robinhood.mjs";

test("readers and writers reject another application's version-one database", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "moneyfile-format-"));
  t.after(() => rmSync(dir, { recursive: true }));
  const path = join(dir, "other.sqlite");
  const other = new DatabaseSync(path);
  other.exec(
    "PRAGMA user_version=1; CREATE TABLE example(value TEXT); INSERT INTO example VALUES ('original')",
  );
  other.close();
  for (const open of [readLedger, openLedger])
    assert.throws(() => open(path), /Unsupported moneyfile format/);
  const check = new DatabaseSync(path, { readOnly: true });
  try {
    assert.equal(check.prepare("SELECT value FROM example").get().value, "original");
    assert.equal(check.prepare("SELECT count(*) AS n FROM sqlite_schema").get().n, 1);
  } finally {
    check.close();
  }
});

test("source evidence retains declined, failed and pending purchases while only posted purchases enter the journal", () => {
  const db = createLedger(":memory:");
  try {
    const day = "2026-03-10";
    const statuses = ["DECLINED", "FAILED", "PENDING", "POSTED"];
    const rows = new Map(
      statuses.map((status) => [
        status,
        {
          date: day + "T17:00:00Z",
          type: "PURCHASE",
          merchant: status,
          status,
          amount: "10.00",
        },
      ]),
    );
    saveSnapshot(db, { start: day, end: day, revision: 0 }, [{ id: "gold-card", name: "Card", rows }]);
    const evidence = db
      .prepare(
        "SELECT json_extract(payload,'$.status') AS status FROM latest_evidence WHERE kind='activity' ORDER BY status",
      )
      .all();
    assert.deepEqual(
      evidence.map((row) => row.status),
      statuses,
    );
    assert.equal(db.prepare("SELECT count(*) AS n FROM current_activity").get().n, 4);
    assert.equal(db.prepare("SELECT count(*) AS n FROM current_entries").get().n, 1);
    assert.equal(db.prepare("SELECT amount_minor FROM spending_lines").get().amount_minor, 1000);
  } finally {
    db.close();
  }
});

test("repeated sync, changed tips, replaced pending IDs, and atomic rollback", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "moneyfile-test-"));
  const db = createLedger(join(dir, "book.sqlite"));
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true });
  });
  const row = {
    id: "auth",
    date: "2026-12-04T17:25:18-08:00",
    status: "PENDING",
    type: "PURCHASE",
    merchant: "Restaurant",
    amount: "48.76",
  };
  const save = (rows) =>
    saveSnapshot(db, syncWindow(db, new Date("2026-12-05T18:00:00Z")), [
      { id: "card", name: "Card", rows: new Map(rows.map((r) => [r.id, r])) },
    ])[0];
  assert.equal(save([row]).added, 1);
  assert.deepEqual(save([row]), { name: "Card", added: 0, updated: 0, removed: 0 });
  assert.equal(save([{ ...row, amount: "57.00", status: "POSTED" }]).updated, 1);
  const stored = () =>
    db
      .prepare(
        "SELECT record_key,source_amount_minor FROM current_activity WHERE status<>'withdrawn' ORDER BY record_key",
      )
      .all();
  assert.deepEqual(
    stored().map((r) => r.source_amount_minor),
    [5700],
  );

  // Two purchases at the same merchant must remain distinct even with identical amounts.
  const other = { ...row, id: "other" };
  save([other]);
  assert.equal(save([{ ...other, id: "replacement", amount: "55.50", status: "POSTED" }]).removed, 1);
  assert.deepEqual(
    stored().map((r) => r.record_key),
    ["auth", "replacement"],
  );
  const revision = () => db.prepare("SELECT revision FROM sync_state").get().revision;
  const before = revision();
  assert.throws(() => save([other, { ...other, id: "bad", amount: "unknown" }]), /invalid USD/);
  assert.equal(revision(), before);
  assert.equal(stored().length, 2);
});

test("bank details update independently of posting versions, manual decisions and notes",t=>{
  const dir = mkdtempSync(join(tmpdir(),"moneyfile-details-"));
  const path = join(dir,"sample.moneyfile");
  const db = createLedger(path);
  t.after(()=>{db.close();rmSync(dir,{recursive:true});});
  const row = {date:"2026-11-12T12:00:00Z",type:"PURCHASE",status:"POSTED",merchant:"Cafe",amount:"12",
    person:"Alex",card_last4:"0002",account_last4:"123456789",details:{unrelated:"private"}};
  const save = ()=>saveSnapshot(db,syncWindow(db,new Date("2026-11-13T12:00:00Z")),[
    {id:"gold-card",name:"Card",rows:new Map([["id",row]])},
  ])[0];
  const current = ()=>bookCommand("transactions",[],{details:true},path).transactions[0];
  assert.equal(save().added,1);
  const tx = current().transaction_id;
  applyEdit(path,"categorize",{scope:"business"},tx);
  applyEdit(path,"note",{note:"Sample",needs_review:true},tx);
  const before = current();
  assert.deepEqual(before.details,{person:"Alex",card_last4:"0002"});
  row.person = "Sam";
  assert.equal(save().updated,1);
  assert.equal(save().updated,0);
  assert.deepEqual(current(),{...before,details:{person:"Sam",card_last4:"0002"}});
  const history = bookCommand("explain",[tx],{},path);
  assert.equal(history.revisions.length,before.version);
  assert.deepEqual(history.detail_history.map(d=>d.details.person),["Alex","Sam"]);
  assert.equal(db.prepare("SELECT count(*) n FROM evidence WHERE kind='activity'").get().n,1);
});

test("deposit account discovery and pagination through empty and overlapping pages", async () => {
  const row = { id: "tx1" };
  const progress = [];
  const accounts = await snapshot(
    async (tool, args) => {
      if (tool === "get_bank_accounts")
        return {
          bank_accounts: [
            { id: "checking", name: "Checking", account_type: "CHECKING" },
            { id: "savings", name: "Savings", account_type: "SAVINGS" },
          ],
        };
      if (tool === "get_credit_card_account") return { credit_account: { current_balance: "43.21" } };
      if (tool === "get_banking_transactions" && args.account_id === "savings") {
        assert.equal(args.start_date, "2026-01-01");
        return { status: "ok", transactions: [] };
      }
      switch (args.cursor) {
        case undefined:
          return { status: "ok", transactions: [], next: "A" };
        case "A":
          return { status: "ok", transactions: [row], next: "B" };
        case "B":
          return { status: "ok", transactions: [row, { id: "tx2" }] };
        default:
          assert.fail("Unexpected cursor");
      }
    },
    { start: "2026-11-06", end: "2026-12-05", historyStart: "2026-01-01", coveredIds: new Set(["checking"]) },
    name => progress.push(name),
  );
  assert.deepEqual(progress,["Checking","Savings","Gold Card"]);
  assert.equal(accounts.at(-1).currentBalance,"43.21");
  assert.deepEqual(
    accounts.map((a) => [a.id, a.rows.size]),
    [
      ["checking:checking", 2],
      ["savings:savings", 0],
      ["gold-card", 2],
    ],
  );
});

test("spending reconciles posted purchases and remembers a correction across sync and reopen", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "moneyfile-spending-"));
  const path = join(dir, "book.sqlite");
  t.after(() => rmSync(dir, { recursive: true }));
  const db = createLedger(path);
  const now = new Date();
  const row = (id, type, amount, status = "POSTED") => [
    id,
    { id, type, amount, status, merchant: "Example", date: now.toISOString() },
  ];
  const accounts = [
    {
      id: "gold-card",
      name: "Gold Card",
      rows: new Map([
        row("a", "PURCHASE", "25.00"),
        row("b", "REFUND", "-3.00"),
        row("c", "PAYMENT", "-25.00"),
        row("d", "PURCHASE", "7.00", "PENDING"),
      ]),
    },
    {
      id: "checking:demo",
      name: "Checking",
      rows: new Map([
        row("e", "CREDIT_CARD_PAYMENT", "-25.00"),
        row("f", "ACH", "-10.00"),
        row("g", "DEBIT_CARD", "-6.00"),
      ]),
    },
  ];
  try {
    saveSnapshot(db, syncWindow(db, now), accounts);
    const before = readSpending(path);
    assert.match(breakdown(before), /Posted household spending  \$38.00/);
    const purchase = before.entries.find((e) => e.type === "PURCHASE");
    const stale = previewEdit(path, "categorize", { scope: "transfer" }, purchase.ref);
    applyEdit(path, "categorize", { scope: "business" }, purchase.ref);
    assert.throws(() => bookCommand("apply", [stale], {}, path), /stale_preview/);
    saveSnapshot(db, syncWindow(db, now), accounts);
  } finally {
    db.close();
  }
  const report = breakdown(readSpending(path));
  assert.match(report, /Posted household spending  \$13.00/);
  assert.equal(readSpending(path,undefined,"business").cashflow.spending_minor,"2500");
});

test("savings balance is available offline even without transactions and refreshes in place", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "moneyfile-deposits-"));
  t.after(() => rmSync(dir, { recursive: true }));
  const path = join(dir, "book.sqlite");
  const db = createLedger(path);
  try {
    const now = new Date("2026-12-05T18:00:00Z");
    const account = {
      id: "savings:one",
      externalId: "one",
      name: "Joint Savings",
      kind: "savings",
      rows: new Map(),
      currentBalance: "0",
      observedAt: now.toISOString(),
    };
    const sync = () => saveSnapshot(db, syncWindow(db, now), [account]);
    sync();
    assert.match(syncedAccountSummary(path), /Joint Savings · \$0.00 balance as of/);
    account.currentBalance = "108007.9";
    sync();
    assert.match(syncedAccountSummary(path), /Joint Savings · \$108,007.90 balance as of/);
    assert.equal(
      db
        .prepare(
          "SELECT count(*) AS n FROM balance_observations b JOIN latest_evidence e ON e.id=b.evidence_id WHERE b.basis='posted'",
        )
        .get().n,
      1,
    );
    assert.equal(db.prepare("SELECT kind FROM accounts").get().kind, "savings");
    assert.ok(syncWindow(db, now).coveredIds.has("one"));
  } finally {
    db.close();
  }
});

test("accounts shows signed Gold Card balances and hides only known zeroes in the overview", async t => {
  const dir = mkdtempSync(join(tmpdir(), "moneyfile-card-balance-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "my.moneyfile");
  const db = createLedger(path);
  const now = new Date("2026-11-08T12:00:00Z");
  try {
    saveSnapshot(db, syncWindow(db, now), [
      { id: "gold-card", name: "Gold Card", currentBalance: "12.34" },
      { id: "checking:empty", name: "Empty checking", currentBalance: "0.00" },
      { id: "checking:unknown", name: "Unknown checking" },
    ].map(a => ({ ...a, observedAt: now.toISOString(), rows: new Map() })));
  } finally { db.close(); }
  const { accountSummary } = await import("./accounts.mjs");
  const overview = accountSummary(path);
  assert.match(overview, /Gold Card.*-\$12\.34/);
  assert.match(overview, /Unknown checking/);
  assert.doesNotMatch(overview, /Empty checking/);
  assert.match(accountSummary(path, {details:true}), /Empty checking/);
});

test("Gold Card balance counts on the New York evening it was observed", t => {
  const dir = mkdtempSync(join(tmpdir(), "moneyfile-evening-"));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  const path = join(dir,"my.moneyfile"), db = createLedger(path);
  try {
    db.exec("UPDATE book SET reporting_zone='America/New_York'");
    for (const [observedAt,currentBalance] of [
      ["2026-11-09T02:59:39Z","12.34"], ["2026-11-09T08:00:00Z","25.00"],
    ]) {
      saveSnapshot(db,syncWindow(db,new Date(observedAt)),[
        {id:"gold-card",name:"Gold Card",currentBalance,observedAt,rows:new Map()},
      ]);
    }
  } finally { db.close(); }
  const report = day => bookCommand("net-worth",[],{"as-of":day},path);
  assert.equal(report("2026-11-07").accounts[0].amount_minor,null);
  assert.equal(report("2026-11-08").known_subtotal_minor,"-1234");
  assert.equal(report("2026-11-08").complete,true);
  assert.equal(report("2026-11-09").known_subtotal_minor,"-2500");
});

test("automatic transfers require unique two-sided evidence and respect corrections and unlinking",t=>{
  const dir=mkdtempSync(join(tmpdir(),"moneyfile-transfer-"));
  const path=join(dir,"test.moneyfile");
  const db=createLedger(path);
  t.after(()=>{
    db.close();
    rmSync(dir,{recursive:true,force:true});
  });
  const bank=(id,rows)=>({id,name:id,kind:"checking",rows:new Map(rows.map(([key,day,amount,type="INTERNAL_TRANSFER"])=>
    [key,{date:"2026-11-"+day+"T16:00:00Z",type,merchant:"Example",status:"POSTED",amount:String(amount)}]))});
  const source=bank("Checking",[["single","02",-60],["ambiguous","03",-40],["ach","04",-50,"ACH"],
    ["manual","06",-10],["distant","10",-20],["revision","12",-25]]);
  const destination=bank("Savings",[["single","05",60],["a","03",40],["b","04",40],["ach","04",50,"ACH"],
    ["manual","06",10],["distant","14",20],["revision","12",25]]);
  const sync=(revision,...accounts)=>saveSnapshot(db,{revision,start:"2026-11-01",end:"2026-11-30"},accounts);
  const read=()=>bookCommand("transactions",[],{},path).transactions;
  sync(0,source);
  applyEdit(path,"categorize",{type:"expense"},read().find(r=>r.amount_minor==="-1000").transaction_id);
  sync(1,source,destination);
  const pairs=()=>read().filter(r=>r.counterpart);
  assert.deepEqual(pairs().map(r=>r.amount_minor).sort(),["-2500","-6000","2500","6000"]);
  const ambiguous=read().find(r=>r.amount_minor==="-4000");
  assert.equal(bookCommand("matches",[ambiguous.transaction_id],{},path).candidates.length,2);
  const pair=pairs().find(r=>r.amount_minor==="6000");
  assert.equal(bookCommand("explain",[pair.transaction_id],{},path).revisions.at(-1).postings.length,4);
  applyEdit(path,"unmatch",{},pair.transaction_id);
  sync(2,source,destination);
  assert.equal(pairs().length,2);
  destination.rows.get("revision").type="ACH";
  sync(3,source,destination);
  assert.equal(pairs().length,0);
  assert.equal(read().find(r=>r.amount_minor==="-1000").lines[0].flow,"expense");
  assert.equal(bookCommand("verify",[],{},path).ok,true);
});
