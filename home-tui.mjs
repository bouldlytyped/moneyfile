import {join} from "node:path";
import {tmpdir} from "node:os";
import {rmSync} from "node:fs";
import {scratchDirectory} from "./book/platform.mjs";
import {scheduleAdvice,scheduleStatus} from "./book/schedule.mjs";
import {healthLabel,syncHealth,sourceNames} from "./book/sync-health.mjs";
import {fileMenu} from "./file-tui.mjs";
import {runApp, widthOf} from "tui";
import {accountList} from "./accounts-tui.mjs";
import {accountInventory} from "./accounts.mjs";
import {syncMenu} from "./schedule-tui.mjs";
import {protectionStatus} from "./book/protection.mjs";
import {connectionState,connectionsView} from "./connections-tui.mjs";
import {spendingView} from "./spending-tui.mjs";
import {syncView} from "./sync-tui.mjs";
import {transactionView} from "./transactions-tui.mjs";
import {accent, activate, browserApp, focus, layout, move, muted, reader, strong, warning, wordmark} from "./tui-layout.mjs";

function agentAccess(path,readStatus,manageAccess,inTerminal) {
  let state;
  try {
    const {protection,remembered} = readStatus(path);
    state = protection === "missing" ? "changed" : protection === "plain" ? "plain" : remembered;
  } catch { state = "unknown"; }
  const title = "Agent access";
  const back = {label:"Back to Settings"};
  if (state === "plain") return reader(title,[
    ["This moneyfile is unencrypted.",strong],
    "Apps with file access can read and edit it. Run moneyfile protect to require a passphrase.",
  ],back);
  if (state !== "on" && state !== "off") return reader(title,[
    [state === "changed" ? "The file at this path changed." : "Could not verify auto-unlock.",warning],
    "Run moneyfile status and confirm the path before changing access.",
    "Use moneyfile forget to remove the saved key or moneyfile remember to save it again.",
  ],back);
  const enabled = state === "on";
  return reader(title,[
    ["Auto-unlock is "+state+" on this computer.",strong],
    "Agents and apps with the file and saved key can read and edit the entire moneyfile.",
    "",
    ...(enabled ? [
      "Turning it off removes the saved key. New sessions will ask for your passphrase. Daily sync can’t run without auto-unlock.",
      "Open sessions and bank connections keep their access.",
    ] : [
      "Enter your passphrase once to save the key on this computer. The file stays encrypted.",
      "You can then set up daily sync under Sync → Automatic sync.",
    ]),
  ],{
    label:enabled ? "Turn off auto-unlock" : "Turn on auto-unlock",
    short:enabled ? "Turn off" : "Turn on",
    run(open,_frame,back) {
      inTerminal(async () => {
        back();
        try { await manageAccess(enabled ? "forget" : "remember"); }
        catch (error) { open(reader(title,[[error.message,warning]],{label:"Back to Settings"})); }
      });
    },
  });
}

export function homeView(inventory, path, help, quit, {sync,readConnections,manage,readPriceKeyStatus,setupPriceKey,inTerminal,readStatus=protectionStatus,manageAccess,manageFile,sample,error}={}) {
  let choice = 0;
  // Keep discoveries in this session. Listing connections never polls a bank.
  const updates = new Map();
  const readBanks = () => sample || !inventory.netWorth ? {} : connectionState(path,inventory,readConnections,updates);
  let banks = readBanks();
  function syncHint() {
    if (sample || !inventory.netWorth) return;
    try {
      const issue = syncHealth(path).find(row=>row.status!=="disconnected" && (row.stale || row.status!=="ok"));
      if (issue) return sourceNames[issue.source]+" · "+healthLabel(issue);
      const schedule = scheduleStatus(path);
      if (scheduleAdvice[schedule.status]) return "Check automatic sync";
      if (schedule.enabled) return "Daily at "+schedule.time;
    } catch { return "Check sync health"; }
  }
  let syncDetail = syncHint();
  function refresh(next=accountInventory(path),report) {
    const selected = menu()[choice][0];
    for (const bank of report?.banks ?? []) updates.set(bank.source,{available:bank.available});
    for (const error of report?.errors ?? []) {
      if (error.action) updates.set(error.source,{action:error.action});
    }
    inventory = next;
    banks = readBanks();
    syncDetail = syncHint();
    choice = Math.max(0,menu().findIndex(([label]) => label === selected));
  }
  const syncScreen = (frame,connection,addAccounts) =>
    syncView({path,before:inventory,refresh,frame,sync,connection,connections,addAccounts});
  function afterAction(name,result,error) {
    if (error?.bankAction) updates.set(name,{action:error.bankAction});
    else if (result?.data.accounts) updates.set(name,{available:result.data.available});
    else if (error?.loginSaved || result?.data.authorized || result?.data.removed) updates.delete(name);
    refresh();
  }
  function connections(preferred) {
    banks = readBanks();
    return connectionsView({state:()=>banks,afterAction,manage,readPriceKeyStatus,setupPriceKey,inTerminal,sync:syncScreen,
      accounts:provider => accountList(inventory,path,provider,refresh)},preferred);
  }
  const guide = () => reader("Command guide",[
    ["Browse",accent],
    "Balances shows how accounts add up to net worth. Enter opens an account or plan. Press n to add a manual account or z to show zero balances.",
    "In an investment account, press Enter for position details or b for the account breakdown. In manual accounts, e edits holdings and z shows closed positions.",
    "Open Transactions for all accounts or select a bank or card in Balances. Tab cycles through Uncategorized, Transfers, Overlaps and Flagged. Shift+Tab goes back.",
    "Press / to find a payee within any tab. Press Enter on a row for details or c to categorize it. Press r on the preview to make a rule.",
    "Press m to match transfers or resolve overlaps. Press u on a matched transfer to unlink it. In transaction details, press n to add a note or flag and h for history.",
    "In Trends, press c to follow a category over time. Enter opens the selected month’s payments for that category.",
    "For the full monthly breakdown, press Enter on a month in Trends. Use ← and → to change months. Press c on a category for its history or Enter for payments. Press s to manage scopes and Tab to switch.",
    "In a bank or card account, press s to change its default scope. In the category editor, use Tab to override it.",
    "Press r to rename an account or plan. Leave the field blank to restore its original name.",
    "Sync runs updates, schedules daily sync and shows sync health.",
    "Connections shows update times and manages banks and prices. Alpha Vantage needs a key for stocks. CoinGecko can fetch crypto prices without one.",
    "Settings manages files, backups and agent access.",
    "Esc goes back one step. Press q to quit.","",
    ["Terminal commands",accent],
    "Run these in your shell. An agent can use the same commands with --json.","",
    ...help.split("\n"),
  ]);
  const imports = () => reader("Import guide",[
    ["Import a statement",accent],
    "Quit with q and run moneyfile import FILE. Choose the account and preview the rows before saving.",
  ],{label:"Back to Home"});
  const ownerTask = task => inTerminal(async () => {
    await task();
    syncDetail = syncHint();
  });
  const settings = () => fileMenu({path,welcome:!inventory.netWorth,error,manageFile,guide,inTerminal:ownerTask,
    access:()=>agentAccess(path,readStatus,manageAccess,ownerTask)});
  if (!inventory.netWorth) return browserApp(settings(),quit);
  function menu() {
    const accounts = inventory.netWorth.accounts.length;
    const entries = [["Balances",accounts || inventory.plans.length ? "Accounts and holdings" : "Add a manual account",
      () => accountList(inventory,path,undefined,refresh),"Accounts & holdings"]];
    if (inventory.transactions?.accounts.length) entries.push(
      ["Transactions","Search all accounts",() => transactionView(path,{refresh})],
      ["Trends","Monthly income and spending",() => spendingView(path,refresh),"Income and spending"],
    );
    else entries.push(["Import guide","Bring in a statement",imports]);
    if (sample) return entries;
    const bankRow = ["Connections",banks.summary,() => connections(),banks.short];
    if (!accounts) entries.unshift(bankRow);
    entries.push(["Sync",syncDetail ?? "Update now or daily",() => syncMenu(path,ownerTask,manageFile,syncScreen),"Check sync health"]);
    if (accounts) entries.push(bankRow);
    entries.push(["Settings","Files, backups and access",settings,"Files and access"]);
    return entries;
  }
  return browserApp({
    keys(key,open) {
      if (key.text === "?") { open(guide()); return true; }
      const entries = menu();
      if (activate(key)) {
        open(entries[choice][2]());
        return true;
      }
      const next = move(choice,key,entries.length,entries.length);
      if (next == null) return false;
      choice = next;
      return true;
    },
    view(frame) {
      const {width,rows,line,select} = layout(frame,68);
      const entries = menu();
      const notice = sample ? "Sample moneyfile · temporary · q to return" :
        !inventory.netWorth.accounts.length ? "No accounts yet. Connect a bank or add one in Balances." : "";
      const title = wordmark(frame,width);
      const step = rows >= 23 ? 2 : 1;
      const height = title.length + (entries.length-1)*step + 2 + Number(!!notice);
      const gap = rows >= height+4 ? 2 : rows >= height+2 ? 1 : 0;
      let y = Math.floor((rows-height-2*gap)/2);
      for (const s of title) line(y++,s,accent);
      if (notice) line(y++,width >= widthOf(notice) ? notice : sample ? "Temporary sample" : "No accounts yet.",muted);
      y += gap;
      const hintAt = width-8;
      entries.forEach(([label,description,,short],i) => {
        const active = i === choice;
        if (active) select(y);
        line(y,label,active ? focus : strong,3);
        const space = hintAt-20;
        if (space >= 20) line(y,short && widthOf(description)>space ? short : description,active ? focus : muted,19,space);
        if (active) line(y,"[Enter]",focus,hintAt);
        y += step;
      });
      line(y-step+1+gap,width >= 30 ? "↑↓ select   ? guide   q quit" : "↑↓ move  ? guide  q quit",muted);
    },
  },quit);
}

async function sampleHome(help) {
  const {createFixture} = await import("./fixtures/test-ledger.mjs");
  const dir = scratchDirectory(tmpdir(),"sample");
  try {
    const path = join(dir,"Example.moneyfile");
    createFixture(path);
    await showHome(path,help,{sample:true});
  } finally { rmSync(dir,{recursive:true,force:true}); }
}

export async function showHome(path,help,{manageBank,setupPriceKey,manageFile,manageAccess,sample=false}) {
  let app, pending, next;
  const inTerminal = task => { pending = task; app.stop(); };
  while (true) {
    let inventory, error;
    try { inventory = accountInventory(path); }
    catch (cause) {
      if (sample) throw cause;
      inventory = {};
      error = cause.message;
    }
    const view = homeView(inventory,path,help,() => app.stop(),{
      inTerminal,sample,error,setupPriceKey,
      manage:(action,provider) => manageBank(action,provider,path),
      manageAccess:command => manageAccess(command,path),
      async manageFile(command,current,source) {
        if (command === "sample") return sampleHome(help);
        const result = await manageFile(command,current,source);
        next = result?.path;
        return result;
      },
    });
    // Keep the stack across owner prompts. A file switch starts a fresh
    // stack so no edit or connection can retain the previous file's state.
    do {
      pending = undefined;
      app = runApp({...view,input:process.stdin,output:process.stdout});
      const code = await app.done();
      if (!pending) return code;
      await pending();
    } while (!next);
    path = next;
    next = undefined;
  }
}
