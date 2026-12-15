import {inScope,resolveScope} from "./book/scopes.mjs";
import { calendarMonth, reportIdentity, safeAdd } from "./book/reports.mjs";
import { ledgerFile, readLedger } from "./book/store.mjs";
import { transactionAccountNames, heldInPeriod } from "./book/coverage.mjs";
import { existsSync } from "node:fs";
import { money, periodEntries } from "./spending.mjs";

export {calendarMonth};

function summarize(entries, scope) {
  let total = 0, reviewDebit = 0, reviewCredit = 0;
  const merchants = new Map();
  const unresolved = [];
  for (const entry of entries) {
    if (entry.label === "review") {
      unresolved.push({payee:entry.payee, cents:entry.cents, ref:entry.ref});
      if (entry.cents > 0) reviewDebit = safeAdd(reviewDebit,entry.cents);
      else reviewCredit = safeAdd(reviewCredit,entry.cents);
    }
    if (!inScope(entry.label,scope)) continue;
    total = safeAdd(total,entry.cents);
    const merchant = merchants.get(entry.payee) ?? {cents:0, refs:[]};
    merchant.cents = safeAdd(merchant.cents,entry.cents);
    merchant.refs.push(entry.ref);
    merchants.set(entry.payee, merchant);
  }
  return {total, reviewDebit, reviewCredit, merchants, unresolved:unresolved.sort((a,b)=>Math.abs(b.cents)-Math.abs(a.cents)).slice(0,3)};
}

export function compareSpending({period, baseline, scope = "household", contract = false}, path = ledgerFile) {
  const now = calendarMonth(period), before = calendarMonth(baseline);
  if (baseline >= period) throw new Error("The baseline month must precede the comparison month.");
  if (!existsSync(path)) throw new Error("Import a transaction file or sync an account first.");
  const db = readLedger(path);
  try {
    db.exec("BEGIN");
    const selected=resolveScope(db,scope,{report:true});
    scope=selected.id;
    const accounts=transactionAccountNames(db);
    const months = [before, now].map(month => {
      const summary = summarize(periodEntries(db, month.start, month.end), scope);
      return {...month,...summary,held:heldInPeriod(db,month)};
    });
    const [a, b] = months;
    // Compare the posted records in the file. A held overlap is a specific
    // unresolved payment that could affect the change.
    const complete = !a.held.length && !b.held.length;
    const delta = safeAdd(b.total,-a.total);
    const minimum = safeAdd(safeAdd(delta,b.reviewCredit),-a.reviewDebit);
    const maximum = safeAdd(safeAdd(delta,b.reviewDebit),-a.reviewCredit);
    const drivers = [];
    for (const payee of new Set([...a.merchants.keys(), ...b.merchants.keys()])) {
      const earlier = a.merchants.get(payee), later = b.merchants.get(payee);
      const change = (later?.cents ?? 0) - (earlier?.cents ?? 0);
      if (change) drivers.push({payee, change, earlier:earlier?.cents ?? 0, later:later?.cents ?? 0, baselineRefs:earlier?.refs ?? [], periodRefs:later?.refs ?? []});
    }
    drivers.sort((x,y) => Math.abs(y.change) - Math.abs(x.change) || x.payee.localeCompare(y.payee, "en-US"));
    const metadata=contract?{...reportIdentity(db,"net_posted_spending",[before,now],scope),
      baseline:{month:before.month,classified_minor:String(a.total)},period:{month:now.month,classified_minor:String(b.total)},
      change_minor:complete?String(delta):null,
      change_range_minor:complete?[String(minimum),String(maximum)]:null}: {};
    return {...metadata,scope,scope_name:selected.name, accounts, months:months.map(({merchants,...m})=>m), complete,
      delta:complete ? delta : null, range:complete ? [minimum,maximum] : null, drivers:complete ? drivers : []};
  } finally { db.close(); }
}

export function comparisonText(report) {
  const lines = [`Posted ${report.scope==="all"?"combined":report.scope_name ?? report.scope} spending in USD, net of refunds. Accounts: ${report.accounts.join(", ")}.`];
  for (const m of report.months) {
    const unknown = [];
    if (m.reviewDebit) unknown.push(money(m.reviewDebit) + " unclassified outflows");
    if (m.reviewCredit) unknown.push(money(Math.abs(m.reviewCredit)) + " unclassified credits");
    lines.push(`${m.month}: ${money(m.total)} classified (after refunds); ${unknown.join(", ") || "no unclassified items"}.`);
    if (m.unresolved.length) lines.push("Largest unclassified: " + m.unresolved.map(r => r.payee + " " + money(r.cents)).join(", ") + ".");
    if (m.held.length) lines.push(m.held.length+" overlapping file records awaiting review.");
  }
  if (!report.complete) return [...lines, "Resolve possible duplicates in Transactions → Overlaps to compare these months."].join("\n");
  const direction = report.delta > 0 ? "increase" : report.delta < 0 ? "decrease" : "change";
  const earlierTotal = report.months[0].total;
  const percent = earlierTotal > 0 ? " (" + (Math.abs(report.delta) * 100 / earlierTotal).toFixed(1) + "%)" : "";
  lines.push(`Classified change: ${money(Math.abs(report.delta))} ${direction}${percent}.`);
  const [low, high] = report.range;
  if (low !== high) {
    lines.push(`Possible change after classifying outstanding items: ${money(low)} to ${money(high)}.`);
    if (low <= 0 && high >= 0) lines.push("Unresolved activity could change the conclusion.");
  }
  for (const d of report.drivers.slice(0,5)) {
    lines.push(`${d.payee}: ${money(d.earlier)} → ${money(d.later)} (${money(d.change)} change).`);
  }
  return lines.join("\n");
}
