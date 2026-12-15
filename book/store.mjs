import { checkBinding } from "./local-access.mjs";
import { isProtected, unlockDatabase, requireBook } from "./protection.mjs";
import { DatabaseSync } from "node:sqlite";
import { createHash, randomUUID } from "node:crypto";
import { duringFileHandoff, privateDirectory, publishFile, scratchDirectory } from "./platform.mjs";
import { closeSync, lstatSync, openSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { ledgerFile } from "./selection.mjs";
export { ledgerFile };

const migrations = ["001.sql","002.sql","003.sql","004.sql","005.sql"].map(name => readFileSync(new URL(name, import.meta.url), "utf8"));
export const schemaVersion = migrations.length;

export function migrate(db, target = schemaVersion) {
  if (!db.isTransaction) throw new Error("A schema upgrade requires a transaction.");
  const {user_version} = db.prepare("PRAGMA user_version").get();
  for (const sql of migrations.slice(user_version,target)) db.exec(sql);
}

export const categoryDirectory = `(SELECT c.*,
  CASE WHEN json_extract(e.payload,'$.merged_into') IS NOT NULL THEN 'merged'
       WHEN json_extract(e.payload,'$.archived') THEN 'archived'
       WHEN json_extract(e.payload,'$.hidden') THEN 'hidden' ELSE 'active' END AS state,
  json_extract(e.payload,'$.merged_into') AS merged_into
  FROM categories c LEFT JOIN latest_evidence e ON e.kind='category_visibility' AND e.record_key=c.id)`;
export const activeCategories = `(SELECT id,name,kind,parent_id FROM ${categoryDirectory} WHERE state='active')`;

export const digest = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
export const stableId = (kind, ...parts) => kind + "_" + digest(parts).slice(0, 32);
export const transactionId = (account, provider, line) =>
  digest(line == null ? [account, provider] : [account, provider, line]).slice(0, 24);
export const revision = (db) => db.prepare("SELECT coalesce(max(id),0) AS n FROM changes").get().n;

// Date-only observations already describe a calendar day. Instants use the
// moneyfile's reporting zone when compared with an as-of date.
function reportingCalendar(db) {
  const {reporting_zone} = db.prepare("SELECT reporting_zone FROM book").get();
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: reporting_zone, year: "numeric", month: "2-digit", day: "2-digit",
  });
}

export function reportingToday(db) {
  return reportingCalendar(db).format(new Date());
}

export function reportingDayFunction(db) {
  const format = reportingCalendar(db);
  const dayOf = value => value.length === 10 ? value : format.format(new Date(value));
  db.function("reporting_day", {deterministic:true}, dayOf);
  return dayOf;
}

export function readLedger(path = ledgerFile, credentialPath = path) {
  return connect(path, false, credentialPath);
}

// Encrypted writers use an in-memory SQLite image. Only real writers have
// an on-disk source for a pre-change snapshot, never preview databases.
const writers = new WeakMap();
export const writerPath = db => writers.get(db);
export function openLedger(path = ledgerFile) {
  const db = connect(path, true, path);
  writers.set(db,path);
  return db;
}

function connect(path, writable, credentialPath) {
  const file = lstatSync(path, { throwIfNoEntry: false });
  if (!file) {
    const error = new Error("Moneyfile missing. Check moneyfile location or run moneyfile init in a terminal.");
    throw Object.assign(error, { code: "missing_ledger" });
  }
  if (!file.isFile()) throw new Error("Choose a regular moneyfile.");
  let db = writable ? duringFileHandoff(() => new DatabaseSync(path)) : new DatabaseSync(path, { readOnly: true });
  try {
    if (isProtected(db)) db = unlockDatabase(db, writable, credentialPath);
    else checkBinding(credentialPath);
    requireBook(db);
    if (writable) db.exec("PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON; PRAGMA recursive_triggers=ON");
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

// Only explicit creation can initialize a file. Opening a missing or damaged
// ledger for a write must never turn it into a new plaintext database.
export function createLedger(path = ":memory:") {
  if (path === ":memory:") return initialize(path);
  checkBinding(path);
  privateDirectory(dirname(path));
  const scratch = scratchDirectory(dirname(path), "init");
  try {
    const file = join(scratch, "plain.moneyfile");
    closeSync(openSync(file, "wx", 0o600));
    initialize(file).close();
    publishFile(file, path);
  } finally { rmSync(scratch, { recursive: true, force: true }); }
  return openLedger(path);
}

function initialize(path) {
  const db = new DatabaseSync(path);
  try {
    db.exec("PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON; PRAGMA recursive_triggers=ON; BEGIN IMMEDIATE");
    migrate(db);
    db.prepare("INSERT INTO book VALUES (1,?,'USD',?)").run(
      randomUUID(),
      Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
    );
    db.exec(`INSERT INTO scopes VALUES ('household','Household','household');
        INSERT INTO categories VALUES ('expense','Uncategorized expense','expense',NULL),('income','Income','income',NULL),
          ('loan_interest','Loan interest','expense',NULL),('loan_fees','Loan fees','expense',NULL);
        INSERT INTO sync_state VALUES (1,0,NULL)`);
    db.exec("COMMIT");
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export function change(
  db,
  operation,
  actor = "adapter",
  requestKey = null,
  requestDigest = digest(operation),
) {
  const time = new Date().toISOString();
  const { lastInsertRowid } = db
    .prepare(
      "INSERT INTO changes(recorded_at,actor,operation,request_key,request_digest,receipt) VALUES (?,?,?,?,?,'{}')",
    )
    .run(time, actor, operation, requestKey, requestDigest);
  return { id: Number(lastInsertRowid), time };
}

export function source(db, provider, key, account = null, primary = false) {
  db.prepare("INSERT OR IGNORE INTO connections VALUES (?,?,?)").run(provider, provider, provider);
  const id = stableId("source", provider, key);
  const prior = db
    .prepare("SELECT * FROM sources WHERE connection_id=? AND external_key=?")
    .get(provider, key);
  if (prior) {
    if (prior.account_id !== account) throw new Error("Conflicting account identity for source.");
    return prior.id;
  }
  db.prepare("INSERT INTO sources VALUES (?,?,?,?,?)").run(id, provider, key, account, Number(primary));
  return id;
}

export function evidence(db, mutation, stream, kind, key, payload) {
  const json = JSON.stringify(payload);
  const prior = db
    .prepare(
      "SELECT * FROM evidence WHERE source_id=? AND kind=? AND record_key=? ORDER BY version DESC LIMIT 1",
    )
    .get(stream, kind, key);
  if (prior?.payload === json) return { id: prior.id, added: false };
  const version = (prior?.version ?? 0) + 1;
  const id = stableId("ev", stream, kind, key, version);
  db.prepare("INSERT INTO evidence VALUES (?,?,?,?,?,?,?,?)").run(
    id,
    stream,
    kind,
    key,
    version,
    mutation.id,
    mutation.time,
    json,
  );
  return { id, added: true };
}

export function ensureScope(db, scope) {
  if (scope === "business")
    db.exec("INSERT INTO scopes VALUES ('business','Business','business') ON CONFLICT(id) DO NOTHING");
}

export function upsertAccount(
  db,
  { id, name, owner, scope = "household", kind, subtype = null, statementZone = null },
) {
  ensureScope(db, scope);
  db.prepare(
    `INSERT INTO accounts(id,name,owner_label,default_scope_id,kind,subtype,statement_zone) VALUES (?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET name=excluded.name,statement_zone=coalesce(excluded.statement_zone,accounts.statement_zone)`,
  ).run(id, name, owner ?? null, scope, kind, subtype, statementZone);
}

export function localEvidence(db, mutation, kind, key, payload) {
  return evidence(db, mutation, source(db, "manual", "assertions"), kind, key, payload);
}
