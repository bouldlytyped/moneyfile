import { DatabaseSync } from "node:sqlite";
import {
  createCipheriv, createDecipheriv, createHash,
  randomBytes, scryptSync, timingSafeEqual,
} from "node:crypto";
import {
  writeSync,
  closeSync,
  lstatSync,
  openSync,
  rmSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

import { duringFileHandoff, privateDirectory, publishFile, scratchDirectory } from "./platform.mjs";
import { checkBinding, enrollment, forget, localKey, saveKey } from "./local-access.mjs";

const format = 0x4d464531;
const contexts = new WeakSet();
let cached;

export function isProtected(db) {
  return db.prepare("PRAGMA application_id").get().application_id === format;
}

function requireMemorySQLite() {
  if (!DatabaseSync.prototype.deserialize || !DatabaseSync.prototype.serialize)
    throw new Error(
      "Protected moneyfiles require Node.js with SQLite serialize and deserialize support. Use Node.js 26.14 or newer.",
    );
}

function locked(message) {
  return Object.assign(new Error(message + " Run moneyfile remember in your own terminal to enable local access."), { code: "locked" });
}

function interactive() {
  return process.stdin.isTTY && process.stdout.isTTY && process.stderr.isTTY && !process.argv.includes("--json");
}

export function terminalSecret(label, {allowEmpty = false} = {}) {
  if (!interactive()) throw locked("This moneyfile is locked.");
  const reader = fileURLToPath(new URL("./secret-prompt.mjs", import.meta.url));
  // Disable echo before displaying the prompt. Neither the answer nor the
  // recovery code belongs in a command line or an environment variable.
  const input = process.stdin;
  const raw = input.isRaw;
  try {
    input.setRawMode(true);
    if (!input.isRaw) throw new Error("Cannot hide terminal input.");
    writeSync(2, label);
    const result = spawnSync(process.execPath, [reader], {
      stdio: ["inherit", "pipe", "inherit"], encoding: "utf8", env: {},
    });
    if (result.status !== 0 || (!allowEmpty && !result.stdout)) throw new Error("Credential entry cancelled.");
    return result.stdout;
  } finally {
    input.setRawMode(raw);
    writeSync(2, "\n");
  }
}

function newPassword(prompt) {
  const password = prompt("Choose a passphrase (12 or more characters): ");
  if (password.length < 12) throw new Error("Choose at least 12 characters.");
  if (password !== prompt("Confirm passphrase: ")) throw new Error("Passphrases differ.");
  return password;
}

function passwordKey(password, salt) {
  return scryptSync(password, salt, 32, { N: 131072, r: 8, p: 1, maxmem: 256 * 1024 * 1024 });
}

// Each sealed field has its own nonce and authenticated purpose in format v1.
function seal(key, purpose, data) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(Buffer.from("moneyfile-v1/" + purpose));
  const ciphertext = Buffer.concat([cipher.update(data), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), ciphertext]);
}

function unseal(key, purpose, bytes) {
  if (!bytes || bytes.length < 28) throw new Error("Damaged moneyfile.");
  const cipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
  cipher.setAAD(Buffer.from("moneyfile-v1/" + purpose));
  cipher.setAuthTag(bytes.subarray(12, 28));
  try {
    return Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]);
  } catch {
    throw new Error("Credential incorrect or protected moneyfile damaged.");
  }
}

function databaseImage(image) {
  requireMemorySQLite();
  const db = new DatabaseSync(":memory:");
  try {
    db.deserialize(image);
    db.exec("PRAGMA temp_store=MEMORY; PRAGMA foreign_keys=ON; PRAGMA recursive_triggers=ON");
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export function privatePreview(db) {
  if (!contexts.has(db)) return;
  const copy = databaseImage(db.serialize());
  return { db: copy, close: () => copy.close() };
}

function vaultRow(db, includeImage = true) {
  if (!isProtected(db)) throw new Error("Run moneyfile protect to encrypt this file first.");
  if (db.prepare("SELECT 1 FROM sqlite_schema WHERE name='read_grant'").get() &&
      db.prepare("SELECT 1 FROM read_grant").get())
    throw new Error("This development file has a read grant. Run moneyfile revoke read with the earlier CLI first.");
  const row = db.prepare("SELECT salt,password,recovery" + (includeImage ? ",image" : "") + " FROM vault WHERE id=1").get();
  if (row?.salt?.length !== 16 || row.password?.length !== 60 || row.recovery?.length !== 60)
    throw new Error("Damaged moneyfile credentials.");
  row.identity = createHash("sha256").update(row.salt).update(row.password).update(row.recovery).digest("hex");
  return row;
}

export function protectionStatus(path) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  let protection = "missing", identity = null;
  if (stat) {
    if (!stat.isFile()) throw new Error("Choose a regular moneyfile.");
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      if (isProtected(db)) {
        protection = "encrypted";
        identity = vaultRow(db, false).identity;
      } else {
        requireBook(db);
        protection = "plain";
      }
    } finally { db.close(); }
  }
  return { path: resolve(path), protection, remembered: enrollment(path, identity) };
}

export function requireBook(db) {
  if (db.prepare("PRAGMA application_id").get().application_id !== 0x50494649 ||
      ![1, 2, 3, 4, 5].includes(db.prepare("PRAGMA user_version").get().user_version))
    throw new Error("Unsupported moneyfile format.");
}

function byPassword(row, prompt) {
  const password = prompt("Moneyfile passphrase: ");
  return unseal(passwordKey(password, row.salt), "password", row.password);
}

function byRecovery(row, prompt) {
  const code = prompt("Recovery key: ");
  if (!/^[A-Za-z0-9_-]{43}$/.test(code)) throw new Error("Invalid recovery key.");
  return unseal(Buffer.from(code, "base64url"), "recovery", row.recovery);
}

// Only ordinary commands share an unlock within this process. Owner operations
// always read a fresh credential, even when the local key is available.
function openKey(path, row) {
  const enrolled = checkBinding(path, row.identity);
  if (cached?.identity === row.identity && cached.path === resolve(path)) return cached.key;
  if (enrolled) {
    try {
      return localKey(path);
    } catch {
      if (!interactive()) throw locked("Cannot access the saved key in the system credential store.");
    }
  }
  return byPassword(row, terminalSecret);
}

export function unlockDatabase(outer, writable, path) {
  requireMemorySQLite();
  outer.exec("PRAGMA busy_timeout=5000");
  outer.exec(writable ? "BEGIN IMMEDIATE" : "BEGIN");
  const row = vaultRow(outer);
  const key = openKey(path, row);
  const db = databaseImage(unseal(key, "image", row.image));
  contexts.add(db);
  cached = { identity: row.identity, path: resolve(path), key };
  const close = db.close.bind(db);
  if (!writable) {
    db.exec("PRAGMA query_only=ON");
    outer.close();
  }
  db.close = () => {
    try {
      if (db.isTransaction) db.exec("ROLLBACK");
      if (writable && db.prepare("SELECT total_changes() AS n").get().n > 0) {
        outer.prepare("UPDATE vault SET image=? WHERE id=1").run(seal(key, "image", db.serialize()));
        outer.exec("COMMIT");
      }
    } finally {
      close();
      if (writable) outer.close();
    }
  };
  return db;
}

// Continue the current interactive session after a verified move/restore.
// openKey still checks the vault fingerprint. Never enroll the new path.
export function followSnapshot(source, destination) {
  if (cached?.path === resolve(source)) cached.path = resolve(destination);
}

export function authenticate(path, prompt = terminalSecret) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    if (!isProtected(db)) {
      checkBinding(path);
      requireBook(db);
      return;
    }
    const row = vaultRow(db);
    checkBinding(path, row.identity);
    const key = byPassword(row, prompt);
    unseal(key, "image", row.image);
    cached = { identity: row.identity, path: resolve(path), key };
    return () => saveKey(path, row.identity, key);
  } finally { db.close(); }
}

export function remember(path, prompt = terminalSecret) {
  const enroll = authenticate(path, prompt);
  if (!enroll) throw new Error("Run moneyfile protect first.");
  enroll();
}

function newCredentials(prompt) {
  const password = newPassword(prompt);
  const recovery = randomBytes(32);
  const code = recovery.toString("base64url");
  const answer = prompt("Save this recovery key separately in your password manager:\n" +
    code + "\nEnter the saved recovery key to finish: ");
  if (answer !== code) throw new Error("Recovery key confirmation failed.");
  return { password, recovery };
}

// Always publish a fresh verified container. A failed prompt, key check or
// integrity check leaves the previous file in place. New files use link(2)
// so another creator can never be overwritten during setup.
function publish(path, image, credentials, original, source) {
  const { password, recovery } = credentials;
  const key = randomBytes(32);
  const salt = randomBytes(16);
  const scratch = scratchDirectory(dirname(path), "protect");
  const dest = join(scratch, "protected.moneyfile");
  let identity;
  try {
    closeSync(openSync(dest, "wx", 0o600));
    const vault = new DatabaseSync(dest);
    try {
      vault.exec("PRAGMA synchronous=FULL; PRAGMA application_id=" + format +
        "; CREATE TABLE vault(id INTEGER PRIMARY KEY CHECK(id=1),salt BLOB,password BLOB,recovery BLOB,image BLOB) STRICT");
      vault.prepare("INSERT INTO vault VALUES(1,?,?,?,?)").run(
        salt, seal(passwordKey(password, salt), "password", key),
        seal(recovery, "recovery", key), seal(key, "image", image),
      );
      const row = vaultRow(vault);
      identity = row.identity;
      if (!timingSafeEqual(key, unseal(recovery, "recovery", row.recovery)) ||
          !timingSafeEqual(key, byPassword(row, () => password)) ||
          !image.equals(unseal(key, "image", row.image)))
        throw new Error("Protection verification failed.");
      const check = databaseImage(image);
      try {
        requireBook(check);
        if (check.prepare("PRAGMA integrity_check").get().integrity_check !== "ok")
          throw new Error("Moneyfile integrity check failed.");
      } finally { check.close(); }
    } finally { vault.close(); }
    if (!original) publishFile(dest, path);
    else duringFileHandoff(() => {
      const current = lstatSync(path, { bigint: true });
      if (original.dev !== current.dev || original.ino !== current.ino || current.nlink !== 1n)
        throw new Error("Moneyfile moved during setup. Retry protection.");
      if (process.platform === "win32") source.close();
      publishFile(dest, path, true);
    });
  } finally { rmSync(scratch, { recursive: true, force: true }); }
  // Creation opens the new file for this process only. Key replacement
  // still ends the previous session, regardless of saved local access.
  cached = original ? undefined : {identity, path:resolve(path), key};
  return () => saveKey(path, identity, key);
}

export function createProtected(path, emptyBook, prompt = terminalSecret) {
  requireMemorySQLite();
  checkBinding(path);
  if (lstatSync(path, { throwIfNoEntry: false })) throw new Error("This file already exists.");
  privateDirectory(dirname(path));
  return publish(path, Buffer.from(emptyBook.serialize()), newCredentials(prompt));
}

export function protect(path, prompt = terminalSecret) {
  return replaceVault(path, null, prompt);
}

export function rekey(path, prompt = terminalSecret) {
  return replaceVault(path, byPassword, prompt);
}

export function recover(path, prompt = terminalSecret) {
  return replaceVault(path, byRecovery, prompt);
}

function replaceVault(path, unlock, prompt) {
  requireMemorySQLite();
  const stat = lstatSync(path, { bigint: true });
  if (!stat.isFile() || stat.nlink !== 1n) throw new Error("Choose a regular moneyfile with no hard links.");
  const source = duringFileHandoff(() => new DatabaseSync(path));
  try {
    // A serialized plaintext image must be self-contained, even if the
    // original used WAL. Check the format before changing its journal mode.
    if (!unlock) {
      if (isProtected(source)) throw new Error("This moneyfile is already protected.");
      checkBinding(path);
      requireBook(source);
      if (source.prepare("PRAGMA journal_mode=DELETE").get().journal_mode !== "delete")
        throw new Error("Finish active moneyfile operations first.");
    }
    source.exec("BEGIN EXCLUSIVE");
    let image, enrolled;
    if (unlock) {
      const row = vaultRow(source);
      enrolled = checkBinding(path, row.identity);
      image = unseal(unlock(row, prompt), "image", row.image);
    } else {
      image = Buffer.from(source.serialize());
    }
    const enroll = publish(path, image, newCredentials(prompt), stat, source);
    if (enrolled) {
      try { forget(path); }
      catch { throw new Error("Keys replaced. The old local key may remain. Run moneyfile forget before opening this file."); }
    }
    return enroll;
  } finally { if (source.isOpen) source.close(); }
}
