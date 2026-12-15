import {accountInventory} from "./accounts.mjs";
import {readLedger} from "./book/store.mjs";
import {money} from "./spending.mjs";
import {syncAll} from "./sync-all.mjs";
import {accountOptions, countText as count} from "./bank-actions.mjs";
import {bankNames} from "./book/bank-access.mjs";
import {sourceNames} from "./book/sync-health.mjs";
import {knownProviders} from "./connections-tui.mjs";
import {accent, actionMenu, layout, muted, reader, strong, warning} from "./tui-layout.mjs";

const names = {...sourceNames,quotes:"Prices"};
const priceSource = source => source === "stocks" || source === "crypto";

function drawProgress(frame, events, elapsed) {
  const {header,line,top,width} = layout(frame,72);
  header("Syncing…",Math.floor(elapsed/60) + ":" + String(elapsed%60).padStart(2,"0"));
  let y = top+3;
  if (!events.size) line(y,"Checking connections…",strong);
  for (const event of events.values()) {
    const {source,status,account,provider,symbol,index,total} = event;
    if (status === "skipped") continue;
    const name = names[source];
    if (status === "complete") {
      line(y++,"✓ " + name + " · " + count(event.count,"account") + " refreshed",strong);
    } else if (status === "failed" || status === "partial") {
      line(y++,"! " + name + " · Needs attention",warning);
    } else {
      line(y++,"› " + name + (index ? "   " + index + " / " + total : ""),accent);
      const detail = source === "quotes"
        ? (provider ? provider + " · " + symbol : "Checking stored prices…")
        : (status === "checking" ? "Checking connection…" : account ?? "Fetching accounts…");
      line(y,detail,strong,2,width-2);
    }
  }
}

function accountChanges(a) {
  return [a.added && a.added+" added",a.updated && a.updated+" updated",
    a.removed && a.removed+" pending removed",a.held_for_review && a.held_for_review+" held for review"]
    .filter(Boolean).join(", ") || "No transaction changes";
}

function resultView(report, {before,inventory,events,connection,connections,addAccounts}) {
  const {banks,quotes,errors} = report;
  const priceOnly = priceSource(connection);
  const needsKey = quotes.some(q => q.action === "prices");
  const refreshed = banks.reduce((n,b) => n+b.accounts.length+(b.brokerage?.length ?? 0),0);
  const lines = [[priceOnly ? names[connection] : refreshed ? count(refreshed,"account")+" refreshed" : "No bank accounts refreshed",strong]];
  for (const bank of banks) {
    lines.push("",[names[bank.source],accent]);
    for (const a of bank.accounts)
      lines.push([a.name + " · " + accountChanges(a),a.held_for_review ? warning : undefined]);
    for (const a of bank.brokerage ?? []) lines.push(a.name + " · " + count(a.positions,"open position"));
    if (bank.missing) lines.push([count(bank.missing,"linked account")+" missing from the response",warning]);
    if (bank.unsupported) lines.push([count(bank.unsupported,"non-USD account")+" skipped",warning]);
    if (bank.available) lines.push([count(bank.available,"account")+" available to add",accent]);
    else if (connection === "simplefin" && !bank.missing && !bank.unsupported)
      lines.push("All accounts are linked.");
  }
  const skipped = knownProviders(inventory).filter(source => events.get(source)?.status === "skipped");
  if (skipped.length) lines.push("",[skipped.map(s=>names[s]).join(", ") + " · Not connected to this file on this computer",warning]);
  for (const error of errors) lines.push("",[(names[error.source] ?? error.source) + " · " + error.message,warning]);

  // A local holding can change value without any bank connection. Keep these
  // estimates separate from the accounts a connector actually refreshed.
  const previous = new Map(before.holdingValues.map(a => [a.name,a.cents]));
  const changed = inventory.holdingValues.filter(a => a.cents != null && previous.has(a.name) && previous.get(a.name) !== a.cents);
  if (changed.length) {
    lines.push("",["Holding values changed",accent]);
    for (const a of changed) {
      const old = previous.get(a.name);
      lines.push(a.name + " · " + (old == null ? "Unpriced" : money(old)) + " → " + money(a.cents));
    }
  }

  if (quotes.length) {
    const counts = [];
    for (const status of ["provider","cached","last known","unavailable"]) {
      const n = quotes.filter(q => q.status === status).length;
      if (n) counts.push(n + " " + (status === "provider" ? "fetched" : status));
    }
    lines.push("",["Prices · " + counts.join(" · "),accent]);
    for (const q of quotes) {
      const label = q.status === "provider" ? "fetched" : q.status;
      const text = [q.symbol,q.price && "$"+q.price,q.source,q.as_of && "as of "+q.as_of,label,q.action === "prices" ? null : q.message];
      lines.push([text.filter(Boolean).join(" · "),q.message ? warning : undefined]);
    }
    if (needsKey) lines.push("",["Set up your stock price API key in Connections → Alpha Vantage.",warning]);
  } else if ((!connection || priceOnly) && !errors.some(e => e.source === "quotes" || priceSource(e.source))) {
    lines.push("",["No holdings to price.",muted]);
  }
  const priceIssue = needsKey ? "stocks" : errors.find(e => priceSource(e.source))?.source;
  const issue = errors.find(e => bankNames.includes(e.source))?.source ?? banks.find(b => b.missing)?.source ??
    priceIssue ?? skipped[0];
  const title = !report.ok || issue ? "Sync needs attention" : !refreshed && !quotes.length ? "Nothing to sync" : "Sync complete";
  const empty = !banks.length && !quotes.length && !errors.length;
  const discovery = banks.find(b => b.available)?.source;
  if (connection && discovery && addAccounts) return reader(title,lines,{
    label:"Add accounts",run(open,frame,back) { back(); addAccounts(); },
  });
  if (!connection && (issue || empty || discovery)) return reader(title,lines,{
    label:"Manage connections",short:"Connections",back:"Back to Home",
    run(open,frame,back) {
      back();
      open(connections(issue ?? discovery));
    },
  });
  return reader(title,lines,{label:connection ? "Back" : "Back to Home"});
}

// Only display account names and quote labels supplied by the connectors.
// A provider is complete once its snapshot has been saved and closed.
export function syncView({path,before,refresh,frame,sync=syncAll,connection,connections,addAccounts}) {
  const events = new Map();
  const started = Date.now();
  const timer = setInterval(() => frame.redraw(),1000);
  let result, selection;
  function onProgress(event) {
    events.set(event.source,event);
    frame.redraw();
  }
  function chooseAccount(account) {
    return new Promise(resolve => {
      const finish = value => {
        selection = undefined;
        resolve(value);
        frame.redraw();
      };
      const choices = accountOptions(account);
      selection = actionMenu({
        title:"Match " + names[account.provider] + " account",
        guide:"↑↓ select   Esc cancel",
        items:() => [...choices.map(c=>({label:c.label,run:()=>finish(c.value)})),
          {label:"Cancel",run:()=>finish()}],
        details:i=>[[account.name + " · " + account.kind.replaceAll("_"," "),strong],
          choices[i]?.label ?? "Cancel this provider's sync.",
          "Link an existing import to keep its history and review overlaps."],
      });
      selection.cancel = () => finish();
      frame.redraw();
    });
  }
  async function start() {
    try {
      readLedger(path).close();
      const report = await sync({path,onProgress,chooseAccount,connection});
      const inventory = accountInventory(path);
      refresh(inventory,report);
      result = resultView(report,{before,inventory,events,connection,connections,addAccounts});
    } catch (error) {
      result = reader("Sync needs attention",[error.message],{label:connection ? "Back" : "Back to Home"});
    } finally {
      clearInterval(timer);
      frame.redraw();
    }
  }
  void start();
  return {
    get busy() { return !result; },
    keys(key,...args) {
      if (!selection && !result) return true;
      if (selection && (key.name === "escape" || key.text === "q")) { selection.cancel(); return true; }
      return (result ?? selection).keys(key,...args);
    },
    view(frame) {
      if (selection) return selection.view(frame);
      if (result) return result.view(frame);
      drawProgress(frame,events,Math.floor((Date.now()-started)/1000));
    },
  };
}
