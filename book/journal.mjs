import { bankType, transferPair } from "./flows.mjs";
import {matchesMovement, normalizeMatch, payeeRuleId} from "./rule-conditions.mjs";
import { ensureScope, evidence, localEvidence, stableId, transactionId } from "./store.mjs";

export function defaultLabel(row) {
  const hint = bankType(row.kind,row.type,row.merchant,row.description);
  if (hint === "card" || hint === "bank") return "transfer";
  if (hint === "refund") return row.scope;
  if (row.kind === "credit_card") {
    if (["PURCHASE", "REFUND"].includes(row.type)) return row.scope;
    return row.type === "PAYMENT" ? "transfer" : "review";
  }
  if (["CREDIT_CARD_PAYMENT", "ROBINHOOD_TRANSFER"].includes(row.type)) return "transfer";
  if (row.type === "DEBIT_CARD") return row.scope;
  return "review";
}

function corroboratingFiles(db, tx, account, day, amount) {
  return db.prepare(`SELECT r.evidence_id, e.record_key FROM hold_resolutions r
    JOIN import_holds h USING(evidence_id) JOIN activity_observations o ON o.evidence_id=h.evidence_id
    JOIN latest_evidence e ON e.id=r.evidence_id
    WHERE r.decision='duplicate' AND r.transaction_id=? AND h.account_id=?
    AND o.posted_day=? AND o.account_delta_minor=?`).all(tx, account, day, amount);
}

export function seal(db, mutation, tx, reason, payee, postings) {
  db.prepare("INSERT OR IGNORE INTO transactions VALUES (?)").run(tx);
  const version = db
    .prepare("SELECT coalesce(max(version),0)+1 AS n FROM journal_entries WHERE transaction_id=?")
    .get(tx).n;
  const entry = stableId("entry", tx, version);
  const insert = db.prepare("INSERT INTO postings VALUES (?,?,?,?,?,?,?,?)");
  for (const [i, p] of postings.entries()) {
    const n = i + 1;
    ensureScope(db, p.scope);
    insert.run(
      entry,
      n,
      p.day,
      p.amount,
      p.account ?? null,
      p.category ?? null,
      p.role ?? null,
      p.scope ?? null,
    );
    const supporting = p.account
      ? (p.files ?? corroboratingFiles(db, tx, p.account, p.day, p.amount)).map(r => r.evidence_id)
      : [];
    for (const id of new Set([...(p.evidence ?? [reason]), ...supporting]))
      db.prepare("INSERT INTO posting_evidence VALUES (?,?,?)").run(entry, n, id);
    for (const d of p.decisions ?? [])
      db.prepare("INSERT INTO classification_decisions VALUES (?,?,?,?,?,?)").run(
        entry,
        n,
        d.field,
        d.origin,
        d.evidence,
        d.rule ?? null,
      );
    if (p.ref)
      db.prepare("INSERT INTO posting_details VALUES (?,?,?,?,?,?)").run(
        entry,
        n,
        p.ref,
        p.line ?? null,
        p.description ?? null,
        Number(Boolean(p.mismatch)),
      );
  }
  db.prepare("INSERT INTO journal_entries VALUES (?,?,?,?,?,?,?)").run(
    entry,
    tx,
    version,
    mutation.id,
    reason,
    payee,
    postings.length ? "booked" : "void",
  );
  return entry;
}

function latestActivity(db, account, key) {
  return db
    .prepare(
      `SELECT e.*,s.account_id,a.kind AS account_kind,a.default_scope_id AS scope
    FROM latest_evidence e JOIN sources s ON s.id=e.source_id JOIN accounts a ON a.id=s.account_id
    WHERE s.account_id=? AND e.kind='activity' AND e.record_key=?`,
    )
    .get(account, key);
}

function userDecision(db, kind, key) {
  const row = db
    .prepare("SELECT id,payload FROM latest_evidence WHERE kind=? AND record_key=?")
    .get(kind, key);
  if (!row) return;
  const payload = JSON.parse(row.payload);
  if (!payload.retracted) return { id: row.id, ...payload };
}

// After explicit duplicate confirmation the original file's decisions still
// explain this purchase. A later bank correction may break the link, so keep
// the assertions on their original record rather than copying them.
function spendingDecision(db, account, key, line, fileKey) {
  const kind = line == null ? "spending_label" : "line_label";
  const decision = userDecision(db, kind, transactionId(account, key, line));
  if (fileKey == null) return decision;
  const previous = userDecision(db, kind, transactionId(account, fileKey, line));
  if (!previous) return decision;
  if (!decision) return previous;
  return {
    ...decision,
    label: decision.label ?? previous.label,
    category_id: decision.category_id ?? previous.category_id,
    scopeEvidence: decision.label ? decision.id : previous.id,
    categoryEvidence: decision.category_id ? decision.id : previous.id,
  };
}
export function rememberLabel(db, mutation, account, key, label, line = null, category) {
  const ref = transactionId(account, key, line);
  const previous = userDecision(db, line == null ? "spending_label" : "line_label", ref);
  return localEvidence(db, mutation, line == null ? "spending_label" : "line_label", ref, {
    account_id: account,
    provider_id: key,
    line_no: line,
    label: label ?? previous?.label ?? null,
    category_id: category ?? previous?.category_id ?? null,
  });
}

function applicableRules(db, row, details, mutationId, tx, reason) {
  const tags = (details?.annotations ?? []).flat();
  // Freeze the original rule set. A retrospective edit opts this transaction
  // into just that rule version, including on later corrections and resyncs.
  // Older V1 edits opted into every rule through the edit's revision.
  return db
    .prepare(
      `WITH history AS (
      SELECT j.change_id, j.reason_id, e.kind, e.payload FROM journal_entries j
      JOIN evidence e ON e.id=j.reason_id WHERE j.transaction_id=?
    ), eligible AS (
      SELECT r.*, row_number() OVER (PARTITION BY r.rule_id ORDER BY r.version DESC) AS rank
      FROM rule_versions r JOIN evidence e ON e.id=r.evidence_id
      WHERE NOT EXISTS (SELECT 1 FROM evidence u WHERE u.kind='batch_undo' AND u.record_key=cast(e.change_id AS TEXT))
      AND (e.change_id <= (SELECT coalesce(
        max(CASE WHEN kind='rule' AND json_extract(payload,'$.reapply_mode') IS NULL THEN change_id END),
        min(change_id), ?) FROM history)
      OR r.evidence_id=? OR r.evidence_id IN (SELECT reason_id FROM history WHERE kind='rule'))
    )
    SELECT * FROM eligible r WHERE rank=1
    AND r.enabled AND r.from_day<=? AND (r.match_account_id IS NULL OR r.match_account_id=?)
    AND (r.match_source_id IS NULL OR r.match_source_id=?) AND (r.match_payee IS NULL OR r.match_payee=?)
    ORDER BY r.priority DESC,r.id`,
    )
    .all(
      tx,
      mutationId,
      reason,
      row.day,
      row.account,
      row.source,
      normalizeMatch(row.payee),
    )
    .filter((r) => matchesMovement(r, row.accountDelta, row.description) &&
      (r.match_source_tag == null || tags.includes(r.match_source_tag)));
}

function appliedRule(rules, field) {
  const matching = rules.filter((r) => r[field] != null);
  if (!matching.length) return {};
  const first = matching[0];
  const conflict = matching.some((r) => r.priority === first.priority && r[field] !== first[field]);
  return conflict
    ? { conflict: true }
    : { value: first[field], decision: { origin: "rule", rule: first.id, evidence: first.evidence_id } };
}

// Use the account's effective posting date on each side, including transfers
// clearing across statement months. Never invent the destination or amount.
function transferLegs(db, links) {
  return links.map((link) => {
    const record = latestActivity(db, link.account_id, link.provider_id);
    const row = JSON.parse(record.payload);
    const amount = record.account_kind === "credit_card" ? -row.amount_cents : row.amount_cents;
    const excluded = db.prepare("SELECT 1 FROM current_activity WHERE evidence_id=? AND import_decision IN ('hold','duplicate')").get(record.id);
    return { account: link.account_id, kind:record.account_kind, day: row.day, status: excluded ? "HELD" : row.status, amount, evidence: [record.id],
      hint:bankType(record.account_kind,row.type,row.merchant,row.description) };
  });
}
function balancedTransfer(legs) {
  return (
    legs.length === 2 &&
    legs.every((l) => l.status === "POSTED" && l.amount !== 0) &&
    legs[0].amount === -legs[1].amount
  );
}
function bookTransfer(db, mutation, tx, reason, legs) {
  const postings = [...legs];
  if (legs[0].day !== legs[1].day)
    for (const l of legs)
      postings.push({
        day: l.day,
        role: "transfer_in_transit",
        amount: -l.amount,
        evidence: l.evidence,
      });
  seal(db, mutation, tx, reason, "Internal transfer", postings);
}
export function linkTransfer(db, m, sides, automatic=false) {
  if (sides.length !== 2 || sides[0].account_id === sides[1].account_id)
    throw new Error("Choose postings from two different accounts.");
  const legs = transferLegs(db, sides);
  if (!balancedTransfer(legs)) throw new Error("Transfer amounts differ or a side is unposted.");
  const tx = sides[0].transaction_id;
  const reason = localEvidence(db, m, "transfer_match", tx, {
    transactions: sides.map((s) => s.transaction_id), automatic, change:m.id,
  });
  bookTransfer(db, m, tx, reason.id, legs);
  seal(db, m, sides[1].transaction_id, reason.id, "Merged transfer", []);
  db.prepare("UPDATE activity_links SET transaction_id=? WHERE transaction_id=?").run(
    tx,
    sides[1].transaction_id,
  );
  for (const leg of legs)
    db.prepare("INSERT INTO activity_decisions VALUES (?,?,NULL,?,'link',?,?)").run(
      stableId("link", reason.id, leg.account),
      leg.evidence[0],
      tx,
      reason.id,
      m.id,
    );
  return { transaction_id: tx, linked: sides.map((s) => s.provider_id) };
}

export function separate(db, mutation, members, reason) {
  for (const member of members)
    db.prepare("UPDATE activity_links SET transaction_id=? WHERE account_id=? AND provider_id=?").run(
      transactionId(member.account_id, member.provider_id),member.account_id,member.provider_id);
  for (const member of members)
    rebuildActivity(db, mutation, member.account_id, member.provider_id, reason);
}

export function unmatchTransfer(db,mutation,tx) {
  const members = db.prepare("SELECT * FROM activity_links WHERE transaction_id=?").all(tx);
  if (members.length !== 2) throw new Error("Choose a matched transfer.");
  const transactions = members.map(l=>transactionId(l.account_id,l.provider_id));
  const reasons = transactions.map(id=>localEvidence(db,mutation,"transfer_unmatch",id,{transactions,change:mutation.id}));
  separate(db,mutation,members,reasons[0].id);
  return {transactions};
}

export function rebuildActivity(db, mutation, account, key, reason) {
  const record = latestActivity(db, account, key);
  if (!record) throw new Error("Missing source activity.");
  const tx = transactionId(account, key);
  const row = JSON.parse(record.payload);
  const link = db
    .prepare("SELECT transaction_id FROM activity_links WHERE account_id=? AND provider_id=?")
    .get(account, key);
  if (link) {
    const members = db
      .prepare("SELECT * FROM activity_links WHERE transaction_id=? ORDER BY account_id")
      .all(link.transaction_id);
    if (members.length === 2) {
      const legs = transferLegs(db, members);
      const auto = userDecision(db,"transfer_match",link.transaction_id)?.automatic;
      const supported = !auto || transferPair(...legs);
      if (balancedTransfer(legs) && supported) return bookTransfer(db, mutation, link.transaction_id, reason, legs);
      // A source correction can invalidate a previously matched pair.
      separate(db,mutation,members,reason);
      return;
    }
  }
  const current = db.prepare("SELECT * FROM current_entries WHERE transaction_id=?").get(tx);
  const held = db
    .prepare(
      `SELECT 1 FROM import_holds h LEFT JOIN hold_resolutions r USING(evidence_id)
    WHERE h.evidence_id=? AND coalesce(r.decision,'hold')<>'include'`,
    )
    .get(record.id);
  if (held || row.status !== "POSTED" || row.amount_cents === 0) {
    if (current) seal(db, mutation, tx, reason, current.payee, []);
    return;
  }
  const details = db
    .prepare("SELECT id,payload FROM latest_evidence WHERE kind='amex_details' AND record_key=?")
    .get(tx);
  const amex = details && JSON.parse(details.payload).details;
  const payee = row.merchant || amex?.description || row.description || row.type;
  const amount = record.account_kind === "credit_card" ? row.amount_cents : -row.amount_cents;
  const files = corroboratingFiles(db, tx, account, row.day, -amount);
  const fileKey = files.length === 1 ? files[0].record_key : null;
  const original = fileKey && transactionId(account, fileKey);
  const whole = spendingDecision(db, account, key, null, fileKey);
  const ownReceipt = userDecision(db, "receipt", tx);
  const ownLoan = userDecision(db, "loan_allocation", tx);
  const useOriginal = original && !ownReceipt && !ownLoan;
  const lines = db
    .prepare(
      `SELECT r.*,e.record_key FROM receipt_lines r JOIN latest_evidence e ON e.id=r.evidence_id
    JOIN latest_evidence p ON p.id=r.receipt_id WHERE p.kind='receipt' AND p.record_key=? ORDER BY r.line_no`,
    )
    .all(useOriginal ? original : tx);
  const annotated = lines.map((l) => ({
    ...l,
    decision: spendingDecision(db, account, key, l.line_no, useOriginal ? fileKey : null),
  }));
  const allocated = annotated.some((l) => l.decision);
  const loan = ownLoan ?? (useOriginal && userDecision(db, "loan_allocation", original));
  const loanTotal = loan && loan.principal + loan.interest + loan.fee;
  const mismatch = loan
    ? amount !== loanTotal
    : allocated && annotated.reduce((n, l) => n + BigInt(l.amount_minor), 0n) !== BigInt(amount);
  const pieces =
    loan && !mismatch
      ? [
          {
            amount: loan.interest,
            label: loan.scope,
            category: "loan_interest",
            evidence: loan.id,
            line: 1,
            description: "Loan interest",
          },
          {
            amount: loan.fee,
            label: loan.scope,
            category: "loan_fees",
            evidence: loan.id,
            line: 2,
            description: "Loan fees",
          },
        ]
      : allocated && !mismatch
        ? annotated.map((l) => ({
            amount: l.amount_minor,
            line: l.line_no,
            description: l.description,
            evidence: l.evidence_id,
            decision: l.decision,
            label: l.decision?.label ?? "review",
          }))
        : [
            {
              amount,
              decision: mismatch ? null : whole,
              label: mismatch
                ? "review"
                : (whole?.label ??
                  defaultLabel({ ...row, kind: record.account_kind, scope: record.scope })),
            },
          ];
  const postings = [{ day: row.day, amount: -amount, account, evidence: [record.id], files }];
  if (loan && !mismatch && loan.principal)
    postings.push({ day: row.day, amount: loan.principal, account: loan.loan_id, evidence: [loan.id] });
  // Whole-transaction choices must never be copied to individual receipt
  // lines or to the components of an allocated loan payment.
  const rules = applicableRules(
    db,
    { account, source: record.source_id, payee, day: row.day, accountDelta: -amount, description:row.description },
    amex,
    mutation.id,
    tx,
    reason,
  ).filter(rule => !(allocated || loan) || rule.rule_id !== payeeRuleId(account, payee, rule));
  for (const p of pieces.filter((p) => p.amount !== 0)) {
    let label = p.label;
    const categoryRule = appliedRule(rules, "category_id"),
      scopeRule = appliedRule(rules, "scope_id");
    let category = p.category ?? p.decision?.category_id;
    const decisions = [];
    if (!mismatch && label !== "transfer") {
      category ??= categoryRule.value;
      if (!p.decision?.label && scopeRule.value) label = scopeRule.value;
      if (category && label === "review" && !p.decision?.label) label = record.scope;
      if ((!p.decision?.label && scopeRule.conflict) || (!p.decision?.category_id && categoryRule.conflict)) {
        if (mutation.rejectRuleConflicts) throw new Error("Conflicting rules for transaction " + tx + ".");
        label = "review";
      }
    }
    if (label && label!=="transfer" && label!=="review") {
      // A scope alone says nothing about direction. Preserve refunds as
      // expense credits when assigning the account's default category.
      const hint = bankType(record.account_kind,row.type,row.merchant,row.description);
      category ??= p.amount < 0 && hint !== "refund" && row.type !== "DEBIT_CARD" ? "income" : "expense";
      decisions.push({
        field: "category",
        ...(p.decision?.category_id
          ? { origin: "user", evidence: p.decision.categoryEvidence ?? p.decision.id }
          : (categoryRule.decision ?? { origin: "adapter", evidence: record.id })),
      });
    } else category = null;
    decisions.push({
      field: "scope",
      ...(p.decision?.label
        ? { origin: "user", evidence: p.decision.scopeEvidence ?? p.decision.id }
        : (scopeRule.decision ?? { origin: "adapter", evidence: record.id })),
    });
    const merge = category && category!=="expense" && category!=="income" && db.prepare(
      `SELECT id,json_extract(payload,'$.merged_into') AS target FROM latest_evidence
       WHERE kind='category_visibility' AND record_key=? AND json_extract(payload,'$.merged_into') IS NOT NULL`
    ).get(category);
    postings.push({
      day: row.day,
      amount: p.amount,
      category: merge?.target ?? category,
      scope: category ? label : null,
      role: category ? null : label === "transfer" ? "transfer_in_transit" : "unresolved",
      ref: transactionId(account, key, p.line),
      line: p.line,
      description: p.description,
      mismatch,
      decisions,
      evidence: [record.id, details?.id, p.evidence, p.decision?.id, merge?.id,
        p.decision?.scopeEvidence, p.decision?.categoryEvidence].filter(Boolean),
    });
  }
  const entry = seal(db, mutation, tx, reason, payee, postings);
  db.prepare("INSERT OR IGNORE INTO activity_links VALUES (?,?,?)").run(account, key, tx);
  db.prepare("INSERT INTO activity_decisions VALUES (?,?,NULL,?,'book',?,?)").run(
    stableId("decision", entry),
    record.id,
    tx,
    reason,
    mutation.id,
  );
}

export function recordActivity(db, mutation, stream, account, key, row, holdReason) {
  const observed = evidence(db, mutation, stream, "activity", key, row);
  if (!observed.added) return "same";
  const kind = db.prepare("SELECT kind FROM accounts WHERE id=?").get(account).kind;
  const delta = kind === "credit_card" ? -row.amount_cents : row.amount_cents;
  const status = row.status === "POSTED" ? "posted" : row.status === "PENDING" ? "pending" : "withdrawn";
  db.prepare("INSERT INTO activity_observations VALUES (?,?,?,?,?,?,?,?)").run(
    observed.id,
    status,
    row.occurred_at,
    status === "posted" ? row.day : null,
    delta,
    row.merchant,
    row.description,
    row.type,
  );
  if (holdReason) db.prepare("INSERT INTO import_holds VALUES (?,?,?)").run(observed.id, account, holdReason);
  rebuildActivity(db, mutation, account, key, observed.id);
  return db.prepare("SELECT version FROM evidence WHERE id=?").get(observed.id).version === 1
    ? "added"
    : "updated";
}

export function recordReceipt(db, mutation, account, key, lines) {
  const tx = transactionId(account, key);
  const receipt = localEvidence(db, mutation, "receipt", tx, { account, key, lines });
  if (!receipt.added) return;
  for (const l of lines) {
    const row = {
      account_id: account,
      provider_id: key,
      line_no: l.line_no,
      description: l.description,
      amount_cents: l.amount_cents,
      receipt: receipt.id,
    };
    const item = localEvidence(db, mutation, "receipt_line", transactionId(account, key, l.line_no), row);
    db.prepare("INSERT INTO receipt_lines VALUES (?,?,?,?,?)").run(
      item.id,
      receipt.id,
      l.line_no,
      l.description,
      l.amount_cents,
    );
    if (l.label) rememberLabel(db, mutation, account, key, l.label, l.line_no, l.category_id);
  }
  rebuildActivity(db, mutation, account, key, receipt.id);
}
