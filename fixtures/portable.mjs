// Only the synthetic ledger crosses CI runners. Never enroll the downloaded path.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { backupBook } from "../book/backup.mjs";
import { createFixture } from "./test-ledger.mjs";
import { bookCommand } from "../book/commands.mjs";
import { authenticate, protect, protectionStatus } from "../book/protection.mjs";
import { calendarMonth } from "../comparison.mjs";
import { readSpending, spendingTotals } from "../spending.mjs";

const mode = process.argv[2];
const path = resolve("synthetic.moneyfile");
const passphrase = "Synthetic portable ledger 🌍";
const commands = file => (cmd, args = [], flags = {}) => bookCommand(cmd, args, flags, file);
function build(path) {
  const run = commands(path);
  createFixture(path);
  const check = run("review").items.find(item => item.payee === "Check awaiting classification");
  run("apply", [run("categorize", [check.ref], {scope:"household"}).token]);
  run("apply",[run("note",[check.ref],{input:JSON.stringify({note:"Request receipt",needs_review:true})}).token]);
  run("apply", [run("rule", [], {input:JSON.stringify({
    payee:"Elm Cinema",scope:"business",direction:"outflow",max_amount_minor:"5000",
    description:"ticket",description_mode:"contains",from_day:"2027-01-01",
  })}).token]);
  protect(path, label => label.startsWith("Save this recovery") ? label.split("\n")[1] : passphrase);
  authenticate(path, () => passphrase);
}
if (mode === "create") {
  const dir = mkdtempSync(join(tmpdir(),"moneyfile-source-"));
  try {
    const source = join(dir,"original.moneyfile");
    build(source);
    assert.equal(backupBook(source,path).ok,true);
  } finally { rmSync(dir,{recursive:true,force:true}); }
} else assert.equal(mode,"verify");
const run = commands(path);
assert.equal(protectionStatus(path).remembered,"off");
authenticate(path, () => passphrase);
assert.equal(run("verify").ok,true);
assert.deepEqual(run("transactions",[],{payee:"Cedar",details:true}).transactions[0].details,
  {person:"Alex",card_last4:"0123"});
const [rule] = run("rules").rules;
assert.equal(rule.match_direction,"outflow");
assert.equal(rule.match_max_amount_minor,"5000");
assert.equal(rule.match_description,"ticket");
assert.equal(rule.match_description_mode,"contains");
const report = readSpending(path, calendarMonth("2026-11"));
assert.equal(spendingTotals(report).totalsCents.household,24900);
assert.equal(spendingTotals(report).totalsCents.business,16000);
const check = report.entries.find(item => item.payee === "Check awaiting classification");
assert.equal(run("explain",[check.ref]).revisions.length,2);
assert.equal(run("explain",[check.ref]).note,"Request receipt");
assert.deepEqual(run("review",[],{"needs-review":true}).items.map(r=>r.ref),[check.ref]);
