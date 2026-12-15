import {bankType,flowFor,uncategorized} from "./flows.mjs";
import { namedAccounts } from "./nicknames.mjs";
import { validDay } from "../manual.mjs";
import { pageWindow } from "./reports.mjs";
import { categoryDirectory, revision, transactionId } from "./store.mjs";
import {emptyNote,transactionNotes} from "./notes.mjs";
import {detailReader} from "./activity-details.mjs";

function accountId(db, value) {
  const matches = db.prepare(`SELECT a.id FROM ${namedAccounts} a JOIN sources s ON s.account_id=a.id
    WHERE s.primary_activity=1 AND (a.id=? OR a.name=? COLLATE NOCASE OR a.original_name=? COLLATE NOCASE)`).all(value, value, value);
  if (matches.some(row => row.id === value)) return value;
  if (matches.length !== 1) throw new Error("Choose a unique transaction account by name or ID from moneyfile accounts --json.");
  return matches[0].id;
}

// Start with one current observation per account side. A receipt can have many
// spending lines and a transfer can have two different account posting dates.
export function transactions(db, flags, context) {
  const account = flags.account == null ? null : accountId(db, flags.account);
  const where = ["o.status IN ('posted','pending')"];
  const args = [];
  const filter = (condition, ...values) => { where.push(condition); args.push(...values); };
  if (flags.transaction) filter("j.transaction_id=?",flags.transaction);
  if (account) filter("o.account_id=?", account);
  if (flags.from != null) filter("o.observed_day>=?", validDay(flags.from));
  if (flags.to != null) filter("o.observed_day<=?", validDay(flags.to));
  // Filter candidates before loading splits and notes. The context report
  // checks chronological order and exact time differences in milliseconds.
  if (context) {
    const {row,match} = context;
    const sameAmount = "o.account_delta_minor IN (CAST(? AS INTEGER),-CAST(? AS INTEGER))";
    const amounts = [row.amount_minor,row.amount_minor];
    if (match==="amount") filter(sameAmount,...amounts);
    else {
      const key = value=>value.normalize().trim().toLowerCase();
      db.function("same_merchant",{deterministic:true},value=>Number(key(value)===key(row.payee)));
      const since = new Date(Date.parse(row.day)-86400000).toISOString().slice(0,10);
      filter("("+sameAmount+" OR o.observed_day>=? OR same_merchant(display_payee))",...amounts,since);
    }
  }
  if (flags.from && flags.to && flags.to < flags.from) throw new Error("End date precedes start date.");
  if (flags.payee != null) {
    const normalize = s => s.normalize("NFC").trim().toLowerCase();
    const query = normalize(flags.payee);
    if (!query) throw new Error("Enter a payee to find.");
    db.function("matches_payee", {deterministic:true}, name => Number(normalize(name).includes(query)));
    where.push("matches_payee(display_payee)");
  }
  if (flags["amount-minor"] != null) {
    const amount = flags["amount-minor"];
    if (!/^-?\d+$/.test(amount) || !Number.isSafeInteger(Number(amount)))
      throw new Error("Use signed integer cents for --amount-minor.");
    filter("o.account_delta_minor=?", Number(amount));
  }
  if (flags.category != null) {
    if (!db.prepare(`SELECT 1 FROM ${categoryDirectory} WHERE id=? AND state IN ('active','archived')`).get(flags.category))
      throw new Error("Unknown category ID.");
    filter("EXISTS (SELECT 1 FROM postings p WHERE p.entry_id=j.id AND p.category_id=?)", flags.category);
  }
  // Count each payment once. A partially categorized split stays in
  // Uncategorized until all its lines have a category.
  const notes = transactionNotes(db);
  const queue = ["uncategorized","unmatched","held","flagged","review"].includes(flags.status);
  const checkFlags = (queue || flags["needs-review"]) && [...notes.values()].some(n=>n.needs_review);
  if (checkFlags) db.function("flagged",{deterministic:true},(account,key)=>
    Number(notes.get(transactionId(account,key))?.needs_review ?? false));
  if (flags["needs-review"]) where.push("is_flagged");
  if (queue) db.function("bank_hint",{deterministic:true},bankType);
  const bucket = `CASE WHEN h.evidence_id IS NOT NULL THEN 'held'
    WHEN EXISTS (SELECT 1 FROM postings p JOIN posting_details d USING(entry_id,line_no)
      WHERE p.entry_id=j.id AND (p.category_id IN ('expense','income') OR
        (p.system_role='unresolved' AND coalesce(bank_hint(a.kind,o.source_type,o.payee,o.description),'') NOT IN ('bank','card')))) THEN 'uncategorized'
    WHEN EXISTS (SELECT 1 FROM postings p JOIN posting_details d USING(entry_id,line_no)
      WHERE p.entry_id=j.id AND p.system_role IN ('transfer_in_transit','unresolved')
      AND NOT EXISTS (SELECT 1 FROM classification_decisions c WHERE c.entry_id=p.entry_id AND c.line_no=p.line_no
        AND c.field='scope' AND c.origin='user' AND p.system_role='transfer_in_transit')) THEN 'unmatched' END`;
  if (!queue) {
    where.push("coalesce(o.import_decision,'include')='include'");
    if (flags.status != null) {
      if (!["posted","pending"].includes(flags.status)) throw new Error("Use --status posted, pending, held, uncategorized, unmatched, flagged or review.");
      filter("o.status=?", flags.status);
    }
  }
  const query = `SELECT ${queue ? bucket+" AS queue," : ""} o.account_id,a.name AS account,a.kind AS account_kind,a.default_scope_id AS default_scope,(SELECT name FROM scopes WHERE id=a.default_scope_id) AS default_scope_name,o.observed_day AS day,o.occurred_at,o.connection_id AS source,
    o.source_type AS type,o.description,o.evidence_id,CAST(o.account_delta_minor AS TEXT) AS amount_minor,
    CASE WHEN h.evidence_id IS NOT NULL THEN 'held' ELSE o.status END AS status,
    h.reason AS hold_reason,j.transaction_id,j.id AS entry_id,j.version,o.source_id,o.record_key,
    ${checkFlags ? "j.id IS NOT NULL AND flagged(o.account_id,o.record_key)" : "0"} AS is_flagged,
    coalesce(nullif(o.payee,''),CASE WHEN j.payee!='Internal transfer' THEN j.payee END,
      nullif(o.description,''),o.source_type,'Unknown payee') AS display_payee
    FROM current_activity o JOIN ${namedAccounts} a ON a.id=o.account_id
    LEFT JOIN activity_links l ON l.account_id=o.account_id AND l.provider_id=o.record_key
    LEFT JOIN current_entries j ON j.transaction_id=l.transaction_id AND o.status='posted'
    LEFT JOIN open_import_holds h ON h.evidence_id=o.evidence_id
    WHERE ${where.join(" AND ")}`;
  let total, counts, selection = "";
  if (queue) {
    counts = {uncategorized:0,unmatched:0,held:0,flagged:0};
    total = 0;
    for (const group of db.prepare("SELECT queue,is_flagged,count(*) AS n FROM ("+query+") GROUP BY queue,is_flagged").all(...args)) {
      if (group.queue || group.is_flagged) total += group.n;
      if (group.is_flagged) counts.flagged += group.n;
      if (group.queue) counts[group.queue] += group.n;
    }
    if (flags.status!=="review") total = counts[flags.status];
    if (flags.status==="review") selection = " AND (queue IS NOT NULL OR is_flagged)";
    else if (flags.status==="flagged") selection = " AND is_flagged";
    else { selection = " AND queue=?"; args.push(flags.status); }
  } else total = db.prepare("SELECT count(*) AS n FROM (" + query + ")").get(...args).n;
  const page = pageWindow(total, flags);
  const rows = db.prepare(query + selection +
      " ORDER BY day DESC,o.occurred_at DESC,o.account_id,o.record_key LIMIT ? OFFSET ?")
    .all(...args, page.limit, page.offset);
  const lines = db.prepare(`SELECT d.ref,d.description,CAST(p.amount_minor AS TEXT) AS amount_minor,
    p.category_id,c.name AS category,c.kind AS category_kind,p.scope_id,(SELECT name FROM scopes WHERE id=p.scope_id) AS scope_name,p.system_role,d.split_mismatch,
    EXISTS (SELECT 1 FROM classification_decisions dc WHERE dc.entry_id=p.entry_id AND dc.line_no=p.line_no
      AND dc.field='scope' AND dc.origin='user' AND p.system_role='transfer_in_transit') AS confirmed_transfer,
    EXISTS (SELECT 1 FROM posting_evidence pe JOIN evidence e ON e.id=pe.evidence_id
      WHERE pe.entry_id=p.entry_id AND pe.line_no=p.line_no AND e.kind='loan_allocation') AS loan_allocation
    FROM postings p JOIN posting_details d USING(entry_id,line_no) LEFT JOIN categories c ON c.id=p.category_id
    WHERE p.entry_id=? ORDER BY p.line_no`);
  const other = db.prepare(`SELECT a.name,a.kind,p.account_id,CAST(p.amount_minor AS TEXT) AS amount_minor
    FROM postings p JOIN ${namedAccounts} a ON a.id=p.account_id
    WHERE p.entry_id=? AND p.account_id<>?`);
  const details = flags.details && detailReader(db);
  return {
    contract_version: 1, book_revision: revision(db), currency: "USD", page,
    ...(counts && {review_counts:counts}),
    transactions: rows.map(({entry_id,display_payee,queue,source_id,record_key,is_flagged,...row}) => {
      const note_ref = entry_id ? transactionId(row.account_id,record_key) : null;
      const movement = {
        ...row, payee: display_payee,note_ref,...(notes.get(note_ref) ?? emptyNote),
        ...(details && {details:details(source_id,record_key,row.account_id,row.source)}),
        lines: entry_id ? lines.all(entry_id).map(line=>({...line,
          flow:flowFor(line,bankType(row.account_kind,row.type,display_payee,row.description)),
        })) : [],
        counterpart: entry_id ? other.get(entry_id, row.account_id) ?? null : null,
      };
      return flags.compact ? compactMovement(movement) : movement;
    }),
  };
}

// Keep the identity of each account side and every editable line. Held
// evidence needs its own ID because there may be no booked transaction.
function compactMovement(row) {
  const {day,account,account_id,payee,amount_minor,status,source,type,transaction_id,note_ref,
    note,needs_review,description,details,counterpart,lines} = row;
  return {
    day,account,account_id,payee,amount_minor,status,source,type,
    ...(transaction_id && {transaction_id,note_ref}),
    ...(status==="held" && {evidence_id:row.evidence_id,hold_reason:row.hold_reason}),
    ...(description && {description}),...(details && {details}),...(note && {note}),needs_review,
    ...(counterpart && {counterpart}),
    lines:lines.map(({ref,amount_minor,category_id,category,scope_id,scope_name,flow,description,
      split_mismatch,confirmed_transfer,loan_allocation,system_role})=>({
      ref,amount_minor,category_id,category,scope_id,scope_name,flow,
      ...(description && {description}),...(system_role && {system_role}),
      ...(split_mismatch && {split_mismatch}),...(confirmed_transfer && {confirmed_transfer}),
      ...(loan_allocation && {loan_allocation}),
    })),
  };
}

export function classification(row) {
  if (row.status === "pending") return "Pending";
  if (row.status === "held") return "Held for review";
  if (row.lines.some(l => l.split_mismatch)) return "Split needs review";
  if (row.lines.length===1 && row.lines[0].flow==="transfer")
    return row.lines[0].confirmed_transfer ? "Transfer" : "Unmatched transfer";
  if (row.counterpart) return row.counterpart.kind === "loan" ? "Loan payment" : "Transfer";
  if (row.lines.length > 1) return "Split · " + row.lines.length + " lines";
  if (row.lines.length && uncategorized(row.lines[0].category_id)) return "Uncategorized";
  return row.lines[0]?.category ?? row.type ?? "Posted";
}

// Account deltas have the same sign for purchases in checking and on a card.
export function signedAmount(minor) {
  const amount = BigInt(minor);
  const abs = amount < 0n ? -amount : amount;
  return (amount < 0n ? "-" : amount > 0n ? "+" : "") + "$" +
    (abs / 100n).toLocaleString("en-US") + "." + String(abs % 100n).padStart(2, "0");
}

export function detailFields(row) {
  const d = row.details ?? {};
  const address = [d.address,d.city_state,d.postal_code,d.country].filter(Boolean).join(", ");
  return [
    ["Person",d.person],["Cardholder",d.cardholder],["Card",d.card_last4 && "•••• "+d.card_last4],
    ["Account",d.account_last4 && "•••• "+d.account_last4],
    ["Payee",d.payee!==row.payee && d.payee],["Merchant",d.merchant],["Alias",d.nickname],
    ["Statement",d.statement_name!==row.payee && d.statement_name],
    ["Description",row.description!==row.payee && row.description!==d.memo && row.description],
    ["Amex text",d.description!==row.payee && d.description!==row.description && d.description],
    ["Memo",d.memo],["Bank note",d.note],
    ["Check",d.check_number],["Reference",d.reference],["Transacted",d.transacted_at ?? d.transaction_date],
    ["Posted",d.posted_at],["Created",d.created_at],["Bank type",d.source_type!==row.type && d.source_type],
    ["Bank status",d.source_status],["Bank category",d.category],["Merchant type",d.merchant_type],["MCC",d.mcc],["SIC",d.sic],
    ["Location",address],["Details",d.extended],["Tracking",d.tracking_number],["Card ID",d.card_id],
    ["Attachments",d.attachment_count?.toString()],
    ["Receipt",d.receipt_compliant==null ? null : d.receipt_compliant ? "Meets policy" : "Does not meet policy"],
    ...(d.annotations ?? []).map(([key,value])=>["Annotation",key+" · "+value]),
  ].filter(([,value])=>value);
}

export function transactionText(report) {
  const {page, transactions} = report;
  if (!transactions.length) return page.total ? "No more transactions." : "No matching transactions.";
  const lines = transactions.flatMap(r => {
    const line = [r.day,r.account,r.payee,signedAmount(r.amount_minor),classification(r),
      r.needs_review && "Needs review",r.note].filter(Boolean).join(" · ");
    const extra = r.details ? detailFields(r).map(([label,value])=>"  "+label+" · "+value) : [];
    return [line,...extra].map(s=>s.replace(/[\p{Cc}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069]/gu," "));
  });
  if (page.next_offset != null) lines.push("More transactions with --offset " + page.next_offset);
  return lines.join("\n");
}
