import {editScope,resolveScope,setAccountScope} from "./scopes.mjs";
import {createCategory,editCategory} from "./categories.mjs";
import {editNote} from "./notes.mjs";
import { namedAccounts, originalName, rename } from "./nicknames.mjs";
import { categoryDirectory, ensureScope, localEvidence, reportingToday, stableId, transactionId, upsertAccount } from "./store.mjs";
import { rebuildActivity, recordReceipt, rememberLabel, linkTransfer, unmatchTransfer } from "./journal.mjs";
import {conditionFields, conditionInput, matchesMovement, movementDirection, normalizeMatch,
  payeeRuleId, ruleConditions} from "./rule-conditions.mjs";
import { recordLoan, recordManual, recordPlan } from "./observations.mjs";
import { enterStatement } from "./statements.mjs";
import { reconcile } from "./checks.mjs";
import { planningUpdate, plansAt } from "../planning.mjs";
import { observation, validDay } from "../manual.mjs";

export const edits = new Set([
  "batch", "undo",
  "scope", "account-scope",
  "statement",
  "categorize",
  "note",
  "category",
  "rule",
  "receipt",
  "transfer",
  "unmatch",
  "overlap",
  "loan-payment",
  "plan",
  "holding",
  "rename",
  "ownership",
  "asset",
]);
export const fields = {
  batch: ["changes"],
  undo: [],
  scope: ["name","kind"],
  "account-scope": ["scope","new_scope"],
  statement: ["reference", "start", "end", "opening_minor", "closing_minor", "members"],
  category: ["name", "kind"],
  note: ["note","needs_review"],
  categorize: ["type", "category", "scope", "new_category", "remember", ...conditionFields],
  rule: [
    "reapply",
    "id",
    "payee",
    ...conditionFields,
    "account",
    "source",
    "tag",
    "category",
    "scope",
    "from_day",
    "priority",
    "enabled",
  ],
  overlap: ["decision", "target"],
  "loan-payment": ["loan_id", "principal_minor", "interest_minor", "fee_minor", "scope"],
  receipt: ["lines"],
  transfer: [],
  unmatch: [],
  plan: [
    "kind",
    "name",
    "asOf",
    "target",
    "saved",
    "due",
    "balance",
    "originalPrincipal",
    "rate",
    "monthlyPrincipalAndInterest",
    "payment",
    "frequency",
    "paymentScope",
    "scheduledPaymentsOnly",
    "startDate",
    "subtype",
    "renameTo",
  ],
  rename: ["nickname"],
  ownership: ["percent", "asOf"],
  asset: ["name", "type", "fairMarketValue", "asOf", "source"],
  holding: [
    "kind",
    "createAccount",
    "account",
    "accountType",
    "asOf",
    "asset",
    "symbol",
    "shares",
    "units",
    "balance",
    "apy",
    "accountValue",
    "totalCostBasis",
    "navPerShare",
    "reportedPricePerShare",
    "reinvestDividends",
  ],
};

export function required(value, message) {
  if (value == null || value === "") throw new Error(message);
  return value;
}
function findLine(db, ref) {
  const row = db
    .prepare(
      `SELECT p.transaction_id,d.* FROM posting_details d JOIN current_postings p USING(entry_id,line_no) WHERE d.ref=?`,
    )
    .get(ref);
  const tx = row?.transaction_id ?? ref;
  const links = db.prepare("SELECT * FROM activity_links WHERE transaction_id=?").all(tx);
  if (links.length !== 1) throw new Error("Select a single, unmatched posted transaction or receipt line.");
  const [link] = links;
  const entry = db.prepare("SELECT * FROM current_entries WHERE transaction_id=?").get(tx);
  if (!entry) throw new Error("That transaction is no longer posted.");
  return { ...link, line: row?.receipt_line ?? null, entry, mismatch: row?.split_mismatch };
}
function scope(db,value) {
  if (value == null || value==="transfer" || value==="review") return value;
  return resolveScope(db,value).id;
}
function category(db, id, includeHidden=false) {
  if (id == null) return null;
  const row = db.prepare(`SELECT state,merged_into FROM ${categoryDirectory} WHERE id=?`).get(id);
  if (row?.merged_into) throw new Error("Category merged. Use " + row.merged_into + ".");
  if (!row || (!includeHidden && row.state!=="active")) throw new Error("Unknown category ID. Choose an active category.");
  return id;
}

function spendingDetails(db, tx) {
  return db.prepare(`SELECT d.ref, p.scope_id AS scope,p.category_id AS category,p.system_role AS reason,
    d.description,cast(p.amount_minor AS TEXT) AS amount_minor FROM current_postings p JOIN posting_details d USING(entry_id,line_no)
    WHERE p.transaction_id=? ORDER BY p.line_no`).all(tx);
}

function ruleImpact(db, changed) {
  const names = new Map(db.prepare("SELECT id,name FROM categories").all().map(c => [c.id,c.name]));
  const deltas = new Map();
  for (const change of changed) {
    for (const side of ["before", "after"]) {
      for (const row of change[side]) {
        if (!row.category_id && !row.system_role) continue; // exclude the account leg
        const { category_id, scope_id, system_role } = row;
        const key = JSON.stringify([category_id, scope_id, system_role]);
        const delta = deltas.get(key) ?? { category_id, scope_id, system_role, amount: 0n };
        delta.amount += BigInt(row.amount_minor) * (side === "before" ? -1n : 1n);
        deltas.set(key, delta);
      }
    }
  }
  return {
    changed_transactions: changed.length,
    deltas: [...deltas.values()].filter(d => d.amount !== 0n)
      .map(({ amount, ...group }) => ({ ...group, category_name: names.get(group.category_id) ?? null,
        change_minor: String(amount) })),
  };
}

export function perform(db, m, cmd, args, input) {
  if (Object.keys(input).some((k) => !fields[cmd].includes(k)))
    throw new Error("Unexpected field for " + cmd);
  if (cmd === "categorize" && input.remember !== true && conditionFields.some(key => key in input))
    throw new Error("Set remember:true to use rule conditions.");
  if (cmd === "scope") return editScope(db,m,args[0],input);
  if (cmd === "note") return editNote(db,m,args[0],input);
  if (cmd === "account-scope") return setAccountScope(db,m,args[0],input);
  if (cmd === "statement") {
    const result = enterStatement(db, m, args[0], input);
    return {
      ...result,
      reconciliation: reconcile(db, args[0]).accounts.find((s) => s.statement_ref === result.statement_ref),
    };
  }
  if (cmd === "overlap") {
    const held = required(
      db.prepare("SELECT * FROM open_import_holds WHERE evidence_id=?").get(args[0]),
      "Select open held evidence from review.",
    );
    const ev = localEvidence(db, m, "overlap_resolution", held.evidence_id, input);
    const duplicate = input.decision === "duplicate";
    if (!duplicate && input.decision !== "include") throw new Error("Choose include or duplicate.");
    const target = duplicate ? findLine(db, input.target) : null;
    const member = target ?? { account_id: held.account_id, provider_id: held.record_key };
    const tx = transactionId(member.account_id, member.provider_id);
    const before = spendingDetails(db, tx);
    if (target) {
      const leg = db
        .prepare(
          "SELECT amount_minor,effective_day FROM current_postings WHERE account_id=? AND transaction_id=?",
        )
        .get(held.account_id, target.transaction_id);
      const observed = db
        .prepare("SELECT account_delta_minor FROM activity_observations WHERE evidence_id=?")
        .get(held.evidence_id);
      if (!leg || observed.account_delta_minor !== leg.amount_minor || leg.effective_day !== held.day)
        throw new Error("Account, amount or posted date differs.");
    }
    db.prepare(
      "INSERT INTO hold_resolutions VALUES (?,?,?,?) ON CONFLICT(evidence_id) DO UPDATE SET reason_id=excluded.reason_id,decision=excluded.decision,transaction_id=excluded.transaction_id",
    ).run(held.evidence_id, ev.id, input.decision, target?.transaction_id ?? null);
    rebuildActivity(db, m, member.account_id, member.provider_id, ev.id);
    return {
      evidence_id: held.evidence_id,
      decision: input.decision,
      transaction_id: tx,
      before,
      after: spendingDetails(db, tx),
    };
  }
  if (cmd === "loan-payment") {
    const r = findLine(db, args[0]);
    const account = required(
      db.prepare("SELECT id FROM accounts WHERE id=? AND kind='loan'").get(input.loan_id),
      "Select an existing loan account ID.",
    );
    const amounts = ["principal_minor", "interest_minor", "fee_minor"].map((k) => {
      const raw = input[k] ?? "0";
      if (!/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw)))
        throw new Error("Use nonnegative integer minor units.");
      return Number(raw);
    });
    const debit = db
      .prepare("SELECT amount_minor FROM current_postings WHERE entry_id=? AND account_id=?")
      .get(r.entry.id, r.account_id);
    if (
      r.account_id === account.id ||
      amounts.reduce((n, v) => n + BigInt(v), 0n) !== -BigInt(debit.amount_minor)
    )
      throw new Error("Loan allocation must equal the payment from a separate account.");
    const label = resolveScope(db,input.scope ?? "household").id;
    const ev = localEvidence(db, m, "loan_allocation", r.transaction_id, {
      loan_id: account.id,
      principal: amounts[0],
      interest: amounts[1],
      fee: amounts[2],
      scope: label,
    });
    if (ev.added) rebuildActivity(db, m, r.account_id, r.provider_id, ev.id);
    return {
      transaction_id: r.transaction_id,
      loan_id: account.id,
      principal_minor: String(amounts[0]),
      expense_minor: String(amounts[1] + amounts[2]),
    };
  }
  if (cmd === "category") {
    if (!args.length) return createCategory(db,m,input);
    return editCategory(db,m,args,input,(rule,category)=>appendRule(db,m,{...ruleInput(rule),category}));
  }
  if (cmd === "categorize" || cmd === "receipt") {
    const r = findLine(db, args[0]);
    const before = spendingDetails(db, r.transaction_id);
    if (cmd === "categorize") {
      if (input.type !== undefined) {
        if (!["income","expense","transfer"].includes(input.type) || input.category || input.new_category ||
            (input.scope && (input.type==="transfer" || ["review","transfer"].includes(input.scope))))
          throw new Error("Choose a category or set the type to income, expense or transfer.");
        const line = before.find(l=>l.ref===args[0]);
        input = input.type==="transfer" ? {scope:"transfer",remember:input.remember} :
          {category:input.type,scope:input.scope ?? line?.scope ?? db.prepare("SELECT default_scope_id FROM accounts WHERE id=?").get(r.account_id).default_scope_id ?? "household",remember:input.remember};
      }
      if (input.new_category !== undefined && input.category !== undefined)
        throw new Error("Choose an existing category or create a new one.");
      if (!input.scope && !input.category && input.new_category === undefined) throw new Error("Supply a category or scope.");
      if (r.mismatch) throw new Error("Correct the receipt amounts before categorizing its lines.");
      if (!before.some(line => line.ref === args[0])) throw new Error("Select one spending line from the report.");
      const priorLine = before.find(line=>line.ref===args[0]);
      const changingTransfer = priorLine.reason==="transfer_in_transit" && (input.category || input.new_category);
      const label = scope(db,input.scope) ?? (changingTransfer ?
        db.prepare("SELECT default_scope_id FROM accounts WHERE id=?").get(r.account_id).default_scope_id ?? "household" : undefined);
      const selected = input.new_category === undefined ? category(db,input.category)
        : createCategory(db,m,input.new_category).category_id;
      if (input.remember !== undefined && typeof input.remember !== "boolean")
        throw new Error("remember must be true or false.");
      if (input.remember) {
        if (r.line != null || before.length !== 1 || before[0].reason === "transfer_in_transit" ||
            !selected || ["expense","income"].includes(selected) || !label || ["transfer","review"].includes(label))
          throw new Error("Choose a category and scope for one unsplit payment.");
        const payee = r.entry.payee;
        const record = db.prepare(`SELECT o.source_type, o.account_delta_minor, o.description FROM current_activity o
          WHERE o.account_id=? AND o.record_key=?`).get(r.account_id,r.provider_id);
        if (!payee?.trim() || normalizeMatch(payee) === normalizeMatch(record.source_type ?? ""))
          throw new Error("A payee name is required for a rule.");
        const conditions = ruleConditions({direction:movementDirection(record.account_delta_minor), ...input});
        if (!matchesMovement(conditions, record.account_delta_minor, record.description))
          throw new Error("Check the selected payment's direction, amount and description.");
        const filters = conditionInput(conditions);
        const direction = conditions.match_direction;
        const priority = (direction === "both" ? 1 : 2) + (Object.keys(filters).length ? 2 : 0);
        const rule = saveRule(db,m,{
          id:payeeRuleId(r.account_id,payee,conditions),payee,account:r.account_id,direction,...filters,
          scope:label,category:selected,from_day:"0001-01-01",reapply:true,priority,
        },r.transaction_id);
        const after = spendingDetails(db,r.transaction_id);
        if (after[0]?.category !== selected || after[0]?.scope !== label)
          throw new Error("Another rule conflicts with this choice. Save just this transaction instead.");
        return {transaction_id:r.transaction_id,before,after,rule};
      }
      const ev = rememberLabel(db,m,r.account_id,r.provider_id,label,r.line,selected);
      if (ev.added) rebuildActivity(db, m, r.account_id, r.provider_id, ev.id);
      const after = spendingDetails(db, r.transaction_id);
      if (input.new_category !== undefined && !after.some(line => line.ref === args[0] && line.category === selected))
        throw new Error("Choose a household or business line for the new category.");
      return { transaction_id: r.transaction_id, before, after };
    } else {
      if (!Array.isArray(input.lines) || !input.lines.length) throw new Error("Supply receipt lines.");
      const lines = input.lines.map((l, i) => {
        if (!/^-?\d+$/.test(l.amount_minor) || !Number.isSafeInteger(Number(l.amount_minor)))
          throw new Error("Use signed integer minor units on each receipt line.");
        return {
          line_no: i + 1,
          description: required(l.description, "A line needs a description."),
          amount_cents: Number(l.amount_minor),
          label: scope(db,l.scope) ?? "review",
          category_id: category(db, l.category),
        };
      });
      recordReceipt(db, m, r.account_id, r.provider_id, lines);
    }
    return { transaction_id: r.transaction_id, before, after: spendingDetails(db, r.transaction_id) };
  }
  if (cmd === "rule") return saveRule(db,m,input);
  if (cmd === "unmatch") return unmatchTransfer(db,m,args[0]);
  if (cmd === "transfer") {
    const sides = args.map((ref) => findLine(db, ref));
    if (sides.some(side=>side.line!=null || side.mismatch ||
        !db.prepare("SELECT 1 FROM posting_details WHERE entry_id=? AND ref=?").get(side.entry.id,side.transaction_id)))
      throw new Error("Match whole payments without receipt or loan allocations.");
    return linkTransfer(db, m, sides);
  }
  if (cmd === "rename") return rename(db,m,args[0],input.nickname);
  if (cmd === "ownership") {
    const [id] = args;
    const account = db.prepare(`SELECT name FROM ${namedAccounts} WHERE id=?`).get(id);
    if (!account) throw new Error("Select an account or asset ID from moneyfile net-worth --json.");
    const day = validDay(input.asOf);
    if (!["number","string"].includes(typeof input.percent) || !/^\d{1,3}(?:\.\d{1,2})?$/.test(String(input.percent)) || Number(input.percent) > 100)
      throw new Error("Ownership must be 0 to 100 percent with at most two decimal places.");
    const basisPoints = Math.round(Number(input.percent) * 100);
    localEvidence(db,m,"ownership",JSON.stringify([id,day]),{account_id:id,day,basis_points:basisPoints});
    return {account_id:id,name:account.name,effective_from:day,ownership_percent:basisPoints / 100};
  }
  if (cmd === "asset") {
    const types = {property:"Property", vehicle:"Vehicle", other:"Other asset"};
    if (typeof input.name !== "string" || !input.name.trim()) throw new Error("Give the asset a name.");
    if (!Object.hasOwn(types,input.type)) throw new Error("Choose property, vehicle or other as the asset type.");
    if (typeof input.fairMarketValue !== "string") throw new Error("Enter the fair market value as a USD decimal string.");
    const row = observation({kind:"accountValue", account:input.name, accountType:types[input.type],
      accountValue:input.fairMarketValue, asOf:input.asOf});
    if (input.source !== undefined) {
      if (typeof input.source !== "string" || !input.source.trim()) throw new Error("Enter a nonempty valuation source.");
      row.valuation_source = input.source.trim();
    }
    recordManual(db,m,row);
    return {asset:row.account, as_of:row.day, fair_market_value_minor:String(row.total_cents)};
  }
  if (cmd === "holding") {
    const {createAccount=false,...holding} = input;
    if (typeof createAccount !== "boolean") throw new Error("Use true or false for createAccount.");
    if (createAccount && holding.kind === "quantity") throw new Error("Choose a first position or balance for the new account.");
    const row = observation({ ...holding, asOf: input.asOf ?? new Date().toISOString().slice(0, 10) });
    validDay(row.day);
    const id = recordManual(db, m, row, {quantityOnly:input.kind === "quantity",createAccount});
    return { account: row.account, as_of: row.day, ...(createAccount && {account_id:id}) };
  }
  const update = planningUpdate(input, reportingToday(db));
  update.name = originalName(db,update.kind,update.name);
  if (update.kind === "loan") {
    let account = db
      .prepare("SELECT id,name FROM accounts WHERE name=? COLLATE NOCASE AND kind='loan'")
      .get(update.name);
    if (update.renameTo && !account) throw new Error("No existing loan has that name.");
    if (!account) {
      account = { id: stableId("loan", update.name.toLowerCase(), m.id), name: update.name };
      upsertAccount(db, { ...account, kind: "loan" });
    }
    if (update.renameTo) rename(db,m,account.id,update.renameTo);
    const current = plansAt(db, update.day).find((item) => item.accountId === account.id);
    if (
      !current ||
      Object.entries(update.fields).some(
        ([key, value]) => current.fields[key] !== value || current.dates[key] !== update.day,
      )
    )
      recordLoan(db, m, account.id, update.day, update.fields);
    return { account_id: account.id };
  }
  recordPlan(db, m, update.kind, update.name, update.day, update.fields);
  return { plan_id: stableId("plan", update.kind, update.name.toLowerCase()) };
}

function ruleInput(rule) {
  return {id:rule.rule_id,account:rule.match_account_id,source:rule.match_source_id,payee:rule.match_payee,
    tag:rule.match_source_tag,direction:rule.match_direction,...conditionInput(rule),category:rule.category_id,
    scope:rule.scope_id,priority:rule.priority,enabled:Boolean(rule.enabled),from_day:rule.from_day};
}

export function restoreRule(db,m,{rule_id,version}) {
  const saved = db.prepare("SELECT * FROM rule_versions WHERE rule_id=? AND version=?")
    .get(rule_id,Math.max(1,version-1));
  const input = ruleInput(saved);
  if (version === 1) input.enabled = false;
  const restored = appendRule(db,m,input,!input.enabled);
  return {rule_id,version:restored.version,enabled:input.enabled,category_id:input.category,scope_id:input.scope,
    restored_version:version === 1 ? null : saved.version};
}

function appendRule(db, m, input, includeHidden=false) {
  if (input.id !== undefined && (typeof input.id !== "string" || !input.id.trim()))
    throw new Error("Choose a nonempty rule ID.");
  for (const key of ["enabled", "reapply"])
    if (input[key] != null && typeof input[key] !== "boolean")
      throw new Error(key + " must be true or false.");
  if (input.id && input.enabled != null && Object.keys(input).every(k => ["id","enabled","from_day","reapply"].includes(k))) {
    const prior = required(db.prepare("SELECT * FROM rule_versions WHERE rule_id=? ORDER BY version DESC LIMIT 1")
      .get(input.id), "Choose a rule_id from moneyfile rules.");
    input = { ...ruleInput(prior), ...input };
  }
  const conditions = ruleConditions(input);
  const direction = conditions.match_direction;
  const label = scope(db,input.scope);
  if (["transfer","review"].includes(label)) throw new Error("Rules require a spending scope.");
  if (label) input={...input,scope:label};
  const id = input.id ?? stableId("rule", input);
  const version = db
    .prepare("SELECT coalesce(max(version),0)+1 AS n FROM rule_versions WHERE rule_id=?")
    .get(id).n;
  const rule = stableId("rule_version", id, version),
    day = validDay(input.from_day ?? new Date().toISOString().slice(0, 10));
  const ev = localEvidence(db, m, "rule", id, { ...input, version, reapply_mode: "this_rule" });
  const payee = input.payee == null ? null : normalizeMatch(input.payee);
  if (!payee && !input.account && !input.tag) throw new Error("Match a payee, account or tag. A source can narrow the match.");
  if (!input.category && !label) throw new Error("Assign a category, scope or both.");
  ensureScope(db, label);
  db.prepare(`INSERT INTO rule_versions
    (id,rule_id,version,evidence_id,enabled,from_day,priority,match_account_id,match_source_id,
     match_payee,match_source_tag,category_id,scope_id,match_direction,match_min_amount_minor,
     match_max_amount_minor,match_description,match_description_mode)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    rule,
    id,
    version,
    ev.id,
    Number(input.enabled ?? true),
    day,
    input.priority ?? 0,
    input.account ?? null,
    input.source ?? null,
    payee,
    input.tag ?? null,
    category(db, input.category, includeHidden),
    label ?? null,
    direction,
    conditions.match_min_amount_minor,
    conditions.match_max_amount_minor,
    conditions.match_description,
    conditions.match_description_mode,
  );
  return {id,version,day,ev,payee,label,direction,conditions,input};
}

function saveRule(db, m, values, selectedTransaction) {
  const {id,version,day,ev,payee,label,direction,conditions,input} = appendRule(db,m,values);
  db.function("matches_movement", {deterministic:true},
    (delta, description) => Number(matchesMovement(conditions, delta, description)));
  const matches = db
    .prepare(
      `SELECT DISTINCT p.transaction_id,p.effective_day AS day,p.payee FROM current_postings p
    JOIN posting_evidence pe USING(entry_id,line_no) JOIN evidence e ON e.id=pe.evidence_id
    JOIN activity_observations o ON o.evidence_id=e.id
    JOIN activity_links l ON l.transaction_id=p.transaction_id AND l.account_id=p.account_id AND l.provider_id=e.record_key
    WHERE e.kind='activity' AND p.effective_day>=?
    AND (? IS NULL OR p.account_id=?) AND (? IS NULL OR e.source_id=?)
    AND matches_movement(o.account_delta_minor,o.description)
    ORDER BY day DESC,p.transaction_id`,
    )
    .all(
      day,
      input.account ?? null,
      input.account ?? null,
      input.source ?? null,
      input.source ?? null,
    )
    .filter(row => payee == null || normalizeMatch(row.payee) === payee)
    .filter(
      (row) =>
        !input.tag ||
        (
          JSON.parse(
            db
              .prepare("SELECT payload FROM latest_evidence WHERE kind='amex_details' AND record_key=?")
              .get(row.transaction_id)?.payload ?? "{}",
          ).details?.annotations ?? []
        )
          .flat()
          .includes(input.tag),
    );
  const changed = [];
  const remembered = payee && input.account && id === payeeRuleId(input.account,payee,conditions);
  const broad = remembered && direction !== "both" && db.prepare(
    "SELECT rule_id,enabled,match_direction FROM rule_versions WHERE rule_id=? ORDER BY version DESC LIMIT 1"
  ).get(payeeRuleId(input.account,payee));
  if (input.reapply === true) {
    const linksFor = db.prepare("SELECT * FROM activity_links WHERE transaction_id=?");
    const postings = db.prepare(
      "SELECT category_id,scope_id,system_role,amount_minor FROM current_postings WHERE transaction_id=? ORDER BY line_no",
    );
    const wholePayment = db.prepare(`SELECT EXISTS(
        SELECT 1 FROM classification_decisions c WHERE c.entry_id=j.id AND c.origin='user'
      ) AS manual
      FROM current_entries j JOIN posting_details d ON d.entry_id=j.id
      WHERE j.transaction_id=? AND d.ref=j.transaction_id AND d.split_mismatch=0`);
    for (const match of matches) {
      const links = linksFor.all(match.transaction_id);
      if (links.length !== 1) continue;
      const [link] = links;
      const prior = postings.all(match.transaction_id);
      let reason = ev.id;
      if (remembered) {
        const payment = wholePayment.get(match.transaction_id);
        if (!payment || prior.length !== 2 || prior[1].system_role === "transfer_in_transit") continue;
        if (payment.manual) {
          // Only the selected payment can replace an explicit correction.
          if (match.transaction_id !== selectedTransaction) continue;
          reason = rememberLabel(db,m,link.account_id,link.provider_id,label,null,input.category).id;
        }
      }
      rebuildActivity(db, m, link.account_id, link.provider_id, reason);
      const after = postings.all(match.transaction_id);
      if (selectedTransaction && after.some(p=>p.system_role === "unresolved"))
        throw new Error("A matching transaction has conflicting rules. Save just this transaction instead.");
      if (JSON.stringify(after) !== JSON.stringify(prior))
        changed.push({ ...match, before: prior, after });
    }
  }
  return {
    rule_id: id,
    direction,
    ...conditionInput(conditions),
    ...(broad?.enabled && broad.match_direction === "both" && {both_directions_rule_id: broad.rule_id}),
    ...(remembered && {payee:input.payee,account_id:input.account}),
    version,
    enabled: input.enabled ?? true,
    effective_from: day,
    matching_existing: matches.length,
    examples: matches.slice(0, 5).map((r) => r.transaction_id),
    application: input.reapply ? "existing and new bookings" : "new bookings",
    impact: ruleImpact(db, changed),
    changed,
  };
}
