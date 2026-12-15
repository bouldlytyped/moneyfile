import { transactions } from "./transactions.mjs";
import { page } from "./reports.mjs";

export const contextMatches = ["related","payee","day","amount","nearby","all"];
const instant = s=>typeof s==="string" && /T.*(?:Z|[+-]\d\d:\d\d)$/.test(s) ? Date.parse(s) : NaN;
const weekday = new Intl.DateTimeFormat("en-US",{weekday:"short",timeZone:"UTC"});

// Preserve signs and separate split lines. A matching amount, time or payee
// is evidence for a person to review, never an automatic classification.
export function contextRow(t) {
  const {transaction_id,day,occurred_at,account,payee,description,amount_minor,note,status,lines} = t;
  return {transaction_id,day,weekday:weekday.format(new Date(day+"T00:00:00Z")),occurred_at,
    account,payee,description,amount_minor,note,status,
    lines:lines.map(({category,scope_name,amount_minor,description})=>({category,scope:scope_name,amount_minor,description}))};
}

export function earlierActivity(target,rows,match) {
  if (!contextMatches.includes(match)) throw new Error("Choose a match from "+contextMatches.join(", ")+".");
  const out = [];
  const amount = BigInt(target.amount_minor);
  for (const t of rows) {
    if (t.status!=="posted" || t.transaction_id===target.transaction_id) continue;
    const seconds = (instant(target.occurred_at)-instant(t.occurred_at))/1000;
    if (Number.isFinite(seconds) ? seconds<=0 : t.day>=target.day) continue;
    const previous = BigInt(t.amount_minor);
    const samePayee = t.payee.normalize().trim().toLowerCase()===target.payee.normalize().trim().toLowerCase();
    if (match==="payee" && !samePayee) continue;
    if (match==="day" && t.day!==target.day) continue;
    if (match==="amount" && previous!==amount && previous!==-amount) continue;
    if (match==="nearby" && !(seconds<=300)) continue;
    const row = contextRow(t);
    if (match==="related") {
      row.reasons = [];
      if (samePayee) row.reasons.push("payee");
      if (previous===amount || previous===-amount) row.reasons.push("amount");
      if (seconds<=300) row.reasons.push("nearby");
      if (!row.reasons.length) continue;
    }
    if (Number.isFinite(seconds)) row.seconds_before = seconds;
    if (previous!==0n) {
      row.opposite_amount = previous===-amount;
      const scaled = amount*10000n;
      if (scaled%previous===0n) row.exact_ratio_bps = String(scaled/previous);
    }
    out.push(row);
  }
  return out;
}

export function transactionContext(db,id,flags) {
  const target = transactions(db,{transaction:id,account:flags.account}).transactions;
  if (target.length!==1 || target[0].status!=="posted")
    throw new Error("Choose a posted transaction_id. Use --account to select one side of a transfer.");
  const [row] = target;
  const match = flags.match ?? "related";
  if (!contextMatches.includes(match)) throw new Error("Choose a match from "+contextMatches.join(", ")+".");
  const query = {to:row.day,status:"posted",limit:"1000"};
  if (match==="payee") query.payee = row.payee;
  if (match==="day") query.from = row.day;
  if (match==="nearby") query.from = new Date(Date.parse(row.day)-86400000).toISOString().slice(0,10);
  let offset = 0;
  const history = [];
  do {
    const result = transactions(db,{...query,offset:String(offset)},["related","amount"].includes(match) ? {match,row} : undefined);
    history.push(...earlierActivity(row,result.transactions,match));
    offset = result.page.next_offset;
  } while (offset!==null);
  const window = page(history,{limit:"10",...flags});
  return {contract_version:1,currency:"USD",match,transaction:contextRow(row),history:window.rows,page:window.page};
}
