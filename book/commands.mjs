import {agentGuide,commandOptions,flags as cliFlags} from "./cli.mjs";
import {scopeDirectory,resolveScope,inScope} from "./scopes.mjs";
import {flowEntries} from "./flows.mjs";
import {possibleMatches} from "./matches.mjs";
import { configureSchedule, scheduleStatus } from "./schedule.mjs";
import { syncHealth } from "./sync-health.mjs";
import { listConnections } from "./bank-access.mjs";
import { review } from "./month-review.mjs";
import {emptyNote,noteHistory} from "./notes.mjs";
import {detailHistory} from "./activity-details.mjs";
import { transactionContext } from "./context.mjs";
import { transactions } from "./transactions.mjs";
import { privatePreview, protectionStatus } from "./protection.mjs";
import { openFile, restoreFile } from "./files.mjs";
import { recentFiles } from "./selection.mjs";
import { backupDue, backups, beforeChange, pruneBackups, saveBackup } from "./backup.mjs";
import { page } from "./reports.mjs";
import { periodEntries, trendsFromDatabase } from "../spending.mjs";
import { edits, fields, perform, required } from "./edits.mjs";
import { batchCommands, prepareBatch, runBatch, undoBatch } from "./batch.mjs";
import { categoryUsage } from "./categories.mjs";
import { netWorth } from "./worth.mjs";
import { scratchDirectory } from "./platform.mjs";
import { rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { activeCategories, categoryDirectory, change, digest, ledgerFile, migrate, openLedger, readLedger, reportingToday, revision, schemaVersion } from "./store.mjs";
import { reconcile, verify } from "./checks.mjs";
import { planningItems } from "../planning.mjs";
import { monthlyLoanEstimate } from "../loan-schedule.mjs";
import { validDay } from "../manual.mjs";
import { calendarMonth } from "../comparison.mjs";

export const ownerCommands = new Set(["init", "move", "protect", "recover", "rekey", "remember", "forget", "disconnect"]);

const registry = {
  scopes: ["List named scopes and transaction account defaults", "scopes"],
  scope: ["Create a scope or rename one by stable ID", `scope --input '{"name":"Studio","kind":"business"}'`],
  "account-scope": ["Change the default scope of an account and its defaulted payments", "account-scope ACCOUNT_ID --scope Studio"],
  "net-worth": ["Report signed account values, dates and missing prices", "net-worth --as-of 2026-11-30"],
  accounts: ["Show net worth, financial accounts, other assets, debts and plans. Use rename with an account or plan ID to change its name. Use --tui to browse interactively or --details in the terminal for individual holdings and terms", "accounts"],
  context: ["Find earlier transactions by payee, day, absolute amount or proximity", "context TRANSACTION_ID --match payee"],
  transactions: ["Browse account activity, newest first, with one row per account side", "transactions --account ACCOUNT_ID --limit 25"],
  spending: ["Show income, spending and net in cashflow. Use cashflow.explain_ref for the contributing lines. Add --group-by category for net category totals", "spending 2026-11 --scope household --summary"],
  trends: ["Show monthly income, spending and net, or one category over time", "trends --scope household"],
  compare: ["Compare recorded spending across months", "compare 2026-10 2026-11 --summary"],
  import: ["Import statement activity", "import FILE --account ID --preview"],
  schedule: ["Manage daily sync on this computer for the selected file. Use daily [--time HH:MM] [--notifications on|off], status or off", "schedule status"],
  sync: ["Refresh everything, or just robinhood, mercury, simplefin, stocks, or crypto. Mercury accepts an optional statement month (YYYY-MM)", "sync"],
  login: ["Authorize a bank for this file on this computer. Repeat login mercury to add or reconnect a business", "login mercury"],
  connections: ["Show bank access policies, logins and account counts offline. Add a provider to see accounts by login", "connections mercury"],
  disconnect: ["Stop syncing this file with a bank on this computer. Choose one Mercury business or all of them. Records and bank permissions stay unchanged", "disconnect mercury"],
  simplefin: ["Paste a setup token to connect and sync, or use simplefin accounts to add newly linked accounts", "simplefin connect"],
  quotes: ["Refresh public market prices. Run quotes setup for local credential commands", "quotes AAPL"],
  value: ["Value investments with dated local prices", "value all --as-of 2026-11-30"],
  describe: ["Discover commands and their inputs", "describe categorize"],
  explain: ["Trace a transaction and its decisions to evidence", "explain TRANSACTION_ID"],
  review: ["Review uncategorized, unmatched, flagged and held activity or a calendar month", "review --scope household --group-by payee"],
  note: ["Annotate a posted transaction or flag it for follow-up", `note REF --input '{"note":"Ask for the receipt","needs_review":true}'`],
  verify: ["Check journal invariants and statement discrepancies", "verify"],
  statement: [
    "Record independent statement balances and an optional transaction roster",
    `statement ACCOUNT_ID --input '{"reference":"November","start":"2026-11-01","end":"2026-11-30","opening_minor":"10000","closing_minor":"9100"}'`,
  ],
  reconcile: ["Check accounts against statements", "reconcile --account ACCOUNT_ID"],
  "install-finder": ["Install or update the macOS Finder launcher for .moneyfile documents", "install-finder"],
  init: ["Create and select an encrypted moneyfile in a terminal. Use init --plain only for unencrypted SQLite", "init [FILE]"],
  status: ["Show protection, local enrollment and recorded sync health without unlocking", "status"],
  protect: ["Encrypt this moneyfile and create a recovery key", "protect"],
  recover: ["Replace all keys using the recovery key", "recover"],
  rekey: ["Replace all keys using the current passphrase", "rekey"],
  remember: ["Turn on auto-unlock for you and local agents with full read and write access", "remember"],
  forget: ["Turn off auto-unlock by removing the saved key for this path", "forget"],
  open: ["Validate and select an existing moneyfile for future commands", "open Household.moneyfile"],
  recent: ["List recently selected local paths, most recent first", "recent"],
  restore: ["Restore a backup to a fresh path and select that copy", "restore Archive.moneyfile Restored.moneyfile"],
  move: ["Move or rename the active file in a terminal and clear its old local access", "move Household.moneyfile"],
  location: ["Show the path to your moneyfile", "location"],
  backup: ["Save a verified copy in the backup folder or at a fresh destination", "backup my-backup.moneyfile"],
  backups: ["Manage this file’s backup folder and daily snapshots on this computer", "backups set --keep 7"],
  categorize: [
    "Set type, category or scope for one payment or remember a payee on this account",
    "categorize REF --category CATEGORY_ID --scope household --preview",
  ],
  categories: ["List category names and IDs. Use --all to include archived and merged categories", "categories"],
  rules: ["List current classification rules, including disabled rules", "rules"],
  category: ["Create, inspect, rename, archive, restore or merge categories", 'category --input \'{"name":"Groceries"}\''],
  rule: [
    "Preview a classification rule by payee, account, tag, direction, amount or description",
    'rule --input \'{"payee":"Venmo","direction":"outflow","amount_minor":"7000","category":"CATEGORY_ID"}\'',
  ],
  overlap: [
    "Resolve ambiguous file evidence",
    `overlap EVIDENCE_ID --input '{"decision":"duplicate","target":"TRANSACTION_ID"}'`,
  ],
  "loan-payment": [
    "Record a lender-confirmed payment allocation",
    `loan-payment REF --input '{"loan_id":"ID","principal_minor":"110000","interest_minor":"35000","fee_minor":"5000"}'`,
  ],
  receipt: [
    "Attach priced receipt lines to a transaction",
    'receipt REF --input \'{"lines":[{"description":"Supplies","amount_minor":"500","scope":"business"}]}\'',
  ],
  matches: ["Find opposite payments within seven days or duplicate candidates for held file evidence","matches REF"],
  unmatch: ["Separate a matched transfer and preserve both observations","unmatch TRANSACTION_ID"],
  transfer: ["Match two observed sides of an internal transfer", "transfer FROM_REF TO_REF"],
  plan: [
    "Record a savings goal, expected expense or loan",
    'plan --input \'{"kind":"goal","name":"Roof","target":"12000.00"}\'',
  ],
  rename: ["Change or restore an account or plan name without changing its ID or bank connection",
    `rename ACCOUNT_ID --input '{"nickname":"Daily spending"}'`],
  ownership: ["Set the dated share of an account or asset included in net worth",
    `ownership ACCOUNT_ID --input '{"percent":50,"asOf":"2026-11-01"}'`],
  asset: [
    "Record a dated fair market value for an owned asset",
    `asset --input '{"name":"Home","type":"property","fairMarketValue":"450000.00","asOf":"2026-11-30"}'`,
  ],
  holding: [
    "Record a dated position, cash or account value. Use kind quantity to update only shares or crypto units on a manual position. Zero closes it.",
    'holding --input \'{"kind":"position","account":"IRA","accountType":"Roth IRA","symbol":"ABC","shares":"2.5"}\'',
  ],
  loan: ["Estimate scheduled loan principal", "loan estimate LOAN_ID --payments-made 24"],
  batch: ["Preview a set of edits as one change", "batch --input changes.json"],
  batches: ["List applied batches and any undo revisions, newest first", "batches"],
  undo: ["Preview reversing an applied batch", "undo BATCH_ID"],
  apply: ["Commit a reviewed proposal atomically", "apply PREVIEW_TOKEN"],
};
function explain(db, ref, flags) {
  if (ref?.startsWith("report_")) {
    const query = JSON.parse(Buffer.from(ref.slice(7), "base64url").toString("utf8"));
    const book = db.prepare("SELECT book_id FROM book").get().book_id;
    if (query.book !== book || query.revision !== revision(db))
      throw new Error("revision_unavailable: rerun the report on the current moneyfile.");
    if (!["cash_flow","net_posted_spending"].includes(query.metric) || resolveScope(db,query.scope,{report:true}).id!==query.scope)
      throw new Error("Unknown report reference.");
    return {
      ...query,
      periods: query.periods.map((period) => {
        const entries = query.metric === "cash_flow"
          ? flowEntries(db,validDay(period.start),validDay(period.end),query.scope)
          : periodEntries(db, validDay(period.start), validDay(period.end)).filter(
          (r) => inScope(r.label,query.scope) || r.label === "review",
        );
        const lines = query.metric === "cash_flow" && Object.hasOwn(period,"category_id")
          ? entries.filter(line=>line.type===period.type && line.category_id===period.category_id) : entries;
        const result = page(lines, flags);
        return { ...period, entries: result.rows, page: result.page };
      }),
    };
  }
  const detail = db
    .prepare(
      "SELECT transaction_id FROM posting_details JOIN journal_entries ON id=entry_id WHERE ref=? ORDER BY version DESC LIMIT 1",
    )
    .get(ref);
  const tx = detail?.transaction_id ?? ref;
  const prior = db.prepare("SELECT * FROM journal_entries WHERE transaction_id=? ORDER BY version").all(tx);
  if (!prior.length) throw new Error("Unknown transaction reference. Find the payment with transactions --payee TEXT or --amount-minor SIGNED_CENTS, then pass its transaction_id or note_ref to explain. Never use an amount as an ID.");
  const history = page(prior, flags);
  const note_history = noteHistory(db,tx);
  const {note,needs_review} = note_history.at(-1) ?? emptyNote;
  return {
    transaction_id: tx,
    note,needs_review,note_history,
    detail_history:detailHistory(db,tx),
    book_revision: revision(db),
    page: history.page,
    revisions: history.rows.map((entry) => ({
      ...entry,
      reason: db.prepare("SELECT * FROM evidence WHERE id=?").get(entry.reason_id),
      postings: db
        .prepare(`SELECT p.*,c.name AS category_name,(SELECT name FROM scopes WHERE id=p.scope_id) AS scope_name FROM postings p
          LEFT JOIN categories c ON c.id=p.category_id
          WHERE p.entry_id=? ORDER BY p.line_no`)
        .all(entry.id)
        .map((p) => ({
          ...p,
          amount_minor: String(p.amount_minor),
          evidence: db
            .prepare(
              "SELECT e.* FROM evidence e JOIN posting_evidence pe ON pe.evidence_id=e.id WHERE pe.entry_id=? AND pe.line_no=?",
            )
            .all(entry.id, p.line_no),
          decisions: db
            .prepare("SELECT * FROM classification_decisions WHERE entry_id=? AND line_no=?")
            .all(entry.id, p.line_no),
        })),
    })),
  };
}

const counts = {
  trends: [0,0],
  context: [1,1],
  transactions: [0, 0],
  categories: [0, 0],
  scopes: [0,0], scope: [0,1], "account-scope": [1,1],
  rules: [0, 0],
  describe: [0, 1],
  location: [0, 0],
  open: [1, 1], recent: [0, 0], restore: [2, 2],
  status: [0, 0],
  schedule: [0, 1],
  connections: [0, 1],
  backup: [0, 1],
  backups: [0, 1],
  loan: [2, 2],
  apply: [1, 1],
  batch: [0, 0],
  batches: [0, 0],
  undo: [1, 1],
  review: [0, 1],
  verify: [0, 0],
  reconcile: [0, 1],
  explain: [1, 1],
  "net-worth": [0, 0],
  categorize: [1, 1],
  note: [1, 1],
  receipt: [1, 1],
  statement: [1, 1],
  matches: [1,1],
  unmatch: [1,1],
  transfer: [2, 2],
  overlap: [1, 1],
  "loan-payment": [1, 1],
  rename: [1, 1],
  ownership: [1, 1],
  asset: [0, 0],
  holding: [0, 0],
  plan: [0, 0],
  category: [0, 0],
  rule: [0, 0],
};
function validateArgs(cmd, args) {
  if (cmd === "category" && args.length) {
    if (!["usage","rename","archive","restore","merge"].includes(args[0]) || args.length !== (args[0]==="merge" ? 3 : 2)
        || args.some(a=>typeof a!=="string" || !a))
      throw new Error("Use category usage, rename, archive or restore with an ID, or category merge FROM_ID TO_ID.");
    return;
  }
  const bounds = Object.hasOwn(counts, cmd) ? counts[cmd] : null;
  if (
    bounds &&
    (args.length < bounds[0] ||
      args.length > bounds[1] ||
      args.some((a) => typeof a !== "string" || !a.length))
  )
    throw new Error("Expected arguments as in: moneyfile " + registry[cmd][1]);
}

function decodeProposal(token) {
  let op;
  try {
    op = JSON.parse(Buffer.from(token, "base64url").toString("utf8"));
  } catch {}
  if (
    !op ||
    !edits.has(op.cmd) ||
    !Array.isArray(op.args) ||
    !op.input ||
    typeof op.input !== "object" ||
    Array.isArray(op.input) ||
    !Number.isSafeInteger(op.base) ||
    op.base < 0 ||
    typeof op.book !== "string"
  )
    throw new Error("invalid_proposal: preview the change again.");
  validateArgs(op.cmd, op.args);
  return op;
}

function edit(cmd, args, input, token, path) {
  const proposal = token ? decodeProposal(token) : null;
  const db = token ? openLedger(path) : readLedger(path);
  // Previews simulate the writer against a private snapshot below.
  let snapshot,
    working = db;
  try {
    if (!token) {
      snapshot = previewSnapshot(db);
      working = snapshot.db;
    }
    working.exec("BEGIN IMMEDIATE");
    const book = working.prepare("SELECT book_id FROM book").get().book_id,
      base = revision(working);
    if (!token) {
      const today = reportingToday(working);
      if (cmd === "rule") input.from_day ??= today;
      if (cmd === "batch") input = prepareBatch(input,today,validateArgs);
      if (["plan", "holding", "asset", "ownership"].includes(cmd)) input.asOf ??= today;
    }
    const operation = proposal ?? { cmd, args, input, base, book };
    if (!edits.has(operation.cmd)) throw new Error("Invalid proposal.");
    const remember = operation.cmd === "categorize" && operation.input.remember === true;
    const writesRule = operation.cmd === "rule" || remember;
    const bulk = operation.cmd === "batch" || operation.cmd === "undo";
    const categoryEdit = operation.cmd === "category" && operation.args.length > 0;
    const target = categoryEdit ? schemaVersion : bulk ? 4 : writesRule ? 3 : 0;
    if (!token && writesRule) operation.rule_schema = target;
    const key = digest(operation);
    if (token) {
      const prior = working.prepare("SELECT receipt FROM changes WHERE request_key=?").get(key);
      if (prior) return JSON.parse(prior.receipt);
      if (operation.book !== book || operation.base !== base || (writesRule && operation.rule_schema !== target))
        throw new Error("stale_preview: preview this change against the current moneyfile.");
      if (operation.cmd === "batch") operation.input = prepareBatch(operation.input,undefined,validateArgs);
    }
    const from = target ? working.prepare("PRAGMA user_version").get().user_version : 0;
    const upgrade = from < target;
    const ruleBackup = upgrade || remember || (operation.cmd === "rule" && operation.input.reapply === true);
    const reason = bulk || categoryEdit || operation.cmd === "account-scope" ? operation.cmd : ruleBackup ? "rule" : undefined;
    const backup = token ? beforeChange(db,upgrade ? "upgrade" : reason) : undefined;
    if (upgrade) migrate(working,target);
    const m = change(working, operation.cmd, "user", key, key);
    const result = operation.cmd === "batch" ? runBatch(working,m,operation.input)
      : operation.cmd === "undo" ? undoBatch(working,m,operation.args[0])
      : perform(working, m, operation.cmd, operation.args, operation.input);
    if (upgrade) result.schema_upgrade = { from, to: target };
    if (bulk || categoryEdit) {
      result.currency = "USD";
      const reviewed = digest([operation.cmd,operation.args,operation.input,result]);
      if (!token) operation.preview_digest = reviewed;
      else if (operation.preview_digest !== reviewed)
        throw new Error("stale_preview: the result changed. Preview this edit again.");
    }
    if (!token && remember) operation.input.direction = result.rule.direction;
    if (!token)
      return {
        status: "preview",
        base_revision: base,
        command: operation.cmd,
        ...((reason || backupDue(path)) && { backup_on_apply: true }),
        input: operation.input,
        ...result,
        token: Buffer.from(JSON.stringify(operation)).toString("base64url"),
      };
    const receipt = { status: "applied", book_revision: m.id, ...(backup && { backup }), ...result };
    working.prepare("UPDATE changes SET receipt=? WHERE id=?").run(JSON.stringify(receipt), m.id);
    working.exec("COMMIT");
    return receipt;
  } finally {
    if (working.isTransaction) working.exec("ROLLBACK");
    snapshot?.close();
    db.close();
  }
}

function previewSnapshot(db) {
  const memory = privatePreview(db);
  if (memory) return memory;
  const dir = scratchDirectory(tmpdir(), "preview"),
    path = join(dir, "preview.moneyfile");
  try {
    db.prepare("VACUUM INTO ?").run(path);
    const copy = openLedger(path);
    return {
      db: copy,
      close() {
        copy.close();
        rmSync(dir, { recursive: true, force: true });
      },
    };
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
}

export function bookCommand(cmd, args, flags, path = ledgerFile) {
  validateArgs(cmd, args);
  if (cmd === "describe") {
    if (!args.length) return { contract_version: 1, commands: Object.keys(registry), ...(flags.guide && {guide:agentGuide}) };
    const name = args[0],
      item = required(Object.hasOwn(registry, name) ? registry[name] : null, "Unknown command.");
    return {
      contract_version: 1,
      command: name,
      purpose: item[0],
      options: Object.fromEntries(commandOptions(name).map(key=>[key,cliFlags[key].type])),
      example: "moneyfile " + item[1] + (ownerCommands.has(name) || ["login", "simplefin"].includes(name) ? "" : " --json"),
      fields: fields[name] ?? [],
      effect: edits.has(name)
        ? "preview then apply"
        : ({
            apply: "write",
            protect: "encrypt in place",
            init: "create new file",
            "install-finder": "install local macOS application",
            open: "change local selection",
            restore: "write new file and change local selection",
            move: "move file, remove old local access and change selection",
            recover: "replace all keys",
            rekey: "replace all keys",
            remember: "save local read and write access",
            forget: "remove saved local access",
            backup: "write new snapshot",
            backups: "status and list read local state. set and reset change local preferences. prune previews local cleanup before apply",
            import: "preview or local write",
            simplefin: "network and local state",
            sync: "network and local state",
            schedule: "status reads local settings. daily and off change the OS user scheduler",
            quotes: "network and local state",
            login: "network and local state",
            disconnect: "remove local bank access",
          }[name] ?? "read"),
      currency: "USD",
      ...(edits.has(name)
        ? {
            input: ({
              plan: "Pass one input object with kind (goal, expected_expense or loan), name and asOf. For a goal, target and saved are separate USD decimal strings. Include both if provided. Before applying, compare every requested amount and date with the preview. Omitted fields stay unchanged or unknown.",
              note: "Pass note_ref from transactions or a posted line ref. Set note (one line up to 2000 characters, null to clear), needs_review (boolean) or both. Omitted fields stay unchanged. Check before and after. Use explain with note_ref for history.",
              category: "Create with --input containing name and optional kind (expense or income). Use category usage ID to read totals, rules and lines. Preview category rename ID --input '{\"name\":\"New name\"}', category archive ID, category restore ID or category merge FROM_ID TO_ID. Inspect usage and changed before applying. Management edits save a verified backup.",
              batch: "Pass --input FILE, - for stdin or inline JSON. Supply a changes array in order. Each item takes command, args and input as in describe COMMAND. For categorize use ref instead of args. Name a category with as and use $name in later category fields. Use --summary to omit input and line details.",
              undo: "Pass the batch_id from batches. A later change to an affected payment, rule or category can block undo. Apply the returned token to save.",
              scope: "Use --input with name and optional kind (business by default, or household). Pass an existing scope ID before --input to rename it. IDs remain stable.",
              "account-scope": "Pass an account ID from scopes with --scope ID or name, or --input with a new_scope name. Review changed before applying. Explicit scopes, splits and rules stay in place. Applies to future payments too.",
              rename: "Use netWorth.accounts[].account_id for accounts, assets and loans, or plans[].planId for goals and expected expenses from moneyfile accounts --json. Pass a unique name or null to restore the original name. Check previous_name and name, then save with moneyfile apply TOKEN --json.",
              asset: "Use a stable asset name and type (property, vehicle or other). Enter its full fair market value in USD and optionally an asOf date and source note.",
              holding: "Pass account, accountType and kind. Use cash with balance, accountValue with accountValue, or position with symbol and shares or units. Set createAccount:true to require a new name and return account_id. Otherwise reuse the name to update a manual account. Use quantity to change only shares or units.",
              categorize: "Pass a line reference and --category, --scope (name or ID from scopes) or --type income|expense|transfer. Type alone clears the category or confirms a transfer. To create and assign a category together, use --input with new_category containing name and kind (expense or income). Set remember:true with a category and scope to preview an exact payee and account rule for past and future transactions. Defaults to the selected movement's direction (inflow or outflow). Use direction:both to include both signs. Review rule.direction and rule.changed before applying.",
              rule: "Match a payee, account or tag and assign category, scope or both. Direction is inflow (positive account change), outflow (negative) or both (default). Set reapply:true and from_day for history. Use id (rule_id) and enabled:false to stop future matches.",
              transfer: "Pass two whole payment references from matches. Check both accounts and any previous classifications before applying.",
              unmatch: "Pass the transaction_id of a matched transfer. Restore the original payments and prevent future automatic matching.",
              overlap: "Pass the evidence_id from review and decision include to keep a separate payment, or decision duplicate and target with a transaction ID from matches.",
            })[name] ?? "Use --input with a JSON object.",
            output: { status: "preview", base_revision: "integer", token: "string for moneyfile apply",
              ...(["batch","undo"].includes(name) && {impact:"Changed transaction count and all-time totals by scope and category before and after",changed:"Final differences by transaction unless --summary"}) },
          }
        : {}),
      ...(name === "batch" && {commands:batchCommands,example_input:{changes:[
        {command:"category",as:"food",input:{name:"Groceries"}},
        {command:"categorize",ref:"REF",input:{category:"$food",scope:"household"}},
      ]}}),
      ...(name === "batches" && {fields:["limit","offset"],output:{batches:"Use batch_id with undo. undone_at_revision is null until reversed."}}),
      ...(name === "categories" && {fields:["all","limit","offset"],output:{categories:"Active categories by default. --all adds state and merged_into and includes archived and merged IDs."}}),
      ...(name === "category" && {actions:{
        usage:{effect:"read",args:["ID"],fields:["limit","offset"],output:"All-time transaction and line counts, net amount_minor, by_scope, rules and paged lines."},
        rename:{args:["ID"],fields:["name"]},archive:{args:["ID"]},restore:{args:["ID"]},
        merge:{args:["FROM_ID","TO_ID"],fields:["summary"],output:"Source usage, destination totals before and after, rules and changed lines unless --summary."},
      }}),
      ...(name === "apply" && {input:"Pass a token, or use --input FILE or --input - to read a saved JSON preview or token. Use --summary for compact batch or merge results."}),
      ...(name === "backups" ? {
        fields:["directory","keep","include-legacy"],
        input:"Use status, list, set --directory PATH and/or --keep COUNT (1–365 days, 0 turns off daily copies), or reset. Keep five recent safety copies and the first automatic copy on seven active days by default. Manual and pre-upgrade copies never expire. Preview cleanup with prune. Add --include-legacy to check older safety copies against the ledger. Inspect remove and adopt before applying the token.",
        output:{directory:"Backup folder",keep:"Configured daily limit",daily:"Enabled",snapshot_count:"Matching snapshots",total_bytes:"Combined snapshot size",snapshots:"On list, matching files with path, created, kind and bytes",remove:"Files to permanently delete",adopt:"Older snapshots to include in future rotation"},
      } : {}),
      ...(name === "schedule" ? {
        fields:["time","notifications"],input:"daily defaults to 06:00 local time with desktop notifications. Encrypted files need auto-unlock. Use status to inspect or off to stop.",
      } : {}),
      ...(name === "status" ? {
        output: { path: "configured path", protection: "missing, plain or encrypted", remembered: "on, off, changed or unknown",
          schedule:"Local daily sync configuration and last run when enabled",
          sync:"When recorded locally, per-source last_attempt, last_success, status, action and stale (36 hours or no success)" },
      } : {}),
      ...(name === "scopes" ? {
        output: {scopes:"IDs, names and kinds for assignment. All is only for reports.",
          accounts:"Transaction accounts, their default scope IDs and Mercury business names when available."},
      } : {}),
      ...(name === "matches" ? {
        input: "Pass a posted transaction_id to find opposite payments or held evidence_id for possible duplicates.",
        output: {candidates:"Each ref is a possible target for transfer or overlap. Confirm from both records before applying."},
      } : {}),
      ...(name === "rule" || name === "categorize" ? {
        conditions: {
          amount: "Use amount_minor or inclusive min_amount_minor and/or max_amount_minor. Positive integer cents on the whole payment, independent of direction.",
          description: "Match the bank description with description_mode exact (default), starts_with or contains. Literal, case insensitive, ignoring outer whitespace.",
          matching: "All conditions must match. With categorize, set remember:true and use conditions that match the selected payment.",
        },
      } : {}),
      ...(name === "rules" ? {
        output: { rules: "Latest version per rule_id. match_direction is inflow, outflow or both. Equal match_min_amount_minor and match_max_amount_minor specify an exact amount. match_description uses match_description_mode." },
      } : {}),
      ...(name === "context" ? {
        input:"Pass a posted transaction_id and optionally --account for transfers. Choose --match related (default, combines payee, amount and nearby), payee, day, amount (either sign), nearby (prior five minutes) or all. Default 10 rows. Page with --offset and --limit.",
        output:"Earlier posted sides, newest first. seconds_before needs timestamp precision. exact_ratio_bps is target divided by prior times 10000, only for exact integer ratios. Check signs, splits, notes and purpose before drawing conclusions.",
      } : {}),
      ...(name === "transactions" ? {
        fields: commandOptions("transactions"),
        input: "Optional --transaction ID, --account ID or unique name, --from/--to inclusive YYYY-MM-DD, --payee substring, --amount-minor signed cents, --category ID, --status posted|pending|held|review|uncategorized|unmatched|flagged. Defaults to posted and pending. Use --needs-review for flagged payments, --details for personal and merchant details, --limit and --offset to page.",
        output: { transactions: "Account movements with source, status, evidence_id, transaction_id for explain when booked, and classification lines with refs for edits. Matched transfers appear on both accounts.",
          compact: "Use --compact for smaller JSON rows. Keeps account, transaction, note and line references, held evidence IDs and nonempty notes. Omit --compact for original timestamps, evidence IDs and account defaults.",
          note_ref: "Use with note or explain. Each account side keeps its own note and needs_review flag.",
          details: "With --details, source fields such as person, card_last4, cardholder, category, merchant_type, transacted_at, memo and check_number when supplied. Independent of Moneyfile categories and notes. See detail_history in explain.",
          amount_minor: "Signed USD account change in cents. Negative for purchases. Line amounts use the expense sign." },
      } : {}),
      ...(name === "connections" ? {
        input: "Optional provider: robinhood, mercury or simplefin.",
        output: { connections: [{ name: "provider", status: "saved, missing, changed, unknown or mixed",
          moneyfile_access: "read_only", provider_access: "read_only or may_allow_agentic_trading (offline policy)",
          login_count: "local registrations", account_count: "last known count or null", logins: "details for a named provider" }] },
      } : {}),
      ...(name === "disconnect" ? { input: "One of robinhood, mercury or simplefin." } : {}),
      ...(name === "sync" ? {
        input: "On account_choice_required, ask which file account matches each feed. Retry sync PROVIDER --input with a JSON object mapping each source_id to its candidate id or 'new' to keep separate.",
      } : {}),
      ...(name === "statement"
        ? {
            units:
              "Signed USD cents as strings. Optional members contain the primary source transaction id and signed amount_minor.",
          }
        : {}),
      ...(name === "receipt" || name === "loan-payment"
        ? { units: "Signed USD cents as strings in fields ending in _minor." }
        : {}),
      ...(["holding", "plan", "asset"].includes(name)
        ? { units: "Dollar values and fractional quantities are decimal strings. Dates use YYYY-MM-DD." }
        : {}),
      ...(name === "trends" ? {
        fields:["scope","category"],
        defaults: {scope:"household"},
        input: "Use --scope with a scope ID or name from scopes, or all for combined reporting. Use --category with a unique name or ID, or expense or income for uncategorized activity.",
        output: {currency:"USD",book_revision:"integer",today:"Current date in the file’s reporting zone",
          months:"Newest first. Each month has income_minor, spending_minor and net_minor in cents, uncategorized_count, held_count and an explain_ref for the contributing lines.",
          category:"With --category, monthly_average_minor covers up to six past months. Each row gives net amount_minor, transaction_count, positive_count, average_minor for positive payments, held_count for the month, and a filtered explain_ref. The current row includes previous_to_date when available."},
      } : {}),
      ...(["spending", "compare"].includes(name)
        ? {
            defaults: { scope: "household" },
            input: "Use --scope with a scope ID or name from scopes, or all for combined reporting.",
            summary: "Use --summary for totals without account names, payees or transaction details.",
            output: {
              currency: "USD",
              book_revision: "integer",
              ...(name === "spending"
                ? { classified_minor: "net spending in cents",
                    cashflow: "income_minor, spending_minor, net_minor, uncategorized_count and explain_ref. With --group-by category, categories by type including uncategorized amounts.",
                    by_category: "With --group-by category, category ID, name, classified_minor and transaction_count for the scope" }
                : { change_minor: "signed cents or null when an overlapping import awaits review" }),
              explain_ref: "use with explain",
            },
          }
        : {}),
      ...(name === "review"
        ? {
            fields:["scope","group-by","needs-review","limit","offset"],
            input:"Optional YYYY-MM for all posted lines that month. Filter by --scope name or ID and --needs-review for flagged payments. Use --group-by payee or amount to page groups by transaction count.",
            output: { items:"Uncategorized, unmatched or flagged lines with signed cents (expenses positive), note and optional suggestion from prior corrections.",
              groups:"Separate flows and directions. Includes transaction_count, line_count, total_minor, dates, accounts, common amounts or payees and all line refs for explain.",
              held:"Separate file evidence awaiting a decision, filtered by account scope." },
          }
        : {}),
    };
  }
  if (cmd === "schedule") {
    if (args[0]!=="daily" && (flags.time!==undefined || flags.notifications!==undefined))
      throw new Error("Use --time and --notifications with schedule daily.");
    return configureSchedule(path,args[0] ?? "status",flags);
  }
  if (cmd === "status") {
    const status = protectionStatus(path);
    const sync = syncHealth(path);
    const schedule = scheduleStatus(path);
    return {...status,...(sync.length && {sync}),...(schedule.enabled && {schedule})};
  }
  if (cmd === "connections") return listConnections(path, args[0]);
  if (cmd === "open") return openFile(args[0]);
  if (cmd === "restore") return restoreFile(...args);
  if (cmd === "recent") return {paths:recentFiles()};
  if (cmd === "location") return { path: resolve(path) };
  if (cmd === "backup") return saveBackup(path, args[0]);
  if (cmd === "backups") return backups(path,args,flags);
  const usage = cmd === "category" && args[0] === "usage";
  if (edits.has(cmd) && !usage) {
    const input = flags.input ? JSON.parse(flags.input) : {};
    if (cmd === "batch" && Array.isArray(input)) return edit(cmd,args,{changes:input},null,path);
    if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Supply a JSON object.");
    for (const k of ["scope", "category", "type", "direction"]) if (flags[k] != null) input[k] = flags[k];
    return edit(cmd, args, input, null, path);
  }
  if (cmd === "apply" && args[0]?.startsWith("backup-prune-"))
    return pruneBackups(path,args[0].startsWith("backup-prune-legacy-"),args[0]);
  if (cmd === "apply" && args.length === 1) return edit(null, null, null, args[0], path);
  if (cmd === "loan" && args[0] === "estimate") {
    const matches = planningItems(path).filter(
      (r) =>
        r.kind === "loan" && (r.accountId === args[1] || [r.name,r.originalName].some(n=>n?.toLowerCase() === args[1].toLowerCase())),
    );
    if (matches.length !== 1) throw new Error("Select a unique loan ID.");
    const loan = matches[0],
      f = loan.fields;
    const missing = ["originalPrincipal", "rate", "payment"].filter((field) => f[field] == null);
    if (flags["payments-made"] == null) missing.push("paymentsMade");
    if (f.frequency !== "monthly" || f.paymentScope !== "principal and interest")
      missing.push("monthly principal-and-interest payment");
    if (missing.length) return { status: "missing_inputs", missing, account_id: loan.accountId };
    const dollars = (cents) => BigInt(cents) / 100n + "." + String(cents % 100).padStart(2, "0");
    const inputs = {
      originalPrincipal: dollars(f.originalPrincipal),
      annualRate: f.rate,
      monthlyPrincipalAndInterest: dollars(f.payment),
      paymentsMade: Number(flags["payments-made"]),
    };
    const result = monthlyLoanEstimate(inputs);
    return {
      calculator: "fixed_monthly_v1",
      inputs,
      dates: loan.dates,
      assumptions: ["constant rate", "scheduled payments only", "half-up monthly interest"],
      estimated_minor: String(result.balanceCents),
      reported_principal_minor: f.balance == null ? null : String(f.balance),
      currency: "USD",
    };
  }
  if (!usage && !["trends","scopes","matches","batches", "categories", "rules", "explain", "review", "verify", "reconcile", "net-worth", "transactions", "context"].includes(cmd)) return;
  const db = readLedger(path);
  try {
    db.exec("BEGIN");
    if (usage) return categoryUsage(db,args[1],flags);
    if (cmd === "scopes") return scopeDirectory(db);
    if (cmd === "batches") {
      const result = page(db.prepare(`SELECT c.id AS batch_id,c.recorded_at,
        json_extract(c.receipt,'$.operation_count') AS operation_count,
        json_extract(c.receipt,'$.impact.changed_transactions') AS changed_transactions,
        e.change_id AS undone_at_revision FROM changes c
        LEFT JOIN evidence e ON e.kind='batch_undo' AND e.record_key=cast(c.id AS TEXT)
        WHERE c.operation='batch' ORDER BY c.id DESC`).all(),flags);
      return {book_revision:revision(db),batches:result.rows,page:result.page};
    }
    if (cmd === "trends") return trendsFromDatabase(db,resolveScope(db,flags.scope ?? "household",{report:true}).id,
      undefined,{category:flags.category});
    if (cmd === "matches") return {book_revision:revision(db),candidates:possibleMatches(db,args[0])};
    if (cmd === "context") return transactionContext(db,args[0],flags);
    if (cmd === "transactions") return transactions(db, flags);
    if (cmd === "reconcile") {
      if (args[0]) calendarMonth(args[0]);
      return reconcile(db, flags.account, args[0]);
    }
    if (cmd === "net-worth") {
      return netWorth(db, flags["as-of"] ?? reportingToday(db));
    }
    if (cmd === "review") return review(db,args[0],flags);
    if (cmd === "verify") return verify(db);
    if (cmd === "explain") return explain(db, args[0], flags);
    if (cmd === "categories" || cmd === "rules") {
      const sql =
        cmd === "categories"
          ? flags.all ? `SELECT * FROM ${categoryDirectory} WHERE state!='hidden' ORDER BY kind,name,id`
            : `SELECT * FROM ${activeCategories} ORDER BY kind,name,id`
          : "SELECT r.* FROM rule_versions r WHERE version=(SELECT max(version) FROM rule_versions WHERE rule_id=r.rule_id) ORDER BY priority DESC,rule_id";
      const result = page(db.prepare(sql).all(), flags);
      if (cmd === "rules") for (const row of result.rows) {
        row.match_direction ??= "both";
        row.match_description ??= null;
        row.match_description_mode ??= null;
        for (const key of ["match_min_amount_minor","match_max_amount_minor"])
          row[key] = row[key] == null ? null : String(row[key]);
      }
      return { book_revision: revision(db), [cmd]: result.rows, page: result.page };
    }
  } finally {
    db.close();
  }
}
