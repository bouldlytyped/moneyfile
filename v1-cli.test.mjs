import test from "node:test";
import { accountInventory } from "./accounts.mjs";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createFixture } from "./fixtures/test-ledger.mjs";
import { legacyRules } from "./fixtures/edits.mjs";
import { openLedger, saveSnapshot, syncWindow } from "./ledger.mjs";
import { change } from "./book/store.mjs";
import { recordActivity } from "./book/journal.mjs";
import { recordPrice } from "./book/observations.mjs";

const binary = fileURLToPath(new URL("./bin/moneyfile.mjs", import.meta.url));
function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), "moneyfile-v1-cli-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "book.sqlite");
  const env = { ...process.env, MONEYFILE_LEDGER_PATH: path };
  const invoke = (...args) =>
    spawnSync(process.execPath, [binary, ...args, "--json"], { env, encoding: "utf8" });
  const run = (...args) => {
    const r = invoke(...args);
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  };
  const apply = (...args) => run("apply", run(...args).token);
  const text = (...args) => {
    const result = spawnSync(process.execPath, [binary, ...args], { env, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };
  return { path, dir, run, invoke, env, apply, text };
}
const hash = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");

test("standalone preview is read-only, competing applies serialize, receipts replay and report references expire", async (t) => {
  const { path, run, env, invoke } = setup(t);
  createFixture(path);
  const before = hash(path);
  const report = run("compare", "2026-10", "2026-11");
  const rows = run("explain", report.explain_ref);
  assert.equal(report.change_minor, "4000");
  assert.deepEqual(report.change_range_minor, ["4000", "4900"]);
  assert.equal(rows.periods.length, 2);
  assert.deepEqual(
    rows.periods.map((period) => {
      const split = period.entries.find((line) => line.payee === "Cedar Hardware");
      return [split.cents, split.transaction_total_minor];
    }),
    [
      [6000, "8000"],
      [8000, "12000"],
    ],
  );
  const check = run("review").items.find((r) => r.payee === "Check awaiting classification");
  const home = run("categorize", check.ref, "--scope", "household"),
    studio = run("categorize", check.ref, "--scope", "business");
  assert.equal(hash(path), before);
  const tokens = [home.token, studio.token];
  const children = tokens.map((token) =>
    spawn(process.execPath, [binary, "apply", token, "--json"], { env, stdio: "ignore" }),
  );
  const statuses = await Promise.all(children.map((child) => once(child, "exit").then(([code]) => code)));
  assert.deepEqual([...statuses].sort(), [0, 1]);
  const receipt = run("apply", tokens[statuses.indexOf(0)]);
  assert.deepEqual(run("apply", tokens[statuses.indexOf(0)]), receipt);
  assert.match(invoke("apply", tokens[statuses.indexOf(1)]).stderr, /stale_preview/);
  assert.match(invoke("explain", report.explain_ref).stderr, /revision_unavailable/);
  assert.equal(run("explain", check.ref).revisions.length, 2);
  assert.equal(run("verify").ok, true);
});

test("the account register pages movements, searches payees and explains the full receipt once", t => {
  const {path, run, invoke, text} = setup(t);
  createFixture(path);
  const before = hash(path);
  assert.equal(run("describe","transactions").effect, "read");
  const first = run("transactions","--account","robinhood gold card","--limit","2");
  assert.deepEqual(first.page,{total:10,offset:0,limit:2,next_offset:2});
  const [pending,payment] = first.transactions;
  assert.equal(pending.status,"pending");
  assert.equal(pending.transaction_id,null);
  assert.deepEqual(pending.lines,[]);
  assert.equal(pending.amount_minor,"-4500");
  assert.equal(payment.amount_minor,"28000");
  assert.equal(run("transactions","--status","posted").page.total,14);
  assert.equal(run("transactions","--status","pending").page.total,1);
  assert.equal(run("transactions","--status","review").page.total,10);
  const rows = run("transactions","--account","gold-card","--offset","2").transactions;
  assert.equal(rows[2].amount_minor,"2000");
  const report = run("transactions","--from","2026-11-10","--to","2026-11-10",
    "--payee","DaR hArD","--amount-minor=-12000","--category","expense");
  assert.equal(report.page.total,1);
  const [purchase] = report.transactions;
  assert.deepEqual(purchase,rows[1]);
  assert.equal(purchase.details,undefined);
  const detail = run("transactions","--transaction",purchase.transaction_id,"--details").transactions[0];
  assert.deepEqual(detail.details,{person:"Alex",card_last4:"0123"});
  assert.match(text("transactions","--transaction",purchase.transaction_id,"--details"),/Person · Alex\s+Card · •••• 0123/);
  assert.equal(run("explain",purchase.lines[0].ref).detail_history.length,1);
  assert.equal(JSON.stringify(run("review","--group-by","payee")).includes("Alex"),false);
  const sides = run("transactions","--transaction",payment.transaction_id,"--details").transactions;
  assert.deepEqual(sides.map(r=>r.details),[{card_last4:"0123"},{account_last4:"4567"}]);
  assert.equal(purchase.payee,"Cedar Hardware");
  assert.deepEqual(purchase.lines.map(l=>[l.amount_minor,l.scope_id]),[["8000","household"],["4000","business"]]);
  const history = run("explain",purchase.lines[0].ref);
  assert.equal(history.transaction_id,purchase.transaction_id);
  assert.equal(history.revisions.length,purchase.version);
  assert.equal(history.book_revision,report.book_revision);
  assert.equal(run("transactions","--payee","%").page.total,0);
  assert.match(text("transactions","--account","gold-card"),/Cedar Hardware · -\$120\.00 · Split · 2 lines/);
  for (const args of [["--from","2026-02-30"],["--from","2026-11-01","--to","2026-10-01"],
    ["--amount-minor","1.5"],["--category","missing"],["--account","unknown"],["--status","other"],["--limit","0"]])
    assert.notEqual(invoke("transactions",...args).status,0);
  assert.equal(hash(path),before);
});

test("review groups complete sets of scoped lines before paging and keeps refunds separate",t=>{
  const {path,run,invoke} = setup(t);
  createFixture(path);
  const before = hash(path);
  assert.ok(run("describe","review").fields.includes("group-by"));
  const payees = (...args)=>run("review",...args,"--group-by","payee");
  const all = payees();
  const cedar = all.groups.find(g=>g.payee==="Cedar Hardware");
  assert.equal(cedar.transaction_count,2);
  assert.equal(cedar.line_count,4);
  assert.equal(cedar.total_minor,"20000");
  assert.equal(cedar.first_day,"2026-10-10");
  assert.equal(cedar.last_day,"2026-11-10");
  assert.deepEqual(cedar.accounts.map(a=>a.account_id),["gold-card"]);
  assert.equal(cedar.common_amounts.length,4);
  assert.deepEqual(payees("--limit","1").groups,[cedar]);
  assert.deepEqual(payees("--limit","1","--offset","1").groups,[all.groups[1]]);
  assert.deepEqual(all.groups.filter(g=>g.payee==="Alder Market").map(g=>[g.direction,g.total_minor]),
    [["outflow","25000"],["inflow","-2000"]]);
  const home = payees("--scope","Household").groups.find(g=>g.payee==="Cedar Hardware");
  assert.equal(home.total_minor,"14000");
  const studio = run("review","2026-11","--scope","business").items;
  assert.deepEqual(studio.map(r=>r.amount_minor),["12000","4000"]);
  assert.ok(cedar.refs.includes(studio[1].ref) && !home.refs.includes(studio[1].ref));
  const amounts = run("review","--group-by","amount").groups;
  const forty = amounts.find(g=>g.amount_minor==="4000");
  assert.equal(forty.total_minor,"8000");
  assert.equal(forty.common_payees.length,2);
  assert.deepEqual(amounts.filter(g=>Math.abs(Number(g.amount_minor))===2000).map(g=>g.line_count),[1,1]);
  assert.notEqual(invoke("review","--group-by","other").status,0);
  assert.notEqual(invoke("review","--scope","missing").status,0);
  assert.equal(hash(path),before);
});

test("notes and flags follow the payment while categories, totals and journal revisions stay independent",t=>{
  const {path,run,apply,invoke,text} = setup(t);
  createFixture(path);
  legacyRules(path,1);
  const [payment] = run("transactions","--payee","Cedar").transactions;
  const [home,studio] = payment.lines;
  const input = {note:"Check receipt",needs_review:true};
  const preview = (ref,values)=>run("note",ref,"--input",JSON.stringify(values));
  const before = hash(path);
  const plan = preview(studio.ref,input);
  const stale = preview(home.ref,{needs_review:true});
  assert.deepEqual(plan.before,{note:null,needs_review:false});
  assert.deepEqual(plan.after,input);
  assert.equal(plan.transaction_id,payment.transaction_id);
  assert.equal(hash(path),before);
  const receipt = run("apply",plan.token);
  assert.equal(receipt.schema_upgrade,undefined);
  assert.deepEqual(run("apply",plan.token),receipt);
  assert.match(invoke("apply",stale.token).stderr,/stale_preview/);
  assert.equal(run("transactions","--status","review").page.total,10);
  assert.match(text("transactions","--needs-review"),/Needs review · Check receipt/);
  assert.equal(run("explain",home.ref).revisions.length,payment.version);
  apply("categorize",home.ref,"--input",JSON.stringify({new_category:{name:"Supplies",kind:"expense"}}));
  const pending = run("review","--scope","household","--needs-review").items;
  assert.deepEqual(pending.map(r=>[r.ref,r.note,r.reason]),[[home.ref,input.note,"needs_review"]]);
  const [group] = run("review","--needs-review","--group-by","payee").groups;
  assert.equal(group.transaction_count,1);
  assert.equal(group.total_minor,"12000");
  assert.equal(JSON.stringify(group).includes(input.note),false);
  const spending = ()=>run("spending","2026-11","--scope","all");
  const report = spending();
  assert.equal(JSON.stringify(report).includes(input.note),false);
  const clear = apply("note",payment.note_ref,"--input",'{"needs_review":false}');
  assert.equal(clear.after.note,input.note);
  assert.equal(run("review","--needs-review").items.length,0);
  assert.equal(run("review").items.some(r=>r.ref===home.ref),false);
  assert.equal(run("review").items.some(r=>r.ref===studio.ref),true);
  assert.deepEqual(spending().entries,report.entries);
  apply("note",home.ref,"--input",'{"note":null}');
  const history = run("explain",payment.note_ref);
  assert.equal(history.note,null);
  assert.deepEqual(history.note_history.map(n=>n.needs_review),[true,false,false]);
  assert.equal(history.note_history[0].note,input.note);
  assert.equal(run("verify").ok,true);
  for (const value of [{},{note:" "},{note:"x\ny"},{note:1},{note:null},{needs_review:"yes"},{other:1}])
    assert.notEqual(invoke("note",home.ref,"--input",JSON.stringify(value)).status,0);
  assert.notEqual(invoke("note","unknown","--input",JSON.stringify(input)).status,0);
});

test("flags stay with the original side of a matched transfer",t=>{
  const {path,run,apply} = setup(t);
  createFixture(path);
  const pair = run("transactions","--from","2026-11-27","--to","2026-11-27").transactions;
  const side = pair.find(r=>r.transaction_id!==r.note_ref);
  apply("note",side.note_ref,"--input",'{"note":"Verify date","needs_review":true}');
  assert.deepEqual(run("review","--needs-review").items.map(r=>r.ref),[side.note_ref]);
  assert.equal(run("transactions","--status","review").page.total,11);
  apply("unmatch",side.transaction_id);
  const [row] = run("transactions","--needs-review").transactions;
  assert.equal(row.transaction_id,side.note_ref);
  assert.equal(row.note,"Verify date");
  assert.equal(run("transactions","--status","review").page.total,12);
});

test("transfer matching survives resync and reopens the observed sides on a contradictory correction", (t) => {
  const { path, run, apply } = setup(t);
  createFixture(path);
  const pair = run("transactions","--from","2026-11-27","--to","2026-11-27").transactions;
  assert.equal(pair.length,2);
  assert.equal(pair[0].transaction_id,pair[1].transaction_id);
  apply("unmatch",pair[0].transaction_id);
  const items = run("review").items.filter((r) => r.effective_day === "2026-11-27");
  const [a, b] = items;
  assert.deepEqual(run("matches",a.ref).candidates.map(c=>c.ref),[b.ref]);
  const result = apply("transfer", a.ref, b.ref);
  const last = run("explain", result.transaction_id).revisions.at(-1);
  assert.equal(last.postings.length, 2);
  const sides = run("transactions","--from","2026-11-27","--to","2026-11-27").transactions;
  assert.deepEqual(sides.map(r => [r.account_id,r.amount_minor,r.counterpart.account_id]),[
    ["gold-card","28000","home-checking"],["home-checking","-28000","gold-card"],
  ]);
  assert.ok(sides.every(r => r.transaction_id === result.transaction_id && !r.lines.length));
  assert.equal(run("transactions","--status","review").page.total,10);
  assert.equal(run("verify").ok, true);
  const db = openLedger(path);
  try {
    const row = {
      date: "2026-11-27T12:00:00-08:00",
      type: "PAYMENT",
      status: "POSTED",
      amount: "-279.00",
      merchant: "Payment",
    };
    saveSnapshot(db, { start: "2026-11-27", end: "2026-11-27", revision: 1 }, [
      { id: "gold-card", name: "Card", rows: new Map([["nov-payment", row]]) },
    ]);
  } finally {
    db.close();
  }
  assert.equal(run("verify").ok, true);
  assert.equal(run("review").items.filter((r) => r.effective_day === "2026-11-27").length, 2);
  assert.equal(run("transactions","--status","review").page.total,12);
});

test("scoped rules, receipt splits, expected expenses, lender allocations and offline valuation use one book", (t) => {
  const { path, dir, run, apply } = setup(t);
  createFixture(path);
  const category = apply("category", "--input", JSON.stringify({ name: "Supplies" })).category_id;
  apply(
    "rule",
    "--input",
    JSON.stringify({ payee: "Example Store", category, scope: "business", from_day: "2020-01-01" }),
  );
  const file = join(dir, "card.csv");
  writeFileSync(file, "Date,Description,Amount\n2026-11-15,Example Store,54.00");
  run(
    "import",
    file,
    "--account",
    "Second card",
    "--kind",
    "credit_card",
    "--spending-sign",
    "positive",
    "--apply",
  );
  const purchase = run("spending", "2026-11").entries.find((r) => r.payee === "Example Store");
  assert.equal(purchase.label, "business");
  const reason = run("explain", purchase.ref).revisions.at(-1);
  assert.ok(reason.postings.some((p) => p.decisions.some((d) => d.origin === "rule")));
  const [classified] = run("transactions","--category",category).transactions;
  assert.equal(classified.payee,"Example Store");
  assert.equal(classified.lines[0].category,"Supplies");
  assert.equal(classified.lines[0].ref,purchase.ref);
  apply(
    "receipt",
    purchase.ref,
    "--input",
    JSON.stringify({
      lines: [
        { description: "Home", amount_minor: "3000", scope: "household" },
        { description: "Studio", amount_minor: "2400", scope: "business" },
      ],
    }),
  );
  assert.equal(run("spending", "2026-11").classified_minor, "27000");
  apply(
    "plan",
    "--input",
    JSON.stringify({ kind: "expected_expense", name: "Roof", target: "12000", saved: "4000", due: "2028" }),
  );
  const loan = apply(
    "plan",
    "--input",
    JSON.stringify({
      kind: "loan",
      name: "Car",
      balance: "1000",
      originalPrincipal: "1000",
      monthlyPrincipalAndInterest: "100",
      rate: "0",
    }),
  );
  const check = run("review").items.find((r) => r.payee === "Check awaiting classification");
  apply(
    "loan-payment",
    check.ref,
    "--input",
    JSON.stringify({ loan_id: loan.account_id, principal_minor: "700", interest_minor: "200" }),
  );
  assert.equal(run("loan", "estimate", loan.account_id, "--payments-made", "2").estimated_minor, "80000");
  const [allocation] = run("transactions","--payee","check awaiting").transactions;
  assert.equal(allocation.amount_minor,"-900");
  assert.equal(allocation.counterpart.kind,"loan");
  assert.equal(allocation.counterpart.amount_minor,"700");
  assert.equal(allocation.lines[0].amount_minor,"200");
  assert.equal(run("spending", "2026-11").classified_minor, "27200");
  assert.equal(run("verify").ok, true);
  apply(
    "holding",
    "--input",
    JSON.stringify({
      kind: "position",
      account: "IRA",
      accountType: "Roth IRA",
      symbol: "ABC",
      shares: "2",
      asOf: "2026-11-01",
    }),
  );
  const db = openLedger(path);
  try {
    for (const [day, price] of [
      ["2026-11-30", "10.25"],
      ["2026-12-01", "20.25"],
    ])
      recordPrice(db, change(db, "quote fixture"), "stock", "ABC", { as_of: day, price }, Date.parse(day));
  } finally {
    db.close();
  }
  assert.equal(run("value", "roth", "--as-of", "2026-11-30").cents, 2050);
  assert.equal(run("value", "roth", "--as-of", "2026-10-31").complete, false);
});

test("a backup preserves the book identity, revision and report evidence and refuses to overwrite",t=>{
  const {path,dir,run,invoke,env}=setup(t);
  createFixture(path);
  const backup=join(dir,"snapshot.sqlite");
  const source=run("compare","2026-10","2026-11");
  assert.equal(run("backup",backup).ok,true);
  const copy=spawnSync(process.execPath,[binary,"compare","2026-10","2026-11","--json"],
    {env:{...env,MONEYFILE_LEDGER_PATH:backup},encoding:"utf8"});
  assert.equal(copy.status,0,copy.stderr);
  assert.deepEqual(JSON.parse(copy.stdout),source);
  assert.equal(invoke("backup",backup).status,1);
});

test("an independent statement can expose wrong IDs or offsetting amounts while its closing balance ties", (t) => {
  const { path, run, apply, invoke } = setup(t);
  createFixture(path);
  const stmt = {
    reference: "Nov checking",
    start: "2026-11-01",
    end: "2026-11-30",
    opening_minor: "40000",
    closing_minor: "11100",
  };
  const check = (members) =>
    apply(
      "statement",
      "home-checking",
      "--input",
      JSON.stringify({ ...stmt, ...(members ? { members } : {}) }),
    ).reconciliation;
  assert.equal(check().status, "balance_agrees");
  const mismatch = check([
    { id: "nov-check", amount_minor: "-1000" },
    { id: "nov-pay", amount_minor: "-27900" },
  ]);
  assert.equal(mismatch.difference_minor, "0");
  assert.equal(mismatch.amount_mismatches.length, 2);
  assert.equal(invoke("verify").status, 1);
  const identities = check([{ id: "nov-pay" }, { id: "wrong-check" }]);
  assert.deepEqual(identities.missing, ["wrong-check"]);
  assert.deepEqual(identities.unexpected, ["nov-check"]);
  assert.equal(
    check([
      { id: "nov-check", amount_minor: "-900" },
      { id: "nov-pay", amount_minor: "-28000" },
    ]).status,
    "reconciled",
  );
  assert.equal(run("verify").ok, true);
});

test("an ambiguous file row can corroborate a purchase and returns to review if the bank corrects it", (t) => {
  const { path, dir, run, apply } = setup(t);
  createFixture(path);
  const file = join(dir, "export.csv");
  writeFileSync(file, "Date,Description,Amount\n2026-11-05,Alder Market,150.00\n");
  run("import", file, "--account", "gold-card", "--spending-sign", "positive", "--apply");
  const held = run("review").held[0];
  assert.equal(run("review","--group-by","amount","--scope","household").held[0].evidence_id,held.evidence_id);
  assert.equal(run("review","--scope","business").held.length,0);
  assert.equal(run("review","--needs-review").held.length,0);
  assert.equal(run("transactions","--account","gold-card").page.total,10);
  const [overlap] = run("transactions","--status","held").transactions;
  assert.equal(overlap.evidence_id,held.evidence_id);
  assert.equal(overlap.status,"held");
  assert.equal(overlap.transaction_id,null);
  assert.equal(run("transactions","--status","review").page.total,11);
  const purchase = run("spending", "2026-11").entries.find(
    (r) => r.payee === "Alder Market" && r.cents === 15000,
  );
  assert.equal(run("compare", "2026-10", "2026-11").change_minor, null);
  apply(
    "overlap",
    held.evidence_id,
    "--input",
    JSON.stringify({ decision: "duplicate", target: purchase.ref }),
  );
  assert.equal(run("compare", "2026-10", "2026-11").change_minor, "4000");
  assert.equal(run("transactions","--status","held").page.total,0);
  assert.equal(run("transactions","--account","gold-card").page.total,10);
  assert.equal(run("verify").ok, true);
  const db = openLedger(path);
  try {
    saveSnapshot(
      db,
      { start: "2026-11-05", end: "2026-11-05", revision: syncWindow(db, new Date()).revision },
      [
        {
          id: "gold-card",
          name: "Card",
          rows: new Map([
            [
              "nov-market",
              {
                date: "2026-11-05T12:00:00-08:00",
                type: "PURCHASE",
                status: "POSTED",
                amount: "160.00",
                merchant: "Alder Market",
              },
            ],
          ]),
        },
      ],
    );
  } finally {
    db.close();
  }
  assert.equal(run("review").held[0].evidence_id, held.evidence_id);
  assert.equal(run("transactions","--status","held").transactions[0].evidence_id,held.evidence_id);
  assert.equal(run("verify").ok, true);
  apply("overlap", held.evidence_id, "--input", JSON.stringify({ decision: "include" }));
  assert.equal(run("transactions","--account","gold-card").page.total,11);
  assert.equal(run("compare", "2026-10", "2026-11").change_minor, "20000");
  assert.equal(run("verify").ok, true);
});

test("summary reports retain totals, uncertainty and traceability without merchant or account details", t => {
  const { path, run } = setup(t);
  createFixture(path);
  const spending = run("spending", "2026-11", "--summary");
  assert.equal(spending.classified_minor, "24000");
  assert.equal(spending.unclassified_minor, "900");
  assert.equal(spending.unclassified_count, 1);
  const comparison = run("compare", "2026-10", "2026-11", "--summary");
  assert.equal(comparison.change_minor, "4000");
  assert.deepEqual(comparison.change_range_minor, ["4000", "4900"]);
  for (const report of [spending, comparison]) {
    assert.ok(!("coverage" in report));
    assert.doesNotMatch(JSON.stringify(report), /Alder Market|Gold Card|Cedar Hardware|Elm Cinema|Check awaiting|Robinhood/);
    assert.ok(run("explain", report.explain_ref).periods[0].entries.length);
  }
});

test("scope drives payees, text, paged details and net categories, including splits and refunds", t => {
  const { path, run, text, apply, invoke } = setup(t);
  createFixture(path);
  const business = ["spending","2026-11","--scope","business"];
  const report = run(...business, "--limit", "1");
  assert.equal(report.page.total,3); // two business lines and one unresolved check
  assert.equal(report.entries.length,1);
  assert.equal(report.classified_minor,"16000");
  assert.deepEqual(report.topPayees.map(r=>[r.name,r.cents]),[["Birch Software",12000],["Cedar Hardware",4000]]);
  assert.ok(run(...business).entries.every(r=>["business","review"].includes(r.label)));
  const output = text(...business);
  assert.match(output,/Posted business spending.*\$160\.00/);
  assert.match(output,/Birch Software  \$120\.00/);
  assert.doesNotMatch(output,/household|Alder Market|Elm Cinema/);
  const category = apply("category","--input",'{"name":"Groceries"}').category_id;
  apply("rule","--input", JSON.stringify({payee:"Alder Market",category,from_day:"2026-11-01",reapply:true}));
  const group = ["--group-by","category"];
  const home = run("spending","2026-11",...group,"--summary");
  assert.deepEqual(home.by_category,[
    {category_id:category,name:"Groceries",classified_minor:"13000",transaction_count:2},
    {category_id:"expense",name:"Uncategorized expense",classified_minor:"11000",transaction_count:2},
  ]);
  assert.equal(home.unclassified_minor,"900");
  assert.doesNotMatch(JSON.stringify(home),/Alder Market|Gold Card|Cedar Hardware|Elm Cinema/);
  const lines = run("explain",home.explain_ref).periods[0].entries;
  assert.deepEqual(lines.filter(r=>r.category_id===category).map(r=>r.cents),[-2000,15000]);
  assert.equal(run(...business,...group,"--limit","1").by_category[0].classified_minor,"16000");
  assert.match(text("spending","2026-11",...group),/Groceries  \$130\.00/);
  assert.equal(invoke("spending","--group-by","unsupported").status,1);
});

test("spending only flags held rows and accounts still flag missing balances", t => {
  const { dir, path, run, text, apply } = setup(t);
  createFixture(path);
  assert.match(text("accounts"),/^Net worth unavailable/);
  assert.doesNotMatch(text("accounts","--details"),/Net worth +\$0\.00/);
  apply("asset","--input",'{"name":"Car","type":"vehicle","fairMarketValue":"1234","asOf":"2026-10-01"}');
  assert.match(text("accounts"),/^Known subtotal +\$1,234\.00.*3 accounts incomplete.*1 older value/);
  const csv = join(dir,"held.csv");
  writeFileSync(csv,"Date,Description,Amount\n2026-11-05,Alder Market,150.00\n");
  run("import",csv,"--account","gold-card","--spending-sign","positive","--apply");
  const rolling = text("spending");
  assert.doesNotMatch(rolling,/Partial coverage|unconfirmed account/);
  assert.match(rolling,/1 overlapping file row held for review/);
  assert.match(rolling,/5 uncategorized transactions/);
  const month = text("spending","2026-11");
  assert.doesNotMatch(month,/Partial coverage/);
  assert.match(month,/Posted household spending.*\$249\.00/);
});

test("a blocked automatic backup leaves a retrospective rule unapplied and safe to retry", t => {
  const { dir, path, run, invoke } = setup(t);
  createFixture(path);
  const folder = join(dir, "Backups");
  writeFileSync(folder, "This regular file is in the way.");
  const before = hash(path);
  const proposal = run("rule", "--input", JSON.stringify({
    payee: "Elm Cinema", scope: "business", from_day: "2026-11-01", reapply: true,
  }));
  assert.equal(proposal.backup_on_apply, true);
  assert.equal(proposal.matching_existing, 1);
  assert.equal(invoke("apply", proposal.token).status, 1);
  assert.equal(hash(path), before);
  rmSync(folder);
  const receipt = run("apply", proposal.token);
  assert.equal(receipt.changed.length, 1);
  assert.equal(run("spending", "2026-11").classified_minor, "21000");
  assert.deepEqual(receipt, run("apply", proposal.token));
  const copy = openLedger(receipt.backup);
  try { assert.equal(copy.prepare("SELECT count(*) AS n FROM rule_versions").get().n, 0); }
  finally { copy.close(); }
});

test("a category reapply leaves a prospective scope rule prospective, including after a later rebuild", t => {
  const { dir, run, apply, path, invoke } = setup(t);
  const file = join(dir, "card.csv");
  const add = rows => {
    writeFileSync(file, "Date,Description,Amount\n" + rows);
    run("import", file, "--account", "Card", "--kind", "credit_card", "--spending-sign", "negative", "--apply");
  };
  run("init", "--plain");
  add("2026-11-02,Alder Market,-60\n2026-11-14,Elm Cinema,-23\n2026-11-15,Alder Market,-40");
  const match = {payee:"Alder Market",from_day:"2026-11-01"};
  const business = apply("rule", "--input", JSON.stringify({...match,scope:"business"}));
  assert.equal(business.changed.length, 0);
  add("2026-11-18,ALDER MARKET,-10");
  const market = run("review","--group-by","payee").groups.find(g=>g.transaction_count===3);
  assert.equal(market.total_minor,"11000");
  const category = apply("category","--input",'{"name":"Supplies"}').category_id;
  const proposal = run("rule","--input",JSON.stringify({...match,category,reapply:true}));
  assert.equal(proposal.matching_existing,3);
  assert.equal(proposal.impact.changed_transactions,3);
  assert.deepEqual(proposal.impact.deltas.filter(d=>d.category_id===category)
    .map(d=>[d.scope_id,d.change_minor]).sort(),[["business","1000"],["household","10000"]]);
  assert.ok(proposal.changed.every(c=>c.before[1].scope_id===c.after[1].scope_id));
  const result = run("apply",proposal.token);
  assert.deepEqual(result.impact,proposal.impact);
  assert.equal(run("spending","2026-11").classified_minor,"12300");
  const old = run("review","2026-11").items[0];
  apply("note",old.ref,"--input",'{"note":"Verify amount","needs_review":true}');
  const db = openLedger(path);
  try {
    const activity = db.prepare("SELECT * FROM current_activity WHERE posted_day='2026-11-02'").get();
    const record = db.prepare("SELECT payload FROM evidence WHERE id=?").get(activity.evidence_id);
    const updated = {...JSON.parse(record.payload),merchant:"Alder Market",amount_cents:6100};
    db.exec("BEGIN IMMEDIATE");
    recordActivity(db,change(db,"sync"),activity.source_id,activity.account_id,activity.record_key,updated);
    db.exec("COMMIT");
  } finally {db.close();}
  const revised = run("review","2026-11").items[0];
  assert.equal(revised.ref,old.ref);
  assert.equal(revised.note,"Verify amount");
  assert.equal(revised.needs_review,true);
  assert.equal(revised.scope_id,"household");
  assert.equal(revised.category_id,category);
  assert.equal(revised.amount_minor,"6100");
  const disabled = apply("rule","--input",JSON.stringify({id:business.rule_id,enabled:false}));
  assert.equal(disabled.enabled,false);
  assert.equal(disabled.version,2);
  assert.match(invoke("rule","--input",'{"id":"missing","enabled":false}').stderr,/rule_id/);
  add("2026-11-20,Alder Market,-20");
  assert.equal(run("spending","2026-11").classified_minor,"14400");
  assert.equal(run("spending","2026-11","--scope","business").classified_minor,"1000");
  assert.equal(run("verify").ok,true);
});

test("agents can discover, preview, apply and clear a nickname across a sync and backup", t => {
  const {path,dir,run,invoke,apply} = setup(t);
  createFixture(path);
  const before = hash(path);
  assert.ok(run("describe").commands.includes("rename"));
  const help = run("describe","rename");
  assert.equal(help.effect,"preview then apply");
  assert.deepEqual(help.fields,["nickname"]);
  assert.match(help.input,/account_id.*null/);
  const card = data => data.netWorth.accounts.find(a=>a.account_id==="gold-card");
  const {account_id:id,name} = card(run("accounts"));
  const args = nickname => ["rename",id,"--input",JSON.stringify({nickname})];
  assert.match(invoke(...args("mercury studio checking")).stderr,/already in use/);
  assert.match(invoke(...args("bad\nname")).stderr,/single line/);
  assert.match(invoke("rename","missing","--input",'{"nickname":"New"}').stderr,/account or plan ID/);
  const preview = run(...args("Everyday card"));
  assert.equal(preview.previous_name,name);
  assert.equal(preview.name,"Everyday card");
  assert.equal(hash(path),before);
  run("apply",preview.token);
  const transactions = key => run("transactions","--account",key).transactions.map(t=>t.transaction_id);
  const ids = transactions(id);
  assert.equal(ids.length,10);
  assert.deepEqual(transactions(name),ids);

  const db = openLedger(path);
  try {
    const [report] = saveSnapshot(db,{revision:1,start:"2026-12-02",end:"2026-12-02",fetchedAt:"2026-12-02T20:00:00Z"},
      [{id,name:"Updated card name",kind:"credit_card",rows:new Map()}]);
    assert.equal(report.name,"Everyday card");
  } finally { db.close(); }
  const updated = card(run("accounts"));
  assert.equal(updated.name,"Everyday card");
  assert.equal(updated.original_name,"Updated card name");
  assert.deepEqual(transactions("Everyday card"),ids);
  const backup = join(dir,"copy.moneyfile");
  run("backup",backup);
  apply(...args(null));
  assert.equal(card(run("accounts")).name,"Updated card name");
  assert.deepEqual(card(accountInventory(backup)),updated);
  assert.equal(run("verify").ok,true);
});

test("later observations under either name keep manual accounts, loans and goals together", t => {
  const {path,run,apply} = setup(t);
  run("init","--plain");
  const record = (command,input) => apply(command,"--input",JSON.stringify(input));
  const holding = {kind:"position",accountType:"IRA",symbol:"ABC",navPerShare:"2"};
  const asOf = "2025-01-01";
  record("holding",{...holding,account:"Retirement",shares:"3",asOf});
  record("plan",{kind:"loan",name:"Loan",balance:"150",asOf});
  record("plan",{kind:"goal",name:"Trip",target:"250",asOf});
  const {netWorth,plans} = run("accounts");
  const goal = plans.find(p=>p.kind==="goal");
  assert.ok(goal.planId);
  for (const {account_id,planId,name} of [...netWorth.accounts,goal])
    apply("rename",account_id ?? planId,"--input",JSON.stringify({nickname:"My "+name}));
  for (const [prefix,shares,asOf] of [["My ","4","2025-01-02"],["","5","2025-01-03"]]) {
    record("holding",{...holding,account:prefix+"Retirement",shares,asOf});
    record("plan",{kind:"loan",name:prefix+"Loan",balance:shares,asOf});
    record("plan",{kind:"goal",name:prefix+"Trip",saved:shares,asOf});
    const next = run("accounts");
    assert.deepEqual(next.netWorth.accounts.map(a=>a.account_id),netWorth.accounts.map(a=>a.account_id));
    assert.equal(next.manual.length,1);
    assert.equal(next.manual[0].account,"My Retirement");
    assert.equal(next.manual[0].quantity,shares);
    assert.equal(next.plans.length,2);
    assert.equal(next.plans.find(p=>p.name==="My Loan").fields.balance,Number(shares)*100);
    const trip = next.plans.find(p=>p.planId===goal.planId);
    assert.equal(trip.name,"My Trip");
    assert.equal(trip.fields.target,25000);
    assert.equal(trip.fields.saved,Number(shares)*100);
  }
});

test("categorize can create and assign a category in one reversible preview", t => {
  const {path,run,invoke} = setup(t);
  createFixture(path);
  const ref = run("transactions","--payee","Alder").transactions[0].lines[0].ref;
  const input = JSON.stringify({new_category:{name:"Groceries",kind:"expense"}});
  const before = hash(path);
  assert.match(invoke("categorize",ref,"--category","expense","--input",input).stderr,/existing category/);
  assert.match(invoke("categorize",ref,"--scope","review","--input",input).stderr,/household or business/);
  const preview = run("categorize",ref,"--input",input);
  assert.equal(hash(path),before);
  assert.equal(preview.before[0].category,"expense");
  assert.equal(preview.after[0].scope,"household");
  const receipt = run("apply",preview.token);
  assert.deepEqual(run("apply",preview.token),receipt);
  const created = run("categories").categories.filter(c=>c.name==="Groceries");
  assert.equal(created.length,1);
  assert.equal(created[0].id,receipt.after[0].category);
  assert.equal(run("transactions","--category",created[0].id).page.total,1);
});

test("remember previews a reversible rule revision, rejects stale applies and leaves splits alone", t => {
  const {path,run,invoke,apply} = setup(t);
  createFixture(path);
  const transactions = payee => run("transactions","--payee",payee,"--status","posted").transactions;
  const [first] = transactions("Elm");
  const remember = (name,ref=first.lines[0].ref) => ["categorize",ref,"--input",JSON.stringify({
    remember:true,new_category:{name},scope:"household",
  })];
  assert.match(run("describe","categorize").input,/remember/);
  assert.match(invoke(...remember("Tools",transactions("Cedar")[0].lines[0].ref)).stderr,/unsplit/);
  const before = hash(path);
  const proposal = run(...remember("Movies"));
  assert.equal(hash(path),before);
  assert.equal(proposal.backup_on_apply,true);
  assert.equal(proposal.rule.changed.length,2);
  apply("category","--input",'{"name":"Other"}');
  assert.match(invoke("apply",proposal.token).stderr,/stale_preview/);
  assert.equal(run("rules").rules.length,0);
  assert.ok(!run("categories").categories.some(c=>c.name==="Movies"));
  const saved = apply(...remember("Movies"));
  assert.ok(saved.backup);
  assert.ok(transactions("Elm").every(t=>t.lines[0].category==="Movies"));
  const updated = apply(...remember("Entertainment"));
  assert.equal(updated.rule.rule_id,saved.rule.rule_id);
  assert.equal(updated.rule.version,2);
  assert.equal(updated.rule.impact.changed_transactions,2);
  assert.equal(run("rules").rules.length,1);
  assert.ok(transactions("Elm").every(t=>t.lines[0].category==="Entertainment"));
  const history = run("explain",first.transaction_id);
  assert.deepEqual(history.revisions.map(r=>r.postings[1].category_name),["Uncategorized expense","Movies","Entertainment"]);
  assert.equal(run("verify").ok,true);
});

test("remembering a Stripe deposit leaves fees for review and learns the two directions independently", t => {
  const {dir,run,apply,invoke} = setup(t);
  const csv = join(dir,"checking.csv");
  const add = rows => {
    writeFileSync(csv,"Date,Description,Amount\n"+rows.join("\n"));
    run("import",csv,"--account","Checking","--kind","checking","--spending-sign","negative","--apply");
  };
  run("init","--plain");
  add(["2026-11-02,Stripe,500","2026-11-03,STRIPE,-25"]);
  const transactions = () => run("transactions","--payee","Stripe").transactions;
  const [fee,deposit] = transactions();
  const remember = (row,name,kind) => ["categorize",row.transaction_id,"--input",
    JSON.stringify({remember:true,scope:"household",new_category:{name,kind}})];
  const sales = remember(deposit,"Ticket sales","income");
  assert.match(invoke(...sales,"--direction","outflow").stderr,/selected payment/);
  assert.match(invoke("categorize",fee.transaction_id,"--category","expense","--direction","both").stderr,/remember/);
  const preview = run(...sales);
  assert.equal(preview.input.direction,"inflow");
  assert.equal(preview.rule.direction,"inflow");
  assert.equal(preview.rule.matching_existing,1);
  assert.deepEqual(preview.rule.examples,[deposit.transaction_id]);
  assert.deepEqual(preview.rule.changed.map(r=>r.transaction_id),[deposit.transaction_id]);
  const saved = run("apply",preview.token);
  assert.deepEqual(saved.rule,preview.rule);
  assert.deepEqual(transactions()[0],fee);
  assert.deepEqual(run("review").items.map(r=>r.ref),[fee.transaction_id]);
  const totals = () => {
    const flow = run("spending","2026-11","--summary").cashflow;
    return [flow.income_minor,flow.spending_minor,flow.net_minor];
  };
  assert.deepEqual(totals(),["50000","2500","47500"]);
  const fees = apply(...remember(fee,"Fees","expense")).rule;
  assert.equal(fees.direction,"outflow");
  assert.notEqual(fees.rule_id,saved.rule.rule_id);
  add(["2026-11-04,Stripe,40","2026-11-05,Stripe,-10"]);
  assert.deepEqual(transactions().map(t=>t.lines[0].category),["Fees","Ticket sales","Fees","Ticket sales"]);
  assert.deepEqual(totals(),["54000","3500","50500"]);
  const revised = apply(...remember(fee,"Service fees","expense")).rule;
  assert.equal(revised.rule_id,fees.rule_id);
  assert.equal(revised.version,2);
  assert.equal(revised.changed.length,2);
  const disabled = apply("rule","--input",JSON.stringify({id:fees.rule_id,enabled:false}));
  assert.equal(disabled.direction,"outflow");
  const [out] = run("rules").rules.filter(r=>r.match_direction==="outflow");
  assert.equal(out.enabled,0);
  assert.equal(out.rule_id,fees.rule_id);
  add(["2026-11-06,Stripe,60","2026-11-07,Stripe,-5"]);
  assert.deepEqual(transactions().map(t=>t.lines[0].category),
    [null,"Ticket sales","Service fees","Ticket sales","Service fees","Ticket sales"]);
  assert.equal(run("verify").ok,true);
});

test("invalid conditions cannot silently broaden a rule", t => {
  const {path,run,invoke} = setup(t);
  createFixture(path);
  const before = hash(path);
  for (const extra of [
    {amount_minor:"-70"}, {amount_minor:0}, {amount_minor:1.2}, {amount_minor:"9007199254740992"},
    {min_amount_minor:null}, {amount_minor:70,max_amount_minor:70}, {min_amount_minor:20,max_amount_minor:10},
    {description:"  "}, {description_mode:"contains"}, {description:"market",description_mode:"regex"},
  ]) {
    const result = invoke("rule","--input",JSON.stringify({account:"gold-card",category:"expense",...extra}));
    assert.equal(JSON.parse(result.stderr).code,"command_error");
  }
  for (const cmd of ["rule","categorize"]) {
    const info = run("describe",cmd);
    assert.ok(info.fields.includes("amount_minor") && info.fields.includes("description_mode"));
    assert.match(info.conditions.amount,/inclusive/);
  }
  assert.equal(hash(path),before);
});

test("remembered amount conditions refine a payee rule without changing its other payments", t => {
  const {dir,path,run,apply,invoke} = setup(t);
  run("init","--plain");
  const csv = join(dir,"lessons.csv");
  const add = rows => {
    writeFileSync(csv,"Date,Description,Amount\n"+rows.map(([day,amount])=>`2026-11-${day},Venmo,${amount}`).join("\n"));
    run("import",csv,"--account","Checking","--kind","checking","--spending-sign","negative","--apply");
  };
  add([[10,"-70"],[11,"-70.01"],[12,"70"]]);
  const rows = () => run("transactions").transactions;
  const ref = rows().at(-1).transaction_id;
  const remember = (name,extra) => ["categorize",ref,"--input",JSON.stringify({
    scope:"household",remember:true,new_category:{name},...extra,
  })];
  const broad = apply(...remember("Other")).rule;
  legacyRules(path,2);
  const before = hash(path);
  assert.match(invoke(...remember("Lessons",{amount_minor:"6999"})).stderr,/selected payment/);
  const preview = run(...remember("Lessons",{amount_minor:"7000"}));
  assert.deepEqual(preview.schema_upgrade,{from:2,to:3});
  assert.equal(hash(path),before);
  assert.equal(preview.rule.matching_existing,1);
  assert.deepEqual(preview.rule.changed.map(t=>t.transaction_id),[ref]);
  assert.notEqual(preview.rule.rule_id,broad.rule_id);
  const {rule} = run("apply",preview.token);
  assert.deepEqual(rule,preview.rule);
  add([[13,"-70"],[14,"-69.99"]]);
  assert.deepEqual(rows().map(r=>r.lines[0].category),["Other","Lessons",null,"Other","Lessons"]);
  const updated = apply(...remember("Sports",{min_amount_minor:7000,max_amount_minor:7000})).rule;
  assert.equal(updated.rule_id,rule.rule_id);
  assert.equal(updated.version,2);
  assert.equal(updated.changed.length,2);
  assert.equal(run("verify").ok,true);
});

test("description and amount filters agree across previews, source corrections and rule toggles", t => {
  const {path,run,apply} = setup(t);
  createFixture(path);
  const feed = (revision,rows) => {
    const db = openLedger(path);
    try {
      saveSnapshot(db,{start:"2026-11-21",end:"2026-11-21",revision},[{
        id:"home-checking",externalId:"fixture-rh-1",name:"Checking",kind:"checking",
        rows:new Map(rows.map(([id,amount,description])=>[id,{date:"2026-11-21T14:00:00Z",
          merchant:"Stripe",description,type:"ACH",status:"POSTED",amount}])),
      }]);
    } finally { db.close(); }
  };
  const rows = [["a","-10","  Reg Agent STRIPE Atlas "],["b","-20","reg agent stripe atlas #1"],
    ["c","-15","Fee REG AGENT STRIPE ATLAS"],["d","-9.99","Reg Agent Stripe Atlas"],
    ["e","-20.01","Reg Agent Stripe Atlas"],["f","-15",null],["g","15","Reg Agent Stripe Atlas"]];
  feed(1,rows);
  const rule = {payee:"stripe",direction:"outflow",description:"REG AGENT STRIPE ATLAS",
    min_amount_minor:"1000",max_amount_minor:"2000",from_day:"2026-11-01",reapply:true,scope:"business"};
  const preview = extra => run("rule","--input",JSON.stringify({...rule,...extra}));
  assert.equal(preview({}).matching_existing,1);
  assert.equal(preview({description_mode:"starts_with"}).matching_existing,2);
  assert.equal(preview({description:"%",description_mode:"contains"}).matching_existing,0);
  assert.equal(preview({description:"stripe",description_mode:"contains"}).matching_existing,3);
  assert.equal(preview({min_amount_minor:undefined}).matching_existing,2);
  assert.equal(preview({max_amount_minor:undefined}).matching_existing,2);
  const proposal = preview({description_mode:"contains"});
  assert.equal(proposal.changed.length,3);
  const saved = run("apply",proposal.token);
  assert.deepEqual(saved.changed,proposal.changed);
  const toggle = enabled => apply("rule","--input",JSON.stringify({id:saved.rule_id,enabled,from_day:rule.from_day}));
  toggle(false);
  toggle(true);
  const [stored] = run("rules").rules;
  assert.equal(stored.match_description,"reg agent stripe atlas");
  assert.equal(stored.match_description_mode,"contains");
  assert.equal(stored.match_min_amount_minor,"1000");
  assert.equal(stored.match_max_amount_minor,"2000");
  feed(2,[["a","-10","Different fee"],["b","-25",rows[1][2]],...rows.slice(2),
    ["h","-19","New REG AGENT STRIPE ATLAS"],["i","-19","Other"]]);
  const matched = run("transactions","--payee","Stripe").transactions.filter(t=>t.lines[0].scope_id==="business");
  assert.deepEqual(matched.map(t=>t.amount_minor).sort(),["-1500","-1900"]);
  assert.equal(run("verify").ok,true);
});

test("card rules follow the account change, including an expense refund and an explicit two-way choice", t => {
  const {path,run,apply,invoke} = setup(t);
  createFixture(path);
  const [refund,purchase] = run("transactions","--payee","Alder").transactions;
  const input = JSON.stringify({remember:true,scope:"household",new_category:{name:"Groceries"}});
  const preview = ref => run("categorize",ref,"--input",input).rule;
  assert.equal(preview(refund.transaction_id).direction,"inflow");
  const charges = preview(purchase.transaction_id);
  assert.equal(charges.direction,"outflow");
  assert.equal(charges.changed.length,2);
  const both = apply("categorize",purchase.transaction_id,"--input",input,"--direction","both").rule;
  assert.equal(both.direction,"both");
  assert.equal(both.changed.length,3);
  assert.equal(run("spending","2026-11","--group-by","category").cashflow.categories
    .find(c=>c.name==="Groceries").amount_minor,"13000");
  const rule = ["rule","--input",JSON.stringify({payee:"Alder Market",scope:"business",priority:3,
    account:"gold-card",from_day:"2026-11-01",reapply:true})];
  assert.match(invoke(...rule,"--direction","income").stderr,/inflow, outflow or both/);
  assert.match(invoke("rule","--input",'{"payee":"Alder Market","scope":"business","direction":null}').stderr,/direction/);
  const credit = apply(...rule,"--direction","inflow");
  assert.equal(credit.matching_existing,1);
  assert.deepEqual(credit.changed.map(r=>r.transaction_id),[refund.transaction_id]);
  assert.deepEqual(run("transactions","--payee","Alder").transactions.map(t=>t.lines[0].scope_id),
    ["business","household","household"]);
  assert.ok(run("describe","rule").fields.includes("direction"));
  assert.match(run("describe","categorize").input,/direction/);
});

test("a source correction that reverses direction rechecks the original rules and keeps a manual category", t => {
  const {path,run,apply} = setup(t);
  createFixture(path);
  for (const [direction,kind,name] of [["inflow","income","Sales"],["outflow","expense","Fees"]]) {
    const category = apply("category","--input",JSON.stringify({name,kind})).category_id;
    apply("rule","--input",JSON.stringify({payee:"Stripe",account:"home-checking",direction,category,from_day:"2026-11-01"}));
  }
  const feed = (revision,amount) => {
    const db = openLedger(path);
    try {
      saveSnapshot(db,{start:"2026-11-21",end:"2026-11-21",revision},[{
        id:"home-checking",externalId:"fixture-rh-1",name:"Checking",kind:"checking",
        rows:new Map(["first","second"].map(id=>[id,{date:"2026-11-21T14:00:00Z",
          type:"ACH",status:"POSTED",amount,merchant:"Stripe"}])),
      }]);
    } finally { db.close(); }
  };
  const rows = () => run("transactions","--payee","Stripe").transactions;
  feed(1,"25");
  assert.deepEqual(rows().map(t=>t.lines[0].category),["Sales","Sales"]);
  const [manual,automatic] = rows();
  apply("categorize",manual.transaction_id,"--input",'{"new_category":{"name":"Exception"}}');
  feed(2,"-25");
  assert.deepEqual(rows().map(t=>t.lines[0].category),["Exception","Fees"]);
  assert.deepEqual(run("explain",automatic.transaction_id).revisions.map(r=>r.postings[1].category_name),["Sales","Fees"]);
  assert.equal(run("verify").ok,true);
});

test("V1 rules still match both directions and upgrade with a verified copy only on apply", t => {
  const {path,run,apply,invoke} = setup(t);
  createFixture(path);
  const [refund,purchase] = run("transactions","--payee","Alder").transactions;
  const remember = ["categorize",purchase.transaction_id,"--scope","household","--input",
    '{"remember":true,"new_category":{"name":"Groceries"}}'];
  const legacy = apply(...remember,"--direction","both").rule;
  legacyRules(path,1);
  const version = file => {
    const db = openLedger(file);
    try { return db.prepare("PRAGMA user_version").get().user_version; }
    finally { db.close(); }
  };
  const [prior] = run("rules").rules;
  assert.equal(prior.match_direction,"both");
  assert.equal(prior.rule_id,legacy.rule_id);
  apply("categorize",refund.transaction_id,"--scope","business");
  assert.equal(version(path),1);
  const before = hash(path);
  const history = run("explain",refund.transaction_id).revisions;
  const proposal = run("rule","--input",'{"payee":"Future","direction":"inflow","scope":"household"}');
  assert.deepEqual(proposal.schema_upgrade,{from:1,to:3});
  assert.equal(proposal.backup_on_apply,true);
  const obsolete = JSON.parse(Buffer.from(proposal.token,"base64url"));
  delete obsolete.rule_schema;
  assert.match(invoke("apply",Buffer.from(JSON.stringify(obsolete)).toString("base64url")).stderr,/stale_preview/);
  assert.equal(hash(path),before);
  const receipt = run("apply",proposal.token);
  assert.deepEqual(run("apply",proposal.token),receipt);
  assert.equal(version(receipt.backup),1);
  assert.equal(version(path),3);
  assert.deepEqual(run("rules").rules.find(r=>r.rule_id===legacy.rule_id),prior);
  const specific = apply("categorize",purchase.transaction_id,"--scope","household","--input",
    '{"remember":true,"new_category":{"name":"Food"}}');
  assert.equal(specific.schema_upgrade,undefined);
  assert.equal(specific.rule.both_directions_rule_id,legacy.rule_id);
  assert.deepEqual(run("transactions","--payee","Alder").transactions.map(t=>t.lines[0].category),
    ["Groceries","Food","Food"]);
  assert.deepEqual(run("explain",refund.transaction_id).revisions,history);
  assert.equal(run("verify").ok,true);
});

test("monthly cash flow follows posted directions, refunds, category changes and household splits", t => {
  const {path,run,apply,invoke} = setup(t);
  createFixture(path);
  const db = openLedger(path);
  try {
    const rows = new Map([["salary","500","Payroll"],["return","5","Shop refund"],["fee","-12","Service"]]
      .map(([id,amount,merchant])=>[id,{date:"2026-11-21T18:00:00Z",type:"ACH",status:"POSTED",amount,merchant}]));
    saveSnapshot(db,{start:"2026-11-21",end:"2026-11-21",revision:1},[
      {id:"home-checking",externalId:"fixture-rh-1",name:"Robinhood Joint Checking",kind:"checking",rows},
    ]);
  } finally { db.close(); }
  const month = () => run("spending","2026-11","--group-by","category","--summary").cashflow;
  const flow = month();
  assert.equal(flow.income_minor,"50000");
  assert.equal(flow.spending_minor,"25600");
  assert.equal(flow.net_minor,"24400");
  assert.equal(flow.uncategorized_count,8);
  assert.deepEqual(flow.categories.map(g=>[g.type,g.amount_minor]),[["expense","25600"],["income","50000"]]);
  const entries = run("explain",flow.explain_ref).periods[0].entries;
  assert.equal(entries.find(r=>r.payee==="Shop refund").amount_minor,"-500");
  assert.equal(entries.find(r=>r.payee==="Cedar Hardware").amount_minor,"8000");
  assert.ok(!entries.some(r=>r.payee.includes("Payment")));
  const review = () => run("review").items;
  const salary = review().find(r=>r.payee==="Payroll");
  assert.equal(salary.flow,"income");
  assert.equal(salary.scope,"household");
  apply("categorize",salary.ref,"--type","expense");
  assert.equal(month().income_minor,"0");
  assert.equal(month().spending_minor,"-24400");
  apply("categorize",salary.ref,"--type","transfer");
  assert.equal(month().spending_minor,"25600");
  assert.ok(!review().some(r=>r.ref===salary.ref));
  assert.equal(run("transactions","--status","unmatched").page.total,0);
  assert.match(invoke("explain",flow.explain_ref).stderr,/revision_unavailable/);
  apply("categorize",salary.ref,"--type","income");
  assert.equal(month().net_minor,"24400");
  const cinema = review().filter(r=>r.payee==="Elm Cinema");
  assert.equal(cinema.length,2);
  const edit = apply("categorize",cinema[1].ref,"--input",'{"new_category":{"name":"Movies"}}');
  assert.deepEqual(review().find(r=>r.ref===cinema[0].ref).suggestion,
    {category:edit.after[0].category,scope:"household",example_ref:cinema[1].ref});
  assert.equal(run("verify").ok,true);
});

test("trends reproduces monthly cash flow and exposes the contributing lines in every scope",t=>{
  const {path,run,text,invoke,apply}=setup(t);
  createFixture(path);
  assert.ok(run("describe").commands.includes("trends"));
  assert.match(run("describe","trends").output.months,/explain_ref/);
  assert.match(text("trends"),/Month +Income +Spending +Net\s+Nov 2026 +\$0.00 +\$249.00 +-\$249.00/);
  assert.match(invoke("trends","--scope","unknown").stderr,/Unknown spending scope/);
  assert.notEqual(invoke("trends","2026-11").status,0);
  const studio=apply("scope","business","--input",'{"name":"My Studio"}').scope_id;
  for (const scope of ["household","My Studio","all"]) {
    const report=run("trends","--scope",scope);
    assert.equal(report.scope,scope==="My Studio" ? studio : scope);
    assert.deepEqual(report.months.map(r=>r.month),["2026-11","2026-10"]);
    for (const row of report.months) {
      const monthly=run("spending",row.month,"--scope",scope,"--summary");
      assert.equal(report.book_revision,monthly.book_revision);
      for (const key of ["income_minor","spending_minor","net_minor","uncategorized_count"])
        assert.equal(row[key],monthly.cashflow[key]);
      assert.equal(row.held_count,0);
    }
    const [period]=run("explain",report.months[0].explain_ref).periods;
    assert.equal(period.start,"2026-11-01");
    assert.equal(period.end,"2026-11-30");
    assert.equal(period.entries.filter(e=>e.payee==="Cedar Hardware").length,scope==="all" ? 2 : 1);
  }
});

test("named scopes share categories, keep IDs through renames and combine without counting transfers or splits twice",t=>{
  const {path,run,apply,invoke,text}=setup(t);
  createFixture(path);
  const add=name=>apply("scope","--input",JSON.stringify({name})).scope_id;
  const studio=add("Studio"), shows=add("Ticketing");
  assert.equal(run("describe","scope").effect,"preview then apply");
  assert.ok(run("describe").commands.includes("account-scope"));
  assert.match(invoke("scope","--input",'{"name":" studio "}').stderr,/unique/);
  assert.match(invoke("scope","--input",'{"name":"All"}').stderr,/reserved/);
  const month=scope=>run("spending","2026-11","--scope",scope,"--group-by","category","--summary");
  assert.equal(month("Studio").classified_minor,"0");
  const [receipt]=run("transactions","--payee","Cedar").transactions;
  const [film]=run("transactions","--payee","Elm","--status","posted").transactions;
  const supplies=apply("category","--input",'{"name":"Supplies"}').category_id;
  apply("categorize",receipt.lines[0].ref,"--category",supplies,"--scope","Studio");
  apply("categorize",receipt.lines[1].ref,"--category",supplies,"--scope",shows);
  apply("categorize",film.transaction_id,"--category",supplies,"--scope","Household");
  const combined=month("All");
  assert.equal(combined.classified_minor,"40000");
  assert.equal(combined.cashflow.spending_minor,"40900");
  assert.equal(combined.cashflow.categories.find(g=>g.category_id===supplies).amount_minor,"15000");
  assert.equal(combined.cashflow.categories.find(g=>g.category_id===supplies).transaction_count,2);
  assert.equal(run("explain",combined.cashflow.explain_ref).periods[0].entries.filter(e=>e.transaction_id===receipt.transaction_id).length,2);
  assert.equal(run("compare","2026-10","2026-11","--scope","all").change_minor,"9000");
  assert.equal(month("studio").cashflow.spending_minor,"8000");
  assert.equal(month("Ticketing").cashflow.spending_minor,"4000");
  assert.match(invoke("categorize",film.transaction_id,"--scope","all").stderr,/only available in reports/);
  assert.match(invoke("account-scope","gold-card","--scope","all").stderr,/only available in reports/);
  assert.match(invoke("spending","--scope","unknown").stderr,/Unknown spending scope/);
  assert.match(invoke("rule","--input",'{"scope":"all","payee":"Acme"}').stderr,/only available in reports/);
  const rename=run("scope",studio,"--input",'{"name":"Studio A"}');
  assert.equal(rename.previous_name,"Studio");
  assert.equal(run("scopes").scopes.find(s=>s.id===studio).name,"Studio");
  run("apply",rename.token);
  assert.equal(month("Studio A").scope,studio);
  assert.equal(month(studio).cashflow.spending_minor,"8000");
  assert.match(text("spending","2026-11","--scope",studio),/Studio A/);
  assert.equal(run("transactions","--payee","Cedar").transactions[0].lines[0].scope_name,"Studio A");
  assert.equal(run("verify").ok,true);
});

test("account defaults move only inherited payments and survive sync, backup, rules and overrides",t=>{
  const {path,run,apply,invoke,dir}=setup(t);
  createFixture(path);
  const tx=()=>run("transactions","--account","gold-card","--status","posted").transactions;
  const ref=tx().find(r=>r.payee==="Elm Cinema").transaction_id;
  const rule=apply("rule","--input",'{"payee":"Alder Market","scope":"household","from_day":"2026-10-01","reapply":true}');
  apply("categorize",ref,"--scope","business");
  const before=tx();
  const proposal=run("account-scope","gold-card","--input",'{"new_scope":"Studio"}');
  assert.equal(proposal.backup_on_apply,true);
  assert.equal(proposal.changed.length,1);
  assert.equal(proposal.changed[0].payee,"Elm Cinema");
  assert.deepEqual(tx(),before);
  assert.ok(!run("scopes").scopes.some(s=>s.name==="Studio"));
  const result=run("apply",proposal.token);
  assert.equal(result.scope,proposal.scope);
  assert.deepEqual(run("apply",proposal.token),result);
  assert.ok(readFileSync(result.backup).length>0);
  const studio=result.scope;
  assert.equal(run("scopes").accounts.find(a=>a.id==="gold-card").scope,studio);
  const after=tx();
  for (const prior of before) {
    const updated=after.find(r=>r.evidence_id===prior.evidence_id);
    if (prior.transaction_id===proposal.changed[0].transaction_id) {
      assert.equal(updated.lines[0].scope_id,studio);
      assert.equal(updated.version,prior.version+1);
    } else assert.deepEqual(updated.lines,prior.lines);
  }
  assert.equal(run("rules").rules.find(r=>r.rule_id===rule.rule_id).scope_id,"household");
  const old=run("account-scope","gold-card","--scope","household");
  apply("scope",studio,"--input",'{"name":"Design"}');
  assert.match(invoke("apply",old.token).stderr,/stale_preview/);
  const db=openLedger(path);
  try {
    const payment=(merchant,amount)=>({date:"2026-12-02T15:00:00Z",type:"PURCHASE",status:"POSTED",merchant,amount});
    saveSnapshot(db,{start:"2026-12-02",end:"2026-12-02",revision:1},[
      {id:"gold-card",kind:"credit_card",name:"Card",scope:"household",rows:new Map([
        ["new",payment("Pens","10")],["other",payment("Alder Market","9")],
      ])},
    ]);
  } finally {db.close();}
  assert.equal(tx().find(r=>r.payee==="Pens").lines[0].scope_name,"Design");
  assert.equal(tx().find(r=>r.payee==="Alder Market").lines[0].scope_id,"household");
  assert.equal(run("spending","2026-12","--scope","Design").cashflow.spending_minor,"1000");
  const csv=join(dir,"scoped.csv");
  writeFileSync(csv,"Date,Description,Amount\n2026-11-05,Studio rent,-12.00\n");
  run("import",csv,"--account","Other","--kind","checking","--scope","Design","--spending-sign","negative","--apply");
  assert.equal(run("transactions","--account","Other").transactions[0].default_scope,studio);
  assert.equal(run("verify").ok,true);
});

test("renamed scopes keep remembered income rules and All reconciles to the separate cash flows",t=>{
  const {path,run,apply,invoke}=setup(t);
  createFixture(path);
  const feed=(revision,day,rows)=>{
    const db=openLedger(path);
    try {
      saveSnapshot(db,{start:day,end:day,revision},[{id:"home-checking",externalId:"fixture-rh-1",
        name:"Checking",kind:"checking",rows:new Map(rows.map(([id,merchant,amount])=>[id,{
          date:day+"T15:00:00Z",type:"ACH",status:"POSTED",amount,merchant,
        }]))}]);
    } finally {db.close();}
  };
  feed(1,"2026-11-21",[["one","Stripe","50"],["two","Stripe","90"],["three","Other","60"]]);
  const scope=apply("scope","--input",'{"name":"Tickets"}').scope_id;
  const [stripe]=run("transactions","--payee","Stripe").transactions;
  const proposal=run("categorize",stripe.transaction_id,"--scope","Tickets","--input",
    '{"remember":true,"new_category":{"kind":"income","name":"Ticket sales"}}');
  assert.equal(proposal.rule.changed.length,2);
  run("apply",proposal.token);
  const stale=run("scope",scope,"--input",'{"name":"Old name"}');
  apply("scope",scope,"--input",'{"name":"Shows"}');
  assert.match(invoke("apply",stale.token).stderr,/stale_preview/);
  feed(2,"2026-11-24",[["four","Stripe","105"]]);
  assert.equal(run("rules").rules[0].scope_id,scope);
  assert.ok(run("transactions","--payee","Stripe").transactions.every(r=>r.lines[0].scope_name==="Shows"));
  const month=name=>run("spending","2026-11","--scope",name,"--summary").cashflow;
  const all=month("all"), single=["Household","Business","Shows"].map(month);
  assert.equal(single[2].income_minor,"24500");
  assert.equal(all.income_minor,"30500");
  for (const key of ["income_minor","spending_minor","net_minor"])
    assert.equal(BigInt(all[key]),single.reduce((total,row)=>total+BigInt(row[key]),0n));
  assert.equal(run("verify").ok,true);
});
