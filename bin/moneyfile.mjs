#!/usr/bin/env node
import manifest from "../package.json" with {type:"json"};
import { createProtected, protect, recover, rekey, remember, terminalSecret } from "../book/protection.mjs";
import { moveFile } from "../book/files.mjs";
import { loadSelection, pinned, requireUnpinned, selectFile } from "../book/selection.mjs";
import { userPath } from "../book/platform.mjs";
import { forget } from "../book/local-access.mjs";
import { bankNames, withGrantLock } from "../book/bank-access.mjs";
import { bankAction, chooseFileAccount, connectionsText } from "../bank-actions.mjs";
import { createLedger, readLedger } from "../book/store.mjs";
import { transactionText } from "../book/transactions.mjs";
import { bookCommand, ownerCommands } from "../book/commands.mjs";
import { flags, validateFlags, spendingReport, readShorthand } from "../book/cli.mjs";
import { parseArgs } from "node:util";
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { accountInventory, inventoryText } from "../accounts.mjs";
import { runFileImport } from "../file-import.mjs";
import { ledgerFile } from "../ledger.mjs";
import { trendsText } from "../trends-table.mjs";
import { lookupQuotes, quoteSetup, setupQuoteKey, quoteText } from "../quotes.mjs";
import { valuation, valuationText } from "../valuation.mjs";
import { scheduleText } from "../book/schedule.mjs";
import { healthText } from "../book/sync-health.mjs";
import { bridgeReportText } from "../simplefin.mjs";

const help = `Moneyfile — your local financial ledger

  moneyfile                                  Open the interactive home screen
  moneyfile --version                        Show the installed version
  moneyfile FILE.moneyfile                   Open this file for one terminal session
  moneyfile install-finder                   Install the macOS double-click launcher
  moneyfile describe [COMMAND]               Discover agent commands, flags and examples
  moneyfile describe --guide                 Quick reference for agents
  moneyfile init [FILE] [--plain]            Create an encrypted file or opt into plain SQLite
  moneyfile open FILE                        Select an existing moneyfile
  moneyfile recent                           List recently opened moneyfiles
  moneyfile move DESTINATION                 Move or rename the selected file
  moneyfile restore BACKUP DESTINATION       Open a verified working copy of a backup
  moneyfile status                           Check encryption and local access without unlocking
  moneyfile protect                          Encrypt an existing plain moneyfile
  moneyfile remember | forget                Turn auto-unlock on or off for you and local agents
  moneyfile rekey | recover                  Replace keys with your passphrase or recovery key
  moneyfile location                         Show the path to your moneyfile
  moneyfile backup [DESTINATION]             Save a verified snapshot, by default in your backup folder
  moneyfile backups status | list            Show settings or browse snapshots
  moneyfile backups prune [--include-legacy] Preview cleanup of old automatic copies
  moneyfile backups set --directory PATH     Choose a folder on this computer
  moneyfile backups set --keep 7             Keep 7 daily snapshots (1–365, or 0 for off)
  moneyfile backups reset                    Use the default folder and disable daily snapshots
  moneyfile rename ACCOUNT_ID --input JSON    Change or restore an account or plan name
  moneyfile ownership ACCOUNT_ID --input JSON  Set the share included in net worth
  moneyfile asset --input JSON               Preview a dated fair market valuation
  moneyfile net-worth [--as-of YYYY-MM-DD]   Show balances, signed debt and missing values
  moneyfile statement ACCOUNT --input JSON   Preview independent statement evidence
  moneyfile overlap EVIDENCE --input JSON    Resolve a held file record
  moneyfile loan-payment REF --input JSON    Allocate confirmed principal, interest and fees
  moneyfile reconcile [YYYY-MM]              Compare local postings with bank statements
  moneyfile verify                           Check the moneyfile
  moneyfile review [YYYY-MM]                 Filter by --scope NAME or --needs-review and --group-by payee|amount
  moneyfile note REF --input JSON            Preview a note or needs_review flag for a posted payment
  moneyfile categories [--all] | rules       List classifications and their stable IDs
  moneyfile category usage ID                Show payments, totals and rules
  moneyfile category rename ID --input JSON  Preview a new name for the same category
  moneyfile category archive ID              Retire a category from new assignments
  moneyfile category restore ID              Bring an archived category back
  moneyfile category merge FROM_ID TO_ID     Move payments and rules into one category
  moneyfile explain REF                      Show postings, source evidence and revisions
  moneyfile scopes                          List scopes and account defaults
  moneyfile scope [ID] --input JSON         Create or rename a scope
  moneyfile account-scope ID --scope NAME   Preview changing an account default
  moneyfile categorize REF --category ID     Preview a category, --scope or --type correction
  moneyfile category | receipt | plan | holding --input JSON
  moneyfile rule --input JSON [--direction inflow|outflow|both]
  moneyfile matches REF                      Find possible transfer matches
  moneyfile unmatch TRANSACTION_ID           Preview separating a matched transfer
  moneyfile transfer REF REF                 Preview an internal transfer match
  moneyfile batch --input FILE [--summary]   Preview edits together. Use - for stdin
  moneyfile batches                          List applied batches and undo history
  moneyfile undo BATCH_ID                    Preview reversing a batch
  moneyfile apply TOKEN                      Commit a reviewed change
  moneyfile apply --input FILE               Read a saved JSON preview or token. Use - for stdin
  moneyfile loan estimate ID --payments-made N
  moneyfile accounts [--details | --tui]     Show net worth, accounts, other assets and debts
  moneyfile context TRANSACTION_ID           Find earlier activity by --match related|payee|day|amount|nearby|all
  moneyfile transactions [FROM [TO]]         Filter by month or date. Add --details for cardholder and merchant details
  moneyfile import FILE                     Preview a CSV, OFX, QFX or Amex XLSX
  moneyfile simplefin connect               Paste a Bridge setup token and sync selected accounts
  moneyfile simplefin accounts              Add new accounts from SimpleFIN Bridge
  moneyfile login robinhood|mercury         Connect a bank or add another Mercury business
  moneyfile connections [PROVIDER]          Show bank access, login and account counts
  moneyfile disconnect PROVIDER             Stop syncing a bank or Mercury business on this computer
  moneyfile schedule daily [--time HH:MM]   Sync daily in local time, default 06:00. Add --notifications on|off
  moneyfile schedule status | off           Inspect or disable automatic sync for this file
  moneyfile sync [CONNECTION]               Refresh everything, or just robinhood, mercury, simplefin, stocks, or crypto
  moneyfile sync PROVIDER --input JSON      Resolve file account choices returned by sync
  moneyfile spending [YYYY-MM] [--summary]   Show spending by --scope NAME|all or --group-by category
  moneyfile trends [--scope NAME|all]        Show monthly totals or use --category NAME for one category
  moneyfile compare EARLIER LATER [--summary]  Compare two calendar months (YYYY-MM)
  moneyfile value [retirement|roth|all]     Value recorded investments
  moneyfile quotes setup [PROVIDER]         Show setup commands or save a price provider key
  moneyfile quotes SYMBOL...                Look up dated prices

Use --summary for totals without account names, payees or transaction details.
Add --json for machine-readable results. MONEYFILE_LEDGER_PATH overrides the local database.

Import options:
  --account NAME-OR-ID                  Select an existing account
  --kind checking|savings|credit_card   Create a named account if missing
  --scope NAME                          Scope name or ID. Use all for combined reports.
  --spending-sign positive|negative     Purchase sign in a single-amount CSV
  --preview                             Show the plan only
  --apply                               Save the import without a prompt

In a terminal, import asks before saving. With --json or piped input/output,
import previews by default.`;

let terminal;
let json = process.argv.slice(2).includes("--json");
const interactive = () => !json && process.stdin.isTTY && process.stdout.isTTY;
const supportsTui = () => interactive() && process.env.TERM?.toLowerCase() !== "dumb" &&
  typeof process.stdin.setRawMode === "function";
async function ask(title) {
  if (!interactive())
    throw new Error(
      "Selection required. For file imports, supply --account (and --kind for a new account) and --spending-sign for signed CSVs. For SimpleFIN setup, use an interactive terminal.",
    );
  terminal ??= createInterface({ input: process.stdin, output: process.stderr });
  return (await terminal.question(title + " ")).trim();
}
const ui = {
  input: ask,
  secret: label => terminalSecret(label,{allowEmpty:true}),
  message: text => console.error(text),
  async select(title, choices) {
    const menu = choices.map((choice, i) => i + 1 + ". " + choice).join("\n");
    while (true) {
      const answer = await ask(title + "\n" + menu + "\nSelection (Enter to cancel):");
      if (!answer) return;
      if (/^[1-9]\d*$/.test(answer) && choices[Number(answer) - 1]) return choices[Number(answer) - 1];
    }
  },
  async confirm(title, body) {
    return /^y(es)?$/i.test(await ask(title + "\n" + body + "\nContinue? [y/N]"));
  },
};
function output(data, text) {
  console.log(json ? JSON.stringify(data) : text);
}

function bookText(command, result) {
  if (command === "trends") return trendsText(result);
  if (command === "transactions") return transactionText(result);
  const details = (value) => JSON.stringify(value, null, 2);
  if (command === "verify")
    return result.ok
      ? "Moneyfile revision " +
          result.book_revision +
          " passed integrity checks. " +
          result.statement_checks.reconciled +
          " periods reconciled, " +
          result.statement_checks.balance_agrees +
          " with balance agreement only, " +
          result.statement_checks.awaiting_evidence +
          " awaiting evidence. " +
          result.held_for_review +
          " file records held for review."
      : [
          "Verification found discrepancies.",
          ...result.findings.map(details),
          ...result.discrepancies.map(details),
        ].join("\n");
  if (command === "reconcile")
    return (
      result.accounts
        .map((row) => {
          const period = row.start ? row.start + " through " + row.end : (row.period ?? "All periods");
          const delta =
            row.difference_minor == null ? "" : " · difference " + row.difference_minor + " cents";
          return [
            row.account_id,
            period,
            row.status + delta,
            ...(row.missing ?? []).map((id) => "Missing " + id),
            ...(row.unexpected ?? []).map((id) => "Unexpected " + id),
            ...(row.amount_mismatches ?? []).map(
              (r) =>
                r.id + " " + r.statement_minor + " cents on statement, " + r.posted_minor + " cents booked",
            ),
          ].join(" · ");
        })
        .join("\n") || "No transaction accounts recorded."
    );
  if (command === "schedule") return scheduleText(result);
  if (command === "status") {
    const local = { on: "Read and write access remembered", off: "Access not remembered",
      changed: "File changed at a remembered path", unknown: "Cannot verify saved access" };
    return [result.path,result.protection + " · " + local[result.remembered],...(result.sync ?? []).map(healthText),...(result.schedule ? [scheduleText(result.schedule)] : [])].join("\n");
  }
  if (command === "connections") return connectionsText(result.connections);
  if (command === "recent") return result.paths.join("\n") || "No recent moneyfiles.";
  if (command === "open") return "Selected " + result.path;
  if (command === "restore") return "Restored and selected " + result.path + (result.ok ? "" : "\nRun moneyfile verify to review discrepancies.");
  if (command === "location") return result.path;
  if (command === "backups" && result.status!=="preview") {
    const rows = [result.directory,result.daily ? "Daily backups · keep " + result.keep : "Daily backups off"];
    if (result.snapshot_count!=null) rows.push(result.snapshot_count+" snapshots · "+result.total_bytes.toLocaleString()+" bytes");
    if (result.safety_keep) rows.push("Keep the latest "+result.safety_keep+" safety copies and the first automatic copy on "+result.recovery_days+" active days.");
    if (result.snapshots) {
      if (!result.snapshots.length) rows.push("No matching snapshots.");
      for (const item of result.snapshots) rows.push(item.created + " · " + item.kind + " · " + item.path);
    }
    return rows.join("\n");
  }
  if (command === "backup") return "Backup saved to " + result.destination;
  if (command === "describe" && result.commands) return result.guide ?? result.commands.join("\n");
  if (command === "describe")
    return [result.purpose, result.example, result.input, result.example_input && details(result.example_input), result.units].filter(Boolean).join("\n");
  if (result.status === "preview") {
    const { token, status, ...preview } = result;
    if (token.length > 32000)
      return ["Preview",details(preview),"Run the preview with --json > preview.json, review it and run moneyfile apply --input preview.json."].join("\n");
    return ["Preview", details(preview), "To save this change, run", "moneyfile apply " + token].join("\n");
  }
  return details(result);
}

const accessWarning = "Open Moneyfile without retyping your passphrase. Any agent or app with access to this file and its saved key can read and edit the entire ledger across sessions.";

async function ownerCommand(command, args, values, path = ledgerFile, chooseUnlock) {
  if (command === "init" && args.length === 1 && args[0]) {
    requireUnpinned();
    path = userPath(args[0]);
  } else if (command === "move" ? args.length !== 1 || !args[0] : args.length) throw new Error("See moneyfile describe " + command + " for usage.");
  if (command === "init" && values.plain) {
    createLedger(path).close();
    if (!pinned) selectFile(path);
    return output({ path, protection: "plain" }, "Created unencrypted moneyfile at " + path);
  }
  if (!interactive() || !process.stderr.isTTY)
    throw new Error("Run moneyfile " + command + " in your own interactive terminal.");
  console.error("Moneyfile · " + path);
  if (command === "move") {
    requireUnpinned();
    const destination = userPath(args[0]);
    if (!await ui.confirm("Move to " + destination + "?",
        "Finish all jobs first. This removes the original file, its daily schedule, saved auto-unlock key and local bank logins. Reconnect banks and configure backups again at the new path.")) return;
    closeTerminal();
    const result = await moveFile(path,destination);
    console.log("Moved to " + result.path);
    return result;
  }
  if (command === "forget") {
    forget(path);
    return output({}, "Auto-unlock is off. Already open processes and copied keys are unaffected.");
  }
  if (command === "remember") {
    console.error(accessWarning);
    remember(path);
    return output({}, "Auto-unlock is on for you and local agents on this computer.");
  }
  let enroll;
  if (command === "init") {
    const empty = createLedger();
    try { enroll = createProtected(path, empty); }
    finally { empty.close(); }
    if (!pinned) selectFile(path);
  } else if (command === "protect") {
    console.error("Earlier plaintext copies and cloud version history will remain unencrypted.");
    enroll = protect(path);
  } else {
    console.error("This replaces all keys for the active file. Older backups keep their existing keys.");
    enroll = command === "recover" ? recover(path) : rekey(path);
  }
  console.log("Encrypted moneyfile saved at " + path);
  const automatic = chooseUnlock ? await chooseUnlock() :
    await ui.confirm("Turn on auto-unlock for you and local agents?", accessWarning);
  if (automatic) {
    try { enroll(); }
    catch (error) {
      if (!chooseUnlock) throw error;
      // Creation already succeeded. Keep the new file open even if the
      // local credential store couldn't confirm enrollment.
      await ask(error.message+"\nPress Enter to open your new moneyfile.");
      return;
    }
    console.log("Auto-unlock is on for you and local agents on this computer.");
  }
}

function bankCommand(action, provider) {
  if (action === "add") return "login mercury";
  return provider === "simplefin" && action !== "disconnect" ? provider + " " + action : action + " " + provider;
}

// Release readline before the full-screen browser takes the terminal back.
function closeTerminal() {
  terminal?.close();
  terminal = undefined;
}

async function manageBank(action, provider, path = ledgerFile) {
  if (!interactive() || !process.stderr.isTTY)
    throw new Error("Run moneyfile " + bankCommand(action,provider) + " in your own interactive terminal.");
  try {
    return await bankAction(action, provider, path, ui);
  } finally {
    closeTerminal();
  }
}

function setupPriceKey(provider) {
  if (!provider || !interactive() || !process.stderr.isTTY)
    throw new Error("Run moneyfile quotes setup PROVIDER in your own interactive terminal.");
  setupQuoteKey(provider,terminalSecret);
}

// Path prompts run outside raw mode. Release readline before any secret prompt.
async function manageFile(command, path, choice) {
  try {
    if (command === "backups") {
      if (choice === "folder") {
        const directory = await ask("Backup folder for this file (blank cancels):");
        if (directory) return bookCommand("backups",["set"],{directory},path);
        return;
      }
      const keep = await ask("Daily copies to keep (1–365, 0 turns off, Enter for 7):") || "7";
      return bookCommand("backups",["set"],{keep},path);
    }
    if (command === "backup" && choice === "default") return bookCommand("backup",[],{},path);
    if (command === "schedule") {
      const time = await ask("Daily sync time in local 24-hour format (HH:MM, blank cancels):");
      if (!time) return;
      return bookCommand("schedule",["daily"],{time},path);
    }
    if (command === "init") {
      const suggested = !pinned && !choice ? path : undefined;
      const file = pinned ? path : await ask(suggested
        ? "New moneyfile (Enter for " + suggested + "):" : "New moneyfile path (blank cancels):") || suggested;
      if (!file) return;
      closeTerminal();
      const destination = userPath(file);
      const {chooseUnlock} = await import("../file-tui.mjs");
      await ownerCommand("init",[],{},destination,chooseUnlock);
      return {path:destination};
    }
    const source = command === "restore" ? choice || await ask("Backup to restore (blank cancels):") : undefined;
    if (command === "restore" && !source) return;
    const file = choice && command === "open" ? choice : await ask(command === "open"
      ? "Existing moneyfile path (blank cancels):" : "New destination path (blank cancels):");
    if (!file) return;
    closeTerminal();
    if (command === "move") return await ownerCommand(command,[file],{},path);
    return bookCommand(command,source ? [source,file] : [file],{},path);
  } finally { closeTerminal(); }
}

async function main() {
  const { values, positionals } = parseArgs({ options: flags, allowPositionals: true });
  json = Boolean(values.json);
  if (values.version) {
    if (positionals.length || Object.keys(values).some(key=>key!=="version" && key!=="json"))
      throw new Error("Use moneyfile --version on its own or with --json.");
    return output({version:manifest.version},manifest.version);
  }
  const document = positionals.length === 1 && /\.moneyfile$/i.test(positionals[0]) && !values.help;
  if (!document && !values.help && !["help","describe","install-finder"].includes(positionals[0])) loadSelection();
  const canBrowse = supportsTui() && Number(process.versions.node.split(".")[0]) >= 24;
  if (document || (!process.argv.slice(2).length && canBrowse)) {
    if (!canBrowse || Object.keys(values).length)
      throw new Error("Open a .moneyfile on its own in an interactive terminal with Node.js 24 or later.");
    const path = document ? userPath(positionals[0]) : ledgerFile;
    if (document) readLedger(path).close();
    const {showHome} = await import("../home-tui.mjs");
    process.exitCode = await showHome(path,help,{
      manageBank,setupPriceKey,manageFile,manageAccess:(command,path) => ownerCommand(command,[],{},path),
    });
    return;
  }
  if (values.help || positionals[0] === "help" || !positionals.length) return output({ help }, help);
  const [command, ...args] = positionals;
  const step = {command,args,flags:values};
  const normalized = readShorthand(step);
  if (normalized!==step) {
    args.splice(0,args.length,...normalized.args);
    for (const name of Object.keys(values)) delete values[name];
    Object.assign(values,normalized.flags);
  }
  validateFlags(command, args, values);
  if (command === "install-finder") {
    if (args.length) throw new Error("Use moneyfile install-finder without arguments.");
    const {installFinder} = await import("../book/finder.mjs");
    const result = installFinder();
    return output(result,"Installed " + result.path + (result.default_handler
      ? "\nDouble-click a .moneyfile in Finder to open Moneyfile in Terminal."
      : "\nIn Finder, select a .moneyfile, choose Get Info → Open with → Moneyfile, then Change All."));
  }
  if (command === "login" || command === "disconnect" || command === "simplefin") {
    if (args.length !== 1 || (command === "simplefin" && !["connect","accounts"].includes(args[0])))
      throw new Error("See moneyfile --help for usage.");
    const action = command === "simplefin" ? args[0] : command;
    const provider = command === "simplefin" ? command : args[0];
    const result = await manageBank(action, provider);
    const next = result.data.authorized ? " Run moneyfile sync " + provider + " to refresh accounts." : "";
    return output(result.data, result.message + next);
  }
  if (ownerCommands.has(command))
    return ownerCommand(command, args, values);
  if ((command === "batch" || command === "apply") && values.input !== undefined) {
    if (command === "apply" && args.length) throw new Error("Choose a token or --input.");
    const source = values.input;
    const data = source === "-" ? readFileSync(0,"utf8") :
      /^\s*[\[{]/.test(source) ? source : readFileSync(userPath(source),"utf8");
    if (command === "batch") values.input = data;
    else {
      const preview = data.trim().startsWith("{") ? JSON.parse(data) : null;
      const token = preview ? preview.status === "preview" && preview.token : data.trim();
      if (typeof token !== "string" || !token) throw new Error("Supply a saved JSON preview or token.");
      args.push(token);
    }
  }
  const result = bookCommand(command, args, values);
  if (result !== undefined) {
    if (command === "verify" && !result.ok) process.exitCode = 1;
    if (values.summary && (result.batch_id || result.undone_batch_id || result.action === "merge")) {
      delete result.input;
      delete result.changed;
    }
    return output(result, json ? "" : bookText(command, result));
  }
  if (command === "accounts" && !args.length) {
    if (values.tui) {
      if (!supportsTui() || values.details) throw new Error("Run moneyfile accounts --tui on its own in an interactive terminal.");
      if (Number(process.versions.node.split(".")[0]) < 24) throw new Error("The accounts TUI requires Node.js 24 or later.");
      const {showAccounts} = await import("../accounts-tui.mjs");
      process.exitCode = await showAccounts(accountInventory());
      return;
    }
    const inventory = accountInventory();
    return output({ ledgerPath: ledgerFile, ...inventory }, json ? "" : inventoryText(inventory, {details:values.details}));
  }
  if (command === "import" && args.length === 1) {
    if (values.preview && values.apply) throw new Error("Choose --preview or --apply.");
    for (const [key, choices] of Object.entries({
      kind: ["checking", "savings", "credit_card"],
      "spending-sign": ["positive", "negative"],
    }))
      if (values[key] !== undefined && !choices.includes(values[key]))
        throw new Error("Choose --" + key + " " + choices.join("|") + ".");
    if ((values.kind || values.scope) && !values.account)
      throw new Error("Use --account NAME with --kind or --scope.");
    const preview = Boolean(values.preview || (!interactive() && !values.apply));
    const result = await runFileImport(args[0], {
      cwd: process.cwd(),
      ui,
      options: { ...values, preview, sign: values["spending-sign"] },
    });
    if (!result) return output({ status: "cancelled", added: 0 }, "Import cancelled.");
    const { message, ...data } = result;
    return output(data, message);
  }
  if (command === "spending" || command === "compare") {
    const {data, text} = spendingReport(command, args, values, ledgerFile);
    return output(data, text);
  }
  if (
    command === "value" &&
    args.length <= 1 &&
    (!args.length || ["retirement", "roth", "all"].includes(args[0]))
  ) {
    const report = await valuation({ scope: args[0] }, values["as-of"] ? { day: values["as-of"] } : {});
    return output(report, valuationText(report));
  }
  if (command === "quotes" && args.length) {
    if (args[0] === "setup") {
      if (args.length === 1) return output(quoteSetup,
        "Run in your terminal and enter the API key at the hidden prompt.\n" + Object.values(quoteSetup).join("\n"));
      setupPriceKey(args.length === 2 ? args[1] : undefined);
      return output({}, "Price provider key saved on this computer.");
    }
    const quotes = await lookupQuotes(args);
    return output({ quotes }, quoteText(quotes));
  }
  // Fail before accessing connector credentials or aggregating provider errors.
  const chooseAccount = interactive() ? account => chooseFileAccount(ui,account) : undefined;
  let accountChoices;
  if (command === "sync" && values.input !== undefined) {
    accountChoices = JSON.parse(values.input);
    if (!bankNames.includes(args[0]) || !accountChoices || typeof accountChoices !== "object" ||
        Array.isArray(accountChoices) || !Object.keys(accountChoices).length)
      throw new Error("Use sync PROVIDER --input with a JSON object mapping source IDs to file account IDs or 'new'.");
  }
  if (command === "sync") readLedger().close();
  if (command === "sync" && (!args.length || (args.length === 1 && ["stocks","crypto"].includes(args[0])))) {
    const { syncAll, syncAllText } = await import("../sync-all.mjs");
    const report = await syncAll({connection:args[0],chooseAccount});
    if (!report.ok) process.exitCode = 1;
    return output(report, json ? "" : syncAllText(report));
  }
  if (
    command === "sync" &&
    ((args[0] === "robinhood" && args.length === 1) || (args[0] === "mercury" && args.length <= 2))
  ) {
    const { syncText } = await import("../bank-sync.mjs");
    const { refreshBank } = await import("../sync-all.mjs");
    const report = await withGrantLock(() => refreshBank(args[0], args[1], {path:ledgerFile,chooseAccount,accountChoices}));
    return output(report, syncText(report));
  }
  if (command === "sync" && !(args.length === 1 && args[0] === "simplefin"))
    throw new Error("Use moneyfile sync for all connections, or choose robinhood, mercury, simplefin, stocks, or crypto. Mercury also accepts a statement month (YYYY-MM).");
  if (command === "sync" && args.length === 1 && args[0] === "simplefin") {
    const { refreshBridge } = await import("../sync-all.mjs");
    const report = await withGrantLock(() => refreshBridge({path:ledgerFile,chooseAccount,accountChoices}));
    return output(report, bridgeReportText(report));
  }
  throw new Error("Unknown command or invalid arguments. Run moneyfile --help.");
}

try {
  await main();
} catch (error) {
  let message = error.message || String(error);
  if (error.bankAction) message += " Run moneyfile " + bankCommand(error.bankAction,error.provider) + ".";
  console.error(
    json
      ? JSON.stringify({
          error: message,
          ...(error.code === "account_choice_required" && {choices:error.choices}),
          code: ["locked", "missing_ledger", "account_choice_required"].includes(error.code) ? error.code :
            /^(stale_preview|revision_unavailable|invalid_proposal):/.exec(message)?.[1] ?? "command_error",
        })
      : message,
  );
  process.exitCode = 1;
} finally {
  terminal?.close();
}
