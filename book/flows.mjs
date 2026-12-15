import {namedAccounts} from "./nicknames.mjs";

// Interpret provider hints consistently for new observations and existing files.
// Generic ACH credits and debits alone are never evidence of a transfer.
export function bankType(kind,type,payee,description) {
  const code = (type ?? "").replace(/[_ -]/g,"").toUpperCase();
  const memo = [payee,description].filter(Boolean).join(" ");
  if (code === "REFUND" || code === "DEBITCARDCREDIT") return "refund";
  if (kind === "credit_card") {
    if (code === "PAYMENT") return "card";
    if (code === "PURCHASE") return null;
    if (/\b(?:payment received|autopay payment|payment -? ?thank you|online payment)\b/i.test(memo)) return "card";
  } else {
    if (code === "CREDITCARDPAYMENT" || /\b(?:credit card payment|card autopay|payment to (?:my )?credit card)\b/i.test(memo)) return "card";
    if (["ROBINHOODTRANSFER","INTERNALTRANSFER","BOOKTRANSFER"].includes(code) ||
        /\b(?:internal transfer|transfer (?:to|from) (?:my )?(?:checking|savings))\b/i.test(memo)) return "bank";
  }
  return /\b(?:refund|returned purchase|purchase return)\b/i.test(memo) ? "refund" : null;
}

// Require corroborating hints from both sides. The same test runs again if
// a bank later revises the date, payment direction or transaction description.
export function transferPair(a,b) {
  if (a.account === b.account || a.amount !== -b.amount || a.hint !== b.hint ||
      Math.abs(Date.parse(a.day)-Date.parse(b.day)) > 3*86400000) return false;
  if (a.hint === "card") return (a.kind === "credit_card") !== (b.kind === "credit_card") &&
    (a.kind === "credit_card" ? a.amount : b.amount)>0;
  return a.hint === "bank" && a.kind !== "credit_card" && b.kind !== "credit_card";
}

export function flowFor({category_id,category_kind,system_role,amount_minor},hint) {
  if (system_role === "transfer_in_transit") return "transfer";
  if (category_id) return category_kind;
  if (hint === "bank" || hint === "card") return "transfer";
  return hint === "refund" || BigInt(amount_minor) > 0n ? "expense" : "income";
}

export const uncategorized = id => !id || id === "expense" || id === "income";

// The register and cash flow report share type inference. Keep the original
// posting and decision references so a split can be traced to its own line.
export function postedLines(db,start="0001-01-01",end="9999-12-31",scope) {
  const lines = db.prepare(`SELECT d.ref,j.transaction_id,j.effective_day AS day,j.payee,
    o.account_id,a.name AS account,a.kind,o.source_type,o.payee AS merchant,o.description AS memo,
    d.description,d.split_mismatch,j.category_id,c.name AS category,c.kind AS category_kind,
    j.scope_id,j.system_role,
    EXISTS (SELECT 1 FROM classification_decisions dc WHERE dc.entry_id=j.entry_id AND dc.line_no=j.line_no
      AND dc.origin='user') AS user_corrected,
    EXISTS (SELECT 1 FROM classification_decisions dc WHERE dc.entry_id=j.entry_id AND dc.line_no=j.line_no
      AND dc.origin='user' AND dc.field='scope' AND j.system_role='transfer_in_transit') AS confirmed_transfer,
    CAST(j.amount_minor AS TEXT) AS amount_minor,
    coalesce(j.scope_id,a.default_scope_id,'household') AS scope
    FROM current_postings j JOIN posting_details d USING(entry_id,line_no)
    JOIN posting_evidence pe USING(entry_id,line_no)
    JOIN current_activity o ON o.evidence_id=pe.evidence_id
    JOIN ${namedAccounts} a ON a.id=o.account_id
    LEFT JOIN categories c ON c.id=j.category_id
    WHERE j.effective_day BETWEEN ? AND ? AND (? IS NULL OR coalesce(j.scope_id,a.default_scope_id,'household')=?)
    ORDER BY j.effective_day DESC,j.transaction_id,j.line_no`).all(start,end,scope ?? null,scope ?? null);
  return lines.map(({kind,source_type,merchant,memo,...line})=>({
    ...line,flow:flowFor(line,bankType(kind,source_type,merchant,memo)),
  }));
}

export function flowEntries(db,start,end,scope) {
  return cashFlowLines(postedLines(db,start,end,scope==="all" ? null : scope));
}

export function cashFlowLines(lines) {
  const entries = [];
  for (const {flow:type,amount_minor,category_id,category,category_kind,scope_id,system_role,confirmed_transfer,...line}
    of lines) {
    if (type === "transfer") continue;
    const unknown = uncategorized(category_id);
    entries.push({...line,type,category_id:unknown ? null : category_id,category:unknown ? "Uncategorized" : category,
      amount_minor:type === "income" ? String(-BigInt(amount_minor)) : amount_minor});
  }
  return entries;
}

export const flowKey = group => group.type+"/"+group.category_id;

// Round once, in cents, including when a net monthly average is negative.
export function averageMinor(amount,count) {
  if (!count) return null;
  const divisor=BigInt(count);
  return String((amount+(amount<0n ? -divisor : divisor)/2n)/divisor);
}

export function summarizeFlows(entries,{averages=false}={}) {
  const totals = {income:0n,expense:0n};
  const groups = new Map(), unknown = new Set();
  for (const line of entries) {
    const key = flowKey(line);
    const group = groups.get(key) ?? {type:line.type,category_id:line.category_id,name:line.category,amount:0n,payments:new Map()};
    const amount = BigInt(line.amount_minor);
    group.payments.set(line.transaction_id,(group.payments.get(line.transaction_id) ?? 0n)+amount);
    if (!line.category_id) unknown.add(line.transaction_id);
    group.amount += amount;
    totals[line.type] += amount;
    groups.set(key,group);
  }
  const categories = [...groups.values()].sort((a,b)=>a.type.localeCompare(b.type) ||
    Number(!a.category_id)-Number(!b.category_id) || (a.amount===b.amount ? a.name.localeCompare(b.name) : a.amount>b.amount ? -1 : 1))
    .map(({payments,amount,...group})=>{
      const row={...group,amount_minor:String(amount),transaction_count:payments.size};
      if (averages) {
        // A split can have multiple lines in one category. Returns reduce
        // net spending but aren't purchases and don't change their average.
        let gross=0n, count=0;
        for (const value of payments.values()) if (value>0n) { gross+=value; count++; }
        row.positive_count=count;
        row.average_minor=averageMinor(gross,count);
      }
      return row;
    });
  return {income_minor:String(totals.income),spending_minor:String(totals.expense),net_minor:String(totals.income-totals.expense),
    uncategorized_count:unknown.size,categories};
}
