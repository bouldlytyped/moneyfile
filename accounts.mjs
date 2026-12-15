import { existsSync } from "node:fs";
import { bookCommand } from "./book/commands.mjs";
import { brokerageAccounts, brokerageText } from "./brokerage.mjs";
import { activityInventory, ledgerFile, pacificDay, transactionAccountsText } from "./ledger.mjs";
import { recordedHoldingValues } from "./valuation.mjs";
import { manualAccounts } from "./manual.mjs";
import { planningItems, describePlan } from "./planning.mjs";
import { money } from "./spending.mjs";

export function describe(row) {
  if (row.total_cents != null)
    return `${row.account} (${row.account_type}) · reported account total ${money(row.total_cents)} · as of ${row.day}`;
  const crypto = row.asset.startsWith("crypto/");
  const holding = crypto ? `${row.quantity} ${row.asset.slice("crypto/".length)}` : `${row.quantity} shares ${row.asset}`;
  const value = row.cash_cents === null
    ? `${holding} · total basis ${row.basis_cents === null ? "unknown" : money(row.basis_cents)}`
    : `${money(row.cash_cents)} USD · APY ${row.apy === null ? "unknown" : row.apy + "%"}`;
  const details = [value];
  if (row.nav_per_share != null) details.push("reported NAV $" + row.nav_per_share + "/share" + (row.nav_as_of ? " on "+row.nav_as_of : ""));
  if (row.reported_price != null) details.push("reported price paid $" + row.reported_price + (crypto ? "/unit" : "/share"));
  if (row.reinvest_dividends != null) details.push("dividend reinvestment " + (row.reinvest_dividends ? "on" : "off"));
  return `${row.account} (${row.account_type}) · ${details.join(" · ")} · as of ${row.day}`;
}

export function accountInventory(path = ledgerFile) {
  const worth = existsSync(path) ? bookCommand("net-worth", [], {}, path) : null;
  const day = worth?.as_of ?? pacificDay(new Date());
  const manual = manualAccounts(day,path);
  return {...activityInventory(path),brokerage:brokerageAccounts(path),
    netWorth:worth, manual, holdingValues:recordedHoldingValues(manual,path,day), plans:planningItems(path,day)};
}

export function accountSummary(path = ledgerFile, options) {
  return inventoryText(accountInventory(path), options);
}

function ownedAsset(row) {
  return row.total_cents != null && ["property","vehicle","other asset"].includes(row.account_type.toLowerCase());
}

export function dollarsAndCents(value) {
  const minor = BigInt(value);
  const magnitude = minor < 0n ? -minor : minor;
  const dollars = (magnitude / 100n).toLocaleString("en-US");
  const cents = String(magnitude % 100n).padStart(2,"0");
  return (minor < 0n ? "-$" : "$") + dollars + "." + cents;
}

export function hasRecordedValue(account) {
  // An ownership change also has a reference, but supplies no valuation.
  return account.amount_minor != null &&
    !(account.method === "positions_and_cash" && account.missing.includes("cash balance") &&
      !account.refs.some(ref => ref.price_date));
}

export function worthSummary(worth) {
  if (!worth?.accounts.length) return null;
  const available = worth.accounts.some(hasRecordedValue);
  return {
    amount: available ? dollarsAndCents(worth.known_subtotal_minor) : null,
    missing: worth.accounts.filter(a => a.missing.length),
    older: worth.accounts.filter(a => a.freshness === "older_input"),
    day: worth.as_of,
  };
}

export function worthHeading(worth) {
  const summary = worthSummary(worth);
  if (!summary) return "";
  const {amount,missing:{length:missing},older:{length:older}} = summary;
  if (!amount) return "Net worth unavailable · Missing balances";
  const heading = missing ? "Known subtotal" : "Net worth";
  const notes = [
    missing && (missing + (missing === 1 ? " account incomplete" : " accounts incomplete")),
    older && (older + (older === 1 ? " older value" : " older values")),
    worth.as_of,
  ].filter(Boolean);
  return heading + "   " + amount + "   ·   " + notes.join(" · ");
}

function shareLabel(row) {
  if (!row || row.ownership_percent === 100 || row.ownership_percent == null) return "";
  return row.ownership_percent + "% share " + (row.amount_minor == null ? "—" : money(Number(row.amount_minor)));
}

function inventoryDetails({transactions,brokerage,manual,plans,netWorth}) {
  const synced = transactionAccountsText(transactions);
  const sections = [worthHeading(netWorth)].filter(Boolean);
  const shares = (netWorth?.accounts ?? []).filter(row => shareLabel(row));
  if (shares.length) sections.push(["Ownership", ...shares.map(row => row.name + " · " + shareLabel(row))].join("\n"));
  if (synced) sections.push(synced);
  const holdings = brokerageText(brokerage);
  if (holdings) sections.push(holdings);
  const financial = manual.filter(row => !ownedAsset(row));
  const assets = manual.filter(ownedAsset);
  if (financial.length) sections.push(["Manually reported", ...financial.map(describe)].join("\n"));
  if (assets.length) sections.push(["Property and other assets", ...assets.map(r =>
    r.account + " · " + r.account_type + " · " + money(r.total_cents) + " as of " + r.day)].join("\n"));
  for (const [kind, heading] of [["loan", "Loans"], ["goal", "Savings goals"], ["expected_expense","Expected expenses"]]) {
    const lines = plans.filter(item => item.kind === kind).map(describePlan);
    if (lines.length) sections.push([heading, ...lines].join("\n"));
  }
  return sections.join("\n\n") || "No accounts recorded yet.";
}

function table(title, headings, rows, width) {
  if (!rows.length) return "";
  const sizes = headings.map((label, i) => Math.max(label.length, ...rows.map(row => row[i].length)));
  if (sizes.reduce((sum, size) => sum + size, 0) + (sizes.length - 1) * 2 > width) {
    return [title, ...rows.map(([name, ...fields]) => name + "\n  " +
      fields.map((field, i) => headings[i + 1] + " " + field).join(" · "))].join("\n");
  }
  const line = cells => cells.map((cell, i) => i === 2 ? cell.padStart(sizes[i]) : cell.padEnd(sizes[i]))
    .join("  ").trimEnd();
  return [title, line(headings), line(sizes.map(size => "─".repeat(size))), ...rows.map(line)].join("\n");
}

export function inventorySections(inventory, {includeZero = false, showValuation = true} = {}) {
  const {transactions, brokerage, manual, plans} = inventory;
  const amount = cents => cents == null ? "—" : money(cents);
  const count = (n, label) => n + " " + label + (n === 1 ? "" : "s");
  const sections = [];
  function section(title, headings, rows) {
    if (rows.length) sections.push({title, headings, rows});
  }
  function accounts(title, rows) {
    section(title, ["Account", "Details", "Balance", "As of"], rows);
  }
  const worthById = new Map(inventory.netWorth?.accounts.map(row => [row.account_id,row]));
  const detailsWithShare = (label,id) => !showValuation ? label : [label,shareLabel(worthById.get(id))].filter(Boolean).join(" · ");
  const cashRows = [], cardRows = [], assetRows = [];
  for (const a of transactions?.accounts ?? []) {
    const worth = worthById.get(a.id);
    const scoped = worth && worth.ownership_percent !== 100 && worth.full_amount_minor != null;
    const balance = scoped ? Number(worth.full_amount_minor) : a.balance_cents;
    if (balance === 0 && !includeZero) continue;
    const rows = a.kind === "credit_card" ? cardRows : cashRows;
    const basis = scoped ? worth.method : a.balance_basis;
    const label = basis === "statement" ? "Statement close" : basis === "statement_plus_activity"
      ? "Statement + activity" : count(a.count, "transaction");
    rows.push({activity:a, cells:[a.name, detailsWithShare(label,a.id), amount(balance),
      (scoped && basis === "statement_plus_activity" ? worth.as_of : a.observed_day) ?? "—"]});
  }
  const investments = (brokerage?.accounts ?? []).filter(a => includeZero || a.total_value == null || Number(a.total_value) !== 0).map(a => ({brokerage:a, cells:[
    a.name, detailsWithShare(count(a.positions.length, "position"),a.account_id),
    a.total_value == null ? "—" : Number(a.total_value).toLocaleString("en-US", {style:"currency", currency:"USD"}),
    a.day,
  ]}));
  for (const [name, rows] of Map.groupBy(manual, r => r.account)) {
    const positions = rows.filter(r => r.quantity != null);
    const total = rows.find(r => r.total_cents != null);
    // Cash alone is an account balance only when there are no investment positions.
    const observed = total ?? (positions.length ? undefined : rows.find(r => r.cash_cents != null));
    const priced = inventory.holdingValues?.find(a => a.name === name);
    const balance = observed?.total_cents ?? observed?.cash_cents ?? priced?.cents;
    if (balance === 0 && !includeZero) continue;
    const listed = showValuation ? positions : positions.filter(p=>Number(p.quantity)!==0);
    let description = positions.length ? count(listed.length, "position") : rows[0].account_type;
    if (priced && showValuation) description += priced.missing.length ? " · missing price" : " · priced";
    const target = total && ownedAsset(total) ? assetRows
      : positions.length || !/savings|checking|cash/i.test(rows[0].account_type) ? investments : cashRows;
    target.push({manual:rows,investment:target===investments,cells:[name, detailsWithShare(description,rows[0].account_id), amount(balance),
      observed?.day ?? (priced?.cents != null ? priced.as_of : "—")]});
  }
  accounts("Bank and cash accounts", cashRows);
  accounts("Investments", investments);
  section("Property and other assets", ["Asset", "Type", "Value", "As of"], assetRows);
  accounts("Credit cards", cardRows);
  const loans = plans.filter(p => p.kind === "loan" && (includeZero || p.fields.balance !== 0));
  section("Loans", ["Loan", "Type", "Owed", "As of"], loans.map(p => ({plan:p, cells:[
    p.name, detailsWithShare({mortgage:"Mortgage", auto:"Auto loan"}[p.fields.subtype] ?? "Loan",p.accountId),
    amount(p.fields.balance), p.dates.balance ?? "—",
  ]})));
  for (const [kind, title] of [["goal","Savings goals"],["expected_expense","Expected expenses"]]) {
    const rows = plans.filter(p => p.kind === kind).map(p => ({plan:p, cells:[
      p.name, amount(p.fields.target), amount(p.fields.saved), p.fields.due ?? "—",
    ]}));
    section(title, ["Name", "Target", "Saved", "Due"], rows);
  }
  return sections;
}

export function inventoryText(inventory, {details = false, width = process.stdout.columns ?? 100} = {}) {
  if (details) return inventoryDetails(inventory);
  const {transactions, brokerage, manual, plans} = inventory;
  const summary = inventorySections(inventory).map(({title,headings,rows}) => table(title,headings,rows.map(row=>row.cells),width)).join("\n\n");
  const heading = worthHeading(inventory.netWorth);
  if (summary) return [heading, summary].filter(Boolean).join("\n\n") + "\n\nFull details: moneyfile accounts --details";
  if (transactions?.accounts.length || brokerage?.accounts.length || manual.length || plans.length)
    return [heading, "All recorded balances are zero. See moneyfile accounts --details."].filter(Boolean).join("\n\n");
  return "No accounts recorded yet.";
}
