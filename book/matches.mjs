import {bankType,transferPair} from "./flows.mjs";
import {linkTransfer} from "./journal.mjs";
import {namedAccounts} from "./nicknames.mjs";

const day = 86400000;

// Only consider current, whole, unheld movements on different accounts.
// In particular, a matched transfer has no posting_details to select here.
function payments(db) {
  return db.prepare(`SELECT l.*,o.posted_day AS day,o.account_delta_minor AS amount,
      a.kind,a.name AS account_name,o.source_type,o.payee,o.description,p.system_role,p.category_id,
      EXISTS(SELECT 1 FROM classification_decisions c WHERE c.entry_id=j.id AND c.origin IN ('user','rule')) AS decided,
      EXISTS(SELECT 1 FROM latest_evidence x WHERE x.kind='transfer_unmatch' AND x.record_key=j.transaction_id) AS dismissed
    FROM current_activity o JOIN activity_links l ON l.account_id=o.account_id AND l.provider_id=o.record_key
    JOIN current_entries j ON j.transaction_id=l.transaction_id JOIN ${namedAccounts} a ON a.id=l.account_id
    JOIN posting_details d ON d.entry_id=j.id AND d.ref=j.transaction_id
    JOIN postings p USING(entry_id,line_no)
    WHERE o.status='posted' AND coalesce(o.import_decision,'include')='include'
      AND d.split_mismatch=0 AND o.account_delta_minor<>0`).all().map(r=>({
      ...r, account:r.account_id, hint:bankType(r.kind,r.source_type,r.payee,r.description), time:Date.parse(r.day),
    }));
}

export function matchTransfers(db,mutation) {
  const byAmount = new Map();
  for (const row of payments(db)) {
    if (row.decided || row.dismissed || !["bank","card"].includes(row.hint)) continue;
    if (!byAmount.has(row.amount)) byAmount.set(row.amount,[]);
    byAmount.get(row.amount).push(row);
  }
  const candidates = a => (byAmount.get(-a.amount) ?? []).filter(b=>transferPair(a,b));
  const matched = [];
  for (const [amount,rows] of byAmount) {
    if (amount >= 0) continue;
    for (const a of rows) {
      const others = candidates(a);
      if (others.length !== 1 || candidates(others[0]).length !== 1) continue;
      matched.push(linkTransfer(db,mutation,[a,others[0]],true).transaction_id);
    }
  }
  return matched;
}

export function possibleMatches(db,ref) {
  if (db.prepare("SELECT 1 FROM open_import_holds WHERE evidence_id=?").get(ref)) {
    return db.prepare(`SELECT p.transaction_id AS ref,p.effective_day AS day,a.name AS account,p.payee,
      CAST(p.amount_minor AS TEXT) AS amount_minor FROM current_activity o JOIN current_postings p
      ON p.account_id=o.account_id AND p.effective_day=o.posted_day AND p.amount_minor=o.account_delta_minor
      JOIN ${namedAccounts} a ON a.id=p.account_id
      WHERE o.evidence_id=? AND (SELECT count(*) FROM activity_links l WHERE l.transaction_id=p.transaction_id)=1
      ORDER BY p.transaction_id`).all(ref);
  }
  const rows = payments(db);
  const a = rows.find(r=>r.transaction_id===ref);
  if (!a) throw new Error("Choose a single posted payment.");
  return rows.filter(b=>a.account_id!==b.account_id && a.amount===-b.amount && Math.abs(a.time-b.time)<=7*day)
    .sort((x,y)=>Math.abs(a.time-x.time)-Math.abs(a.time-y.time))
    .map(b=>({ref:b.transaction_id,day:b.day,account:b.account_name,payee:b.payee || b.description || b.source_type,
      amount_minor:String(b.amount),classified:!!b.decided}));
}
