// Dedicated CI runners only. Exercise native storage across CLI processes
// without using real accounts, a default ledger path or a pre-existing item.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { credential, saveSecret } from "../book/credentials.mjs";
import { forget } from "../book/local-access.mjs";
import { createProtected } from "../book/protection.mjs";
import { createLedger } from "../book/store.mjs";

assert.equal(process.env.GITHUB_ACTIONS, "true");
const item = credential("moneyfile.ci", randomUUID());
const bytes = Buffer.alloc(8192, 0xff);
assert.equal(item.getSecret(), null);
try { saveSecret(item, bytes); }
finally { item.deleteCredential(); }
assert.equal(item.getSecret(), null);

const dir = mkdtempSync(join(tmpdir(), "moneyfile-native-"));
const path = join(dir, "native.moneyfile");
const cli = fileURLToPath(new URL("../bin/moneyfile.mjs", import.meta.url));
function run(command, status = 0) {
  const result = spawnSync(process.execPath, [cli, command, "--json"], {
    encoding:"utf8", env:{...process.env, MONEYFILE_LEDGER_PATH:path},
  });
  assert.equal(result.status, status, result.stderr);
  return JSON.parse(status === 0 ? result.stdout : result.stderr);
}
const empty = createLedger();
try {
  const enroll = createProtected(path, empty, label =>
    label.startsWith("Save this recovery") ? label.split("\n")[1] : "Only synthetic data");
  assert.equal(run("status").remembered, "off");
  try {
    enroll();
    assert.equal(run("status").remembered, "on");
    assert.equal(run("verify").ok, true);
  } finally { forget(path); }
  assert.equal(run("verify", 1).code, "locked");
} finally {
  empty.close();
  rmSync(dir, { recursive:true, force:true });
}
