import {activeScopes,allScopes,inScope,resolveScope} from "./book/scopes.mjs";
import {flowEntries,summarizeFlows} from "./book/flows.mjs";
import {categoryDirectoryForTrends,categoryHistory,resolveTrendCategory} from "./book/category-trends.mjs";
import { namedAccounts } from "./book/nicknames.mjs";
import { calendarMonth, reportIdentity, reportSeries, safeAdd } from "./book/reports.mjs";
import { heldInPeriod } from "./book/coverage.mjs";
import { readLedger, reportingDayFunction } from "./book/store.mjs";
import { existsSync } from "node:fs";
import { lastFileImport, ledgerFile, pacificDay } from "./ledger.mjs";

const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
export const money = (cents) => usd.format(cents / 100);

function load(db, period) {
  const state = db.prepare("SELECT last_sync FROM sync_state").get();
  const asOf = state.last_sync ?? lastFileImport(db);
  if (!asOf) throw new Error("Import a transaction file or sync an account first.");
  if (period) return { ...period, asOf, entries: periodEntries(db, period.start, period.end) };
  const end = state.last_sync
    ? pacificDay(new Date(asOf))
    : db
        .prepare(
          "SELECT max(posted_day) AS day FROM current_activity WHERE status='posted' AND coalesce(import_decision,'include')='include'",
        )
        .get().day;
  const startDate = new Date(end + "T12:00:00Z");
  startDate.setUTCDate(startDate.getUTCDate() - 29);
  const start = startDate.toISOString().slice(0, 10);
  return { start, end, asOf, entries: periodEntries(db, start, end) };
}

// Shared by the rolling overview and calendar comparisons. Monetary values here
// use one convention: an expense is positive and a refund is negative.
export function periodEntries(db, start, end) {
  return db
    .prepare(
      `SELECT d.ref,p.transaction_id AS 'transaction',p.effective_day AS date,a.name AS account,p.payee,
      o.source_type AS type,p.amount_minor AS cents,p.category_id,cat.name AS category_name,
      coalesce(p.scope_id,CASE p.system_role WHEN 'unresolved' THEN 'review' ELSE 'transfer' END) AS label,
      d.receipt_line AS line,d.description,-o.account_delta_minor AS transaction_minor,d.split_mismatch AS mismatch,json_extract(x.payload,'$.details') AS amex,
      EXISTS(SELECT 1 FROM classification_decisions c WHERE c.entry_id=p.entry_id AND c.line_no=p.line_no AND c.origin='user') AS corrected
      FROM current_postings p JOIN posting_details d USING(entry_id,line_no)
      JOIN posting_evidence pe USING(entry_id,line_no) JOIN activity_observations o ON o.evidence_id=pe.evidence_id
      JOIN evidence e ON e.id=o.evidence_id JOIN sources s ON s.id=e.source_id JOIN ${namedAccounts} a ON a.id=s.account_id
      LEFT JOIN latest_evidence x ON x.kind='amex_details' AND x.record_key=p.transaction_id
      LEFT JOIN categories cat ON cat.id=p.category_id
      WHERE p.effective_day BETWEEN ? AND ? AND (cat.kind IS NULL OR cat.kind='expense')
      AND (a.kind='credit_card' OR p.amount_minor>0 OR p.system_role IS NOT 'unresolved' OR d.receipt_line IS NOT NULL OR corrected)
      ORDER BY o.occurred_at DESC,a.id,e.record_key,p.line_no`,
    )
    .all(start, end)
    .map(({ line, description, transaction_minor, mismatch, corrected, amex, ...row }) => ({
      ...row,
      ...(line == null ? {} : { line, description, transaction_total_minor: String(transaction_minor) }),
      ...(amex ? { amex: JSON.parse(amex) } : {}),
      ...(mismatch ? { splitMismatch: true } : {}),
      corrected: Boolean(corrected),
    }));
}

export function readSpending(path = ledgerFile, period, scope = "household") {
  if (!existsSync(path)) throw new Error("Import a transaction file or sync an account first.");
  const db = readLedger(path);
  try {
    db.exec("BEGIN");
    return spendingFromDatabase(db, period, scope);
  } finally {
    db.close();
  }
}

function postedRange(db) {
  return db.prepare(`SELECT substr(min(posted_day),1,7) AS first,substr(max(posted_day),1,7) AS last
    FROM current_activity WHERE status='posted' AND coalesce(import_decision,'include')='include'`).get();
}

export function shiftMonth(month,delta) {
  const date = new Date(month+"-01T00:00:00Z");
  date.setUTCMonth(date.getUTCMonth()+delta);
  if (date.getUTCFullYear()>0 && date.getUTCFullYear()<=9999) return date.toISOString().slice(0,7);
}

// Use file-wide bounds so switching scopes keeps the same calendar rows.
// The terminal may also have browsed to a month outside that range.
export function trendsFromDatabase(db,scope,anchor,{category,includeCategories=category!==undefined}={}) {
  const {first,last}=postedRange(db);
  const today=reportingDayFunction(db)(new Date().toISOString());
  const {reference,...metadata}=reportSeries(db,"cash_flow",scope);
  const from=anchor && (!first || anchor<first) ? anchor : first;
  const to=anchor && (!last || anchor>last) ? anchor : last;
  const months=[];
  if (from) {
    const range={start:calendarMonth(from).start,end:calendarMonth(to).end};
    const byMonth=line=>line.day.slice(0,7);
    const entries=Map.groupBy(flowEntries(db,range.start,range.end,scope),byMonth);
    const held=Map.groupBy(heldInPeriod(db,range),byMonth);
    for (let month=to;month>=from;month=shiftMonth(month,-1)) {
      const period=calendarMonth(month);
      const lines=entries.get(month) ?? [];
      const {categories,...totals}=summarizeFlows(lines,{averages:includeCategories});
      const row={...period,...totals,held_count:held.get(month)?.length ?? 0,explain_ref:reference([period])};
      if (includeCategories) {
        row.categories=categories;
        if (month===today.slice(0,7)) {
          if (lines.some(line=>line.day>today))
            row.categories=summarizeFlows(lines.filter(line=>line.day<=today),{averages:true}).categories;
          if (month>from) {
            const prior=calendarMonth(shiftMonth(month,-1));
            const cutoff=prior.month+today.slice(7);
            const end=cutoff<prior.end ? cutoff : prior.end;
            const before=(entries.get(prior.month) ?? []).filter(line=>line.day<=end);
            row.previous_to_date={end,categories:summarizeFlows(before,{averages:true}).categories};
          }
        }
      }
      months.push(row);
    }
  }
  const report={...metadata,today,months};
  if (includeCategories) Object.assign(report,categoryDirectoryForTrends(months,today,first,last));
  if (category!==undefined) return categoryHistory(report,resolveTrendCategory(db,category),reference);
  return report;
}

function readReport(path,scope,query) {
  const db = readLedger(path);
  try {
    db.exec("BEGIN");
    const scopes=activeScopes(db);
    if (scopes.length>1) scopes.push(allScopes);
    if (!scopes.some(s=>s.id===scope)) scope="household";
    return {...query(db,scope),scopes};
  } finally { db.close(); }
}

export function readTrends(path,month,scope) {
  return readReport(path,scope,(db,id)=>trendsFromDatabase(db,id,month,{includeCategories:true}));
}

export function readMonth(path,month,scope) {
  return readReport(path,scope,(db,scope)=>{
    month ??= postedRange(db).last ?? reportingDayFunction(db)(new Date().toISOString()).slice(0,7);
    const period = calendarMonth(month);
    const entries = flowEntries(db,period.start,period.end,scope);
    return {...period,entries,...summarizeFlows(entries),...reportIdentity(db,"cash_flow",[period],scope),
      held:heldInPeriod(db,period)};
  });
}

export function spendingFromDatabase(db, period, scope) {
  const selected=resolveScope(db,scope,{report:true});
  scope=selected.id;
  const report = load(db, period);
  report.scope_name=selected.name;
  const {explain_ref} = reportIdentity(db,"cash_flow",[{start:report.start,end:report.end}],scope);
  const entries = flowEntries(db,report.start,report.end,scope);
  const payees = new Map();
  for (const line of entries) {
    if (line.type==="expense") addToGroup(payees,line.payee,{transaction:line.transaction_id,cents:Number(line.amount_minor)});
  }
  report.cashflow = {...summarizeFlows(entries),explain_ref,top_payees:rankPayees(payees)};
  report.held = heldInPeriod(db, report);
  Object.assign(
    report,
    reportIdentity(db, "net_posted_spending", [{ start: report.start, end: report.end }], scope),
  );
  return report;
}

function addToGroup(groups, key, entry) {
  const group = groups.get(key) ?? { transactions: new Set(), cents: 0, name: entry.category_name };
  group.transactions.add(entry.transaction ?? entry.ref ?? entry);
  group.cents = safeAdd(group.cents, entry.cents);
  groups.set(key, group);
}

function rankPayees(merchants) {
  return [...merchants].sort((a,b)=>b[1].cents-a[1].cents || a[0].localeCompare(b[0],"en-US")).slice(0,5)
    .map(([name,g])=>({name,cents:g.cents,count:g.transactions.size}));
}

export function spendingTotals(report, groupBy) {
  const totals = { household: 0, business: 0, review: 0 };
  if (report.scope) totals[report.scope]=0;
  const merchants = new Map();
  const categories = new Map();
  const unresolved = [];
  for (const entry of report.entries) {
    if (entry.label === "transfer") continue;
    totals[entry.label] = safeAdd(totals[entry.label] ?? 0, entry.cents);
    if (entry.label === "review") unresolved.push(entry);
    if (inScope(entry.label,report.scope ?? "household")) {
      if (report.scope==="all") totals.all=safeAdd(totals.all,entry.cents);
      addToGroup(merchants, entry.payee, entry);
      if (groupBy === "category") addToGroup(categories, entry.category_id, entry);
    }
  }
  return {
    totalsCents: totals,
    ...(groupBy === "category" && { by_category: [...categories]
      .sort(([a,x],[b,y]) => y.cents - x.cents || x.name.localeCompare(y.name, "en-US") || a.localeCompare(b, "en-US"))
      .map(([category_id, g]) => ({ category_id, name: g.name, classified_minor: String(g.cents),
        transaction_count: g.transactions.size })) }),
    topPayees: rankPayees(merchants),
    needsReview: unresolved.sort((a, b) => Math.abs(b.cents) - Math.abs(a.cents)).slice(0, 3),
  };
}

function categoryLines(categories) {
  const lines = [];
  let previous;
  for (const row of categories) {
    const type = row.type ?? "expense";
    if (type !== previous) lines.push(type === "income" ? "Income" : "Spending");
    previous = type;
    lines.push(`${row.name}  ${money(Number(row.amount_minor ?? row.classified_minor))} · ${row.transaction_count} posted`);
  }
  return lines;
}

export function breakdown(report, summary = spendingTotals(report), {showOther = true} = {}) {
  const { totalsCents: totals, topPayees, needsReview } = summary;
  const scope = report.scope ?? "household";
  const caption = scope==="all" ? "combined" : report.scope_name && report.scope_name.toLowerCase()!==scope ? report.scope_name : scope;
  const other = scope === "household" ? "business" : "household";
  const held = report.held?.length ?? 0;
  const reviewCount = report.entries.filter(e => e.label === "review").length;
  const flow = report.cashflow;
  const notes = [];
  if (!flow && showOther) notes.push(other[0].toUpperCase() + other.slice(1) + "  " + money(totals[other]));
  if (!flow && reviewCount) notes.push(`Uncategorized  ${money(totals.review)} net · ${reviewCount} unresolved`);
  return [
    `Spending activity · ${report.start} through ${report.end}`,
    ...(held ? [`${held} overlapping file row${held === 1 ? "" : "s"} held for review · moneyfile review`] : []),
    ...(flow ? [
      `Income  ${money(Number(flow.income_minor))}   Posted ${caption} spending  ${money(Number(flow.spending_minor))}   Net  ${money(Number(flow.net_minor))}`,
      ...(flow.uncategorized_count ? [flow.uncategorized_count+" uncategorized "+(flow.uncategorized_count===1?"transaction":"transactions")] : []),
    ] : [`Posted ${caption} spending  ${money(totals[scope])}`]),
    ...(notes.length ? [notes.join("   ·   ")] : []),
    ...(summary.by_category ? categoryLines(flow?.categories ?? summary.by_category) : [
      `Largest ${caption} payees (grouped by full payee name)`,
      ...(flow?.top_payees ?? topPayees).map(row => `${row.name}  ${money(row.cents)} · ${row.count} posted`),
    ]),
    ...(flow ? [] : needsReview).map((row) => `Uncategorized · ${row.date} · ${row.payee} · ${money(row.cents)}`),
    `Card payments, transfers and pending charges are outside the ${caption} total.`,
  ].join("\n");
}
