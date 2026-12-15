import {dollarsAndCents,hasRecordedValue,worthSummary} from "./accounts.mjs";
import {clean} from "./tui-layout.mjs";

// A manually entered position doesn't imply the user intended to report
// the account's entire position inventory or cash balance.
function gap(account) {
  if (account.missing.includes("balance")) return "Missing balance";
  if (account.missing.some(item => item !== "full position inventory" && item !== "cash balance"))
    return "Missing price";
  return hasRecordedValue(account) ? "" : "No recorded value";
}

// Join the report to the interactive rows by ID. Use the same signed,
// rounded ownership shares that produced known_subtotal_minor.
export function balanceSheet(worth,rows) {
  const summary = worthSummary(worth);
  if (!summary) return {entries:rows};
  const assets = [], debts = [], excluded = [], plans = [];
  const accounts = new Map(worth.accounts.map(account=>[account.account_id,account]));
  let gaps = 0;
  function add(entry,account) {
    const problem = gap(account);
    if (problem) gaps++;
    const known = hasRecordedValue(account);
    const minor = known ? BigInt(account.amount_minor) : null;
    const shared = account.ownership_percent !== 100;
    const full = shared && known ? dollarsAndCents(account.full_amount_minor) : "";
    const share = shared ? account.ownership_percent+"%"+(full ? " of "+full : " share") : "";
    const prices = account.refs.filter(ref=>ref.price_date).map(ref=>ref.price_date).sort();
    let info = entry.info, date = entry.date;
    if (account.method === "principal") info = [info,"Manual principal"].filter(Boolean).join(" · ");
    if (account.method === "statement_plus_activity") info = "Statement + activity";
    if (account.method === "statement") info = "Statement close";
    if (prices.length) {
      info = ["Prices",info].filter(Boolean).join(" · ");
      date = prices[0].slice(0,10);
    } else if (account.method !== "posted" || date === "—") date = account.as_of?.slice(0,10) ?? "—";
    const group = !known || !account.ownership_percent ? excluded :
      minor < 0n || (!minor && entry.row?.plan?.kind==="loan") ? debts : assets;
    group.push({...entry,date,minor,problem,amount:known ? dollarsAndCents(minor) : "—",
      zero:!problem && known && BigInt(account.full_amount_minor)===0n,
      info:[problem,share,info].filter(Boolean).join(" · ")});
  }
  for (const entry of rows) {
    if (entry.row.plan && entry.row.plan.kind !== "loan") { plans.push(entry); continue; }
    const account = accounts.get(entry.id);
    if (account) {
      add(entry,account);
      accounts.delete(entry.id);
    } else excluded.push({...entry,info:"Outside report dates",amount:"—"});
  }
  // A report account can lack an activity register or a manual observation.
  for (const [id,account] of accounts) add({id,name:clean(account.name),date:"—"},account);
  if (worth.transit_included && BigInt(worth.in_transit_minor)) {
    const minor = BigInt(worth.in_transit_minor);
    (minor < 0n ? debts : assets).push({id:"transfer_in_transit",name:"Transfer in transit",
      minor,amount:dollarsAndCents(minor),date:worth.as_of,info:"Between accounts",
      explanation:"A matched transfer has posted to one account. Its other side posts after the report date."});
  }
  const entries = [];
  function group(title,items,included) {
    const section = {title,headings:["Account","Details","","As of"]};
    if (included) section.total = dollarsAndCents(items.reduce((sum,item)=>sum+item.minor,0n));
    for (const item of items) entries.push({...item,section});
  }
  group("Assets",assets,true);
  group("Debts",debts,true);
  group("Not included",excluded,false);
  return {entries:entries.concat(plans),summary:{value:summary.amount ?? "unavailable",gaps}};
}
