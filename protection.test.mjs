import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { backupBook } from "./book/backup.mjs";
import { bookCommand } from "./book/commands.mjs";
import { forget } from "./book/local-access.mjs";
import { authenticate, createProtected, protect, protectionStatus, recover, rekey, remember } from "./book/protection.mjs";
import { createLedger } from "./book/store.mjs";
import { createFixture } from "./fixtures/test-ledger.mjs";
import { applyEdit, legacyRules } from "./fixtures/edits.mjs";

const skip = !DatabaseSync.prototype.serialize && "Requires Node SQLite serialization";
const first = "synthetic first passphrase";
const next = "synthetic second passphrase";
const binary = fileURLToPath(new URL("./bin/moneyfile.mjs", import.meta.url));

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), "moneyfile-protection-"));
  const path = join(dir, "test.moneyfile");
  const home = {HOME:dir, USERPROFILE:dir, XDG_DATA_HOME:dir, LOCALAPPDATA:dir};
  const prior = Object.keys(home).map(key => [key,process.env[key]]);
  Object.assign(process.env, home);
  t.after(() => {
    for (const [key,value] of prior) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(dir, { recursive: true, force: true });
  });
  return { dir, path };
}

function credentials(password, current) {
  const prompt = label => {
    if (label.startsWith("Save this recovery")) {
      prompt.code = label.split("\n")[1];
      return prompt.code;
    }
    if (label.startsWith("Moneyfile") || label.startsWith("Recovery")) return current;
    return password;
  };
  return prompt;
}

test("create encrypted, rotate and recover with fresh keys while earlier backups remain portable", { skip }, t => {
  const { path, dir } = setup(t);
  const empty = createLedger();
  const original = credentials(first);
  try {
    assert.throws(() => createProtected(path, empty, () => first), /confirmation failed/);
    assert.equal(existsSync(path), false);
    createProtected(path, empty, original);
    assert.throws(() => createProtected(path, empty, original), /already exists/);
  } finally { empty.close(); }
  assert.equal(protectionStatus(path).protection, "encrypted");
  assert.throws(() => authenticate(path, () => "wrong"), /incorrect/);
  authenticate(path, () => first);
  const preview = bookCommand("category", [], { input: '{"name":"Secret project"}' }, path);
  bookCommand("apply", [preview.token], {}, path);
  const backup = join(dir, "copy.moneyfile");
  assert.equal(backupBook(path, backup).ok, true);
  assert.ok(!readFileSync(backup).includes(Buffer.from("Secret project")));
  const before = readFileSync(path);
  assert.throws(() => rekey(path, () => "wrong"), /incorrect/);
  assert.throws(() => recover(path, () => "A".repeat(43)), /incorrect/);
  assert.throws(() => rekey(path, () => first), /confirmation failed/);
  assert.deepEqual(readFileSync(path), before);

  const rotated = credentials(next, first);
  rekey(path, rotated);
  assert.throws(() => authenticate(path, () => first), /incorrect/);
  assert.throws(() => recover(path, () => original.code), /incorrect/);
  authenticate(path, () => next);
  recover(path, credentials(first, rotated.code));
  assert.throws(() => authenticate(path, () => next), /incorrect/);
  assert.throws(() => recover(path, () => rotated.code), /incorrect/);
  authenticate(path, () => first);
  assert.ok(bookCommand("categories", [], {}, path).categories.some(c => c.name === "Secret project"));
  recover(backup, credentials(next, original.code));
  authenticate(backup, () => next);
  assert.equal(bookCommand("verify", [], {}, backup).book_revision, 1);
});

test("the first rule upgrade inside a protected V1 file preserves the encrypted V1 backup", {skip}, t => {
  const {path} = setup(t);
  createFixture(path);
  legacyRules(path,1);
  protect(path, credentials(first));
  authenticate(path, () => first);
  const original = readFileSync(path);
  const input = JSON.stringify({payee:"Alder Market",direction:"outflow",amount_minor:"15000",scope:"business",from_day:"2026-11-01",reapply:true});
  const preview = bookCommand("rule",[],{input},path);
  assert.deepEqual(preview.schema_upgrade,{from:1,to:3});
  assert.deepEqual(readFileSync(path),original);
  const receipt = bookCommand("apply",[preview.token],{},path);
  assert.equal(receipt.changed.length,1);
  assert.equal(protectionStatus(path).protection,"encrypted");
  assert.equal(bookCommand("rules",[],{},path).rules[0].match_direction,"outflow");
  assert.equal(bookCommand("rules",[],{},path).rules[0].match_min_amount_minor,"15000");
  assert.equal(protectionStatus(receipt.backup).protection,"encrypted");
  authenticate(receipt.backup, () => first);
  assert.deepEqual(bookCommand("rules",[],{},receipt.backup).rules,[]);
  assert.deepEqual(bookCommand("rule",[],{input},receipt.backup).schema_upgrade,{from:1,to:3});
});

test("a protected batch can be undone on a restored copy without the original preview", {skip}, t=>{
  const {path,dir} = setup(t);
  createFixture(path);
  legacyRules(path,2);
  protect(path,credentials(first));
  authenticate(path,()=>first);
  const ref = bookCommand("review",[],{},path).items.find(row=>row.payee==="Elm Cinema").ref;
  const input = JSON.stringify([{command:"categorize",ref,input:{
    scope:"household",new_category:{name:"Movie nights"},remember:true,amount_minor:"3000",
  }}]);
  const preview = bookCommand("batch",[],{input},path);
  assert.deepEqual(preview.schema_upgrade,{from:2,to:4});
  const batch = bookCommand("apply",[preview.token],{},path);
  assert.equal(batch.impact.changed_transactions,1);
  assert.equal(protectionStatus(batch.backup).protection,"encrypted");
  const copy = join(dir,"copy.moneyfile");
  backupBook(path,copy);
  assert.ok(!readFileSync(copy).includes(Buffer.from("Movie nights")));
  authenticate(copy,()=>first);
  const [saved] = bookCommand("batches",[],{},copy).batches;
  assert.equal(saved.batch_id,batch.batch_id);
  const undo = bookCommand("undo",[String(saved.batch_id)],{},copy);
  const done = bookCommand("apply",[undo.token],{},copy);
  assert.equal(protectionStatus(done.backup).protection,"encrypted");
  assert.equal(bookCommand("rules",[],{},copy).rules[0].enabled,0);
  assert.equal(bookCommand("verify",[],{},copy).ok,true);
  authenticate(path,()=>first);
  assert.equal(bookCommand("rules",[],{},path).rules[0].enabled,1);
});

test("category merge upgrades an encrypted V1 file and keeps its original rules in a verified backup", {skip}, t=>{
  const {path} = setup(t);
  createFixture(path);
  const source = applyEdit(path,"category",{name:"Cinema"}).category_id;
  const target = applyEdit(path,"category",{name:"Entertainment"}).category_id;
  applyEdit(path,"rule",{payee:"Elm Cinema",from_day:"2026-10-01",category:source,reapply:true});
  legacyRules(path,1);
  protect(path,credentials(first));
  authenticate(path,()=>first);
  const before = readFileSync(path);
  const preview = bookCommand("category",["merge",source,target],{},path);
  assert.deepEqual(preview.schema_upgrade,{from:1,to:5});
  assert.deepEqual(readFileSync(path),before);
  const receipt = bookCommand("apply",[preview.token],{},path);
  assert.equal(receipt.changed.length,2);
  assert.equal(protectionStatus(path).protection,"encrypted");
  assert.equal(bookCommand("rules",[],{},path).rules[0].category_id,target);
  assert.equal(bookCommand("verify",[],{},path).ok,true);
  assert.equal(protectionStatus(receipt.backup).protection,"encrypted");
  authenticate(receipt.backup,()=>first);
  assert.equal(bookCommand("rules",[],{},receipt.backup).rules[0].category_id,source);
  assert.equal(bookCommand("category",["usage",source],{},receipt.backup).amount_minor,"7000");
});

test("remembered access across CLI processes, protected snapshots, replacement and forget", {
  skip,
}, t => {
  const { dir, path } = setup(t);
  const credential = join(dir, "mock-keychain");
  const preload = join(dir, "test-keychain.cjs");
  const require = createRequire(import.meta.url);
  const keyring = require.resolve("@napi-rs/keyring");
  // No real Keychain calls in the suite. Child processes share only a synthetic key.
  writeFileSync(preload, `const fs = require("node:fs");
    const file = ${JSON.stringify(credential)};
    require.cache[${JSON.stringify(keyring)}] = {loaded:true,exports:{Entry:class {
      getSecret() { return fs.readFileSync(file); }
    }}};`);
  const previous = require.cache[keyring];
  class Entry {
    getSecret() {}
    setSecret() {}
    deleteCredential() {}
  }
  require.cache[keyring] = {loaded:true,exports:{Entry}};
  t.after(() => { if (previous) require.cache[keyring] = previous; else delete require.cache[keyring]; });
  const entry = Entry.prototype;
  t.mock.method(entry, "getSecret", () => readFileSync(credential));
  t.mock.method(entry, "setSecret", bytes => writeFileSync(credential, bytes));
  t.mock.method(entry, "deleteCredential", () => rmSync(credential));
  const cli = (file, ...args) => spawnSync(process.execPath, ["--require", preload, binary, ...args, "--json"], {
    env: { ...process.env, MONEYFILE_LEDGER_PATH: file }, encoding: "utf8",
  });
  function run(...args) {
    const result = cli(path, ...args);
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  }
  function locked(file, ...args) {
    const result = cli(file, ...args);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.equal(JSON.parse(result.stderr).code, "locked");
  }

  createFixture(path);
  const plain = readFileSync(path);
  assert.throws(() => protect(path, () => first), /confirmation failed/);
  assert.deepEqual(readFileSync(path), plain);
  protect(path, credentials(first));
  assert.ok(!readFileSync(path).includes(Buffer.from("Cedar Hardware")));
  locked(path, "accounts");
  locked(path, "sync");
  locked(path, "connections");
  assert.match(cli(path, "disconnect", "robinhood").stderr, /interactive terminal/);
  for (const command of ["remember", "forget", "recover", "rekey", "protect", "init"])
    assert.match(cli(path, command).stderr, /interactive terminal/);
  assert.throws(() => remember(path, () => "wrong"), /incorrect/);
  remember(path, () => first);
  assert.equal(readFileSync(credential).length, process.platform === "linux" ? 44 : 32);
  assert.deepEqual(run("connections"), { connections: [] });
  assert.equal(run("spending", "2026-11").classified_minor, "24000");
  const check = run("review").items.find(row => row.payee === "Check awaiting classification");
  const before = readFileSync(path);
  const preview = run("categorize", check.ref, "--scope", "household");
  assert.deepEqual(readFileSync(path), before);
  const receipt = run("apply", preview.token);
  assert.deepEqual(run("apply", preview.token), receipt);
  assert.equal(run("spending", "2026-11").classified_minor, "24900");
  assert.equal(run("explain", check.ref).revisions.length, 2);

  const rule = run("rule", "--input", '{"payee":"Elm Cinema","scope":"business","from_day":"2026-11-01","reapply":true}');
  assert.equal(rule.backup_on_apply, true);
  const applied = run("apply", rule.token);
  assert.deepEqual(run("apply", rule.token), applied);
  locked(applied.backup, "verify");
  authenticate(applied.backup, () => first);
  assert.equal(bookCommand("verify", [], {}, applied.backup).book_revision, receipt.book_revision);

  const csv = join(dir, "activity.csv");
  writeFileSync(csv, "Date,Description,Amount\n" + Array.from({length:100}, (_, i) =>
    "2026-11-12,Synthetic shop " + i + ",-5.00").join("\n"));
  const args = ["import", csv, "--account", "Test", "--kind", "checking", "--spending-sign", "negative"];
  assert.equal(run(...args).backup_on_apply, true);
  const imported = run(...args, "--apply");
  assert.equal(imported.added, 100);
  assert.ok(!readFileSync(imported.backup).includes(Buffer.from("Cedar Hardware")));
  authenticate(imported.backup, () => first);
  assert.equal(bookCommand("verify", [], {}, imported.backup).book_revision, applied.book_revision);
  assert.equal(run("verify").ok, true);

  const copy = join(dir, "copied.moneyfile");
  assert.equal(run("backup", copy).ok, true);
  locked(copy, "verify");
  const valid = readFileSync(path);
  writeFileSync(path, plain);
  assert.equal(run("status").remembered, "changed");
  assert.match(cli(path, "apply", preview.token).stderr, /remembered path changed/);
  assert.deepEqual(readFileSync(path), plain);
  writeFileSync(path, valid);
  const corrupt = new DatabaseSync(path);
  corrupt.exec("UPDATE vault SET image=zeroblob(length(image))");
  corrupt.close();
  assert.match(cli(path, "accounts").stderr, /damaged/);
  copyFileSync(copy, path);
  const saved = readFileSync(credential);
  rmSync(credential);
  locked(path, "apply", preview.token);
  assert.throws(() => forget(path), /Could not remove/);
  writeFileSync(credential, saved);
  forget(path);
  assert.equal(run("status").remembered, "off");
  locked(path, "accounts");
  remember(path, () => first);
  const enroll = rekey(path, credentials(next, first));
  assert.equal(existsSync(credential), false);
  locked(path, "accounts");
  enroll();
  assert.equal(run("verify").ok, true);
  writeFileSync(credential, saved);
  assert.match(cli(path, "accounts").stderr, process.platform === "win32" ? /locked/ : /incorrect/);
});

test("moving a protected file authenticates the owner and preserves the original on failure",{skip},async t=>{
  const {dir,path}=setup(t);
  const {moveFile,restoreFile}=await import("./book/files.mjs");
  const {recentFiles}=await import("./book/selection.mjs");
  const dest=join(dir,"new folder","renamed.moneyfile");
  const restored=join(dir,"restored.moneyfile");
  createFixture(path);
  protect(path,credentials(first));
  await assert.rejects(async()=>moveFile(path,dest,()=>"wrong"),/incorrect/);
  assert.equal(existsSync(dest),false);
  const db=new DatabaseSync(path);
  try {
    db.exec("BEGIN IMMEDIATE");
    await assert.rejects(async()=>moveFile(path,dest,()=>first),/locked/);
  } finally { db.close(); }
  assert.equal(existsSync(dest),false);
  assert.ok(existsSync(path));
  // Mock both the saved file key and the bank token. Never touch the real store.
  const require=createRequire(import.meta.url);
  const binding=require.resolve("@napi-rs/keyring");
  const prior=require.cache[binding], secrets=new Map();
  class Entry {
    constructor(service,account) { this.id=service+account; }
    setSecret(bytes) { secrets.set(this.id,bytes); }
    getSecret() { return secrets.get(this.id); }
    deleteCredential() { secrets.delete(this.id); }
  }
  require.cache[binding]={loaded:true,exports:{Entry}};
  t.after(()=>{ if (prior) require.cache[binding]=prior; else delete require.cache[binding]; });
  remember(path,()=>first);
  const {openBankBook}=await import("./book/bank-access.mjs");
  const bank=openBankBook(path);
  try { bank.credentials("robinhood").save({example:"synthetic"}); }
  finally { bank.db.close(); }
  assert.equal(secrets.size,2);
  const moved=await moveFile(path,dest,()=>first);
  assert.equal(secrets.size,0);
  assert.ok(moved.ok);
  assert.equal(existsSync(path),false);
  assert.deepEqual(recentFiles(),[dest]);
  assert.equal(protectionStatus(dest).remembered,"off");
  assert.equal(bookCommand("verify",[],{},dest).book_revision,moved.book_revision);
  assert.equal(restoreFile(dest,restored).book_revision,moved.book_revision);
  assert.deepEqual(recentFiles(),[restored,dest]);
  assert.throws(()=>restoreFile(dest,restored),/new filename/);
  assert.equal(protectionStatus(restored).protection,"encrypted");
  assert.equal(bookCommand("verify",[],{},restored).ok,true);
});
