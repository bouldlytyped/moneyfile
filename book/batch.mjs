import {perform, restoreRule} from "./edits.mjs";
import {cashFlowLines, postedLines, summarizeFlows} from "./flows.mjs";
import {rebuildActivity, separate} from "./journal.mjs";
import {activeCategories, localEvidence} from "./store.mjs";

export const batchCommands = ["category","categorize","rule","transfer"];
const object = value => value && typeof value === "object" && !Array.isArray(value);

function atRow(index, fn) {
  try { return fn(); }
  catch (error) { throw new Error("Batch item " + (index+1) + " · " + error.message); }
}

export function prepareBatch(input, today, validateArgs) {
  if (!Array.isArray(input.changes) || !input.changes.length || Object.keys(input).some(k=>k!=="changes"))
    throw new Error("Supply a nonempty changes array.");
  const targets = new Set(), aliases = new Set();
  const changes = input.changes.map((item,index)=>atRow(index,()=>{
    if (!object(item) || !batchCommands.includes(item.command) ||
        Object.keys(item).some(k=>!["command","args","ref","input","as"].includes(k)))
      throw new Error("Choose category, categorize, rule or transfer with its arguments and input.");
    const {command,ref,as,args=ref === undefined ? [] : [ref],input:values={}} = item;
    if (ref !== undefined && (item.args !== undefined || command !== "categorize"))
      throw new Error("Use ref only for categorize, in place of args.");
    if (!Array.isArray(args) || !object(values)) throw new Error("Use an args array and an input object.");
    if (command === "category" && args.length) throw new Error("Only category creation is available in a batch.");
    validateArgs(command,args);
    for (const id of args) {
      if (targets.has(id)) throw new Error("Repeated payment or line reference " + id + ".");
      targets.add(id);
    }
    if (as !== undefined) {
      if (command !== "category" || typeof as !== "string" || !/^[a-zA-Z][\w-]*$/.test(as) || aliases.has(as))
        throw new Error("Choose a unique category alias starting with a letter.");
      aliases.add(as);
    }
    const input = {...values};
    if (command === "rule" && input.from_day == null) {
      if (!today) throw new Error("Preview the rule again.");
      input.from_day = today;
    }
    return {command,args,input,...(as && {as})};
  }));
  return {changes};
}

function snapshot(db) {
  const lines = postedLines(db);
  const transactions = new Map(), scopes = new Map();
  for (const {transaction_id,ref,day,payee,account_id,scope,category_id,amount_minor,flow,system_role,user_corrected} of lines) {
    if (!transactions.has(transaction_id)) transactions.set(transaction_id,{day,payee,account_id,lines:[]});
    transactions.get(transaction_id).lines.push({ref,scope,category_id,amount_minor,flow,system_role,user_corrected});
  }
  for (const line of cashFlowLines(lines)) {
    if (!scopes.has(line.scope)) scopes.set(line.scope,[]);
    scopes.get(line.scope).push(line);
  }
  return {transactions,scopes};
}

function impact(before,after) {
  const changed = [], scopes = new Set();
  for (const id of new Set([...before.transactions.keys(),...after.transactions.keys()])) {
    const prior = before.transactions.get(id), current = after.transactions.get(id);
    const a = prior?.lines ?? [], b = current?.lines ?? [];
    if (JSON.stringify(a) === JSON.stringify(b)) continue;
    const {day,payee,account_id} = prior ?? current;
    changed.push({transaction_id:id,day,payee,account_id,before:a,after:b});
    for (const line of [...a,...b]) scopes.add(line.scope);
  }
  const by_scope = [...scopes].sort().map(scope_id=>({
    scope_id,
    before:summarizeFlows(before.scopes.get(scope_id) ?? []),
    after:summarizeFlows(after.scopes.get(scope_id) ?? []),
  }));
  return {changed,impact:{changed_transactions:changed.length,by_scope}};
}

export function runBatch(db,m,{changes}) {
  const before = snapshot(db);
  const categories = db.prepare(`SELECT id,name,kind FROM ${activeCategories} ORDER BY id`);
  const existing = new Set(categories.all().map(c=>c.id));
  const aliases = new Map(), rules = new Map(), transfers = [];
  const mutation = {...m,rejectRuleConflicts:true};
  changes.forEach(({command,args,input,as},index)=>atRow(index,()=>{
    if (typeof input.category === "string" && input.category.startsWith("$")) {
      const id = aliases.get(input.category.slice(1));
      if (!id) throw new Error("Unknown category alias " + input.category + ".");
      input = {...input,category:id};
    }
    const result = perform(db,mutation,command,args,input);
    if (as) aliases.set(as,result.category_id);
    if (command === "transfer") transfers.push(args);
    const rule = command === "rule" ? result : result.rule;
    if (rule) {
      if (rules.has(rule.rule_id)) throw new Error("Repeated rule " + rule.rule_id + ".");
      const {changed,impact,examples,...summary} = rule;
      rules.set(rule.rule_id,{...summary,changed_transactions:changed.length});
    }
  }));
  return {
    batch_id:m.id, operation_count:changes.length,
    created_categories:categories.all().filter(c=>!existing.has(c.id)),
    rules:[...rules.values()],transfers,...impact(before,snapshot(db)),
  };
}

function checkUndo(db,id,batch) {
  if (db.prepare("SELECT 1 FROM evidence WHERE kind='batch_undo' AND record_key=?").get(String(id)))
    throw new Error("That batch has already been undone.");
  const later = db.prepare(`SELECT j.transaction_id FROM journal_entries j
    JOIN journal_entries newer ON newer.transaction_id=j.transaction_id AND newer.change_id>j.change_id
    WHERE j.change_id=? LIMIT 1`).get(id);
  if (later) throw new Error("Undo conflict. A later change affects transaction " + later.transaction_id + ".");
  const ruleUse = db.prepare(`SELECT 1 FROM rule_versions r
    LEFT JOIN classification_decisions d ON d.rule_version_id=r.id
    LEFT JOIN journal_entries j ON j.id=d.entry_id
    WHERE r.rule_id=? AND (r.version>? OR (r.version=? AND j.change_id>?)) LIMIT 1`);
  for (const {rule_id,version} of batch.rules)
    if (ruleUse.get(rule_id,version,version,id))
      throw new Error("Undo conflict. A later change uses rule " + rule_id + ".");
  const categoryUse = db.prepare(`SELECT 1 FROM postings p JOIN journal_entries j ON j.id=p.entry_id
    WHERE p.category_id=? AND j.change_id>?
    UNION ALL SELECT 1 FROM rule_versions r JOIN evidence e ON e.id=r.evidence_id
    WHERE r.category_id=? AND e.change_id>?
    UNION ALL SELECT 1 FROM evidence WHERE change_id>? AND kind IN ('category_name','category_visibility')
    AND (record_key=? OR json_extract(payload,'$.merged_into')=?) LIMIT 1`);
  for (const category of batch.created_categories)
    if (categoryUse.get(category.id,id,category.id,id,id,category.id,category.id))
      throw new Error("Undo conflict. A later change uses category " + category.name + ".");
}

export function undoBatch(db,m,ref) {
  const id = Number(ref);
  if (!/^[1-9]\d*$/.test(ref) || !Number.isSafeInteger(id))
    throw new Error("Use a batch ID from an applied batch.");
  const row = db.prepare("SELECT receipt FROM changes WHERE operation='batch' AND id=?").get(id);
  if (!row) throw new Error("Unknown batch ID.");
  const batch = JSON.parse(row.receipt);
  checkUndo(db,id,batch);
  const before = snapshot(db);
  const reason = localEvidence(db,m,"batch_undo",ref,{batch_id:id}).id;
  const labels = db.prepare(`SELECT e.kind,e.record_key,p.payload FROM evidence e LEFT JOIN evidence p
    ON p.source_id=e.source_id AND p.kind=e.kind AND p.record_key=e.record_key AND p.version=e.version-1
    WHERE e.change_id=? AND e.kind IN ('spending_label','line_label')`).all(id);
  for (const label of labels)
    localEvidence(db,m,label.kind,label.record_key,label.payload ? JSON.parse(label.payload) : {retracted:true});
  const rules = batch.rules.map(rule=>restoreRule(db,m,rule));
  const links = db.prepare("SELECT * FROM activity_links WHERE transaction_id=?");
  const touched = db.prepare("SELECT DISTINCT transaction_id FROM journal_entries WHERE change_id=?").all(id);
  const paired = new Set(batch.transfers.flat());
  for (const [first] of batch.transfers) separate(db,m,links.all(first),reason);
  for (const {transaction_id:tx} of touched) {
    if (paired.has(tx)) continue;
    const [link] = links.all(tx);
    rebuildActivity(db,m,link.account_id,link.provider_id,reason);
  }
  const after = snapshot(db);
  const original = new Map(batch.changed.map(c=>[c.transaction_id,c.before]));
  for (const {transaction_id:tx} of touched) {
    const expected = original.get(tx) ?? before.transactions.get(tx)?.lines ?? [];
    if (JSON.stringify(after.transactions.get(tx)?.lines ?? []) !== JSON.stringify(expected))
      throw new Error("Undo conflict. Cannot restore transaction " + tx + " with the current defaults.");
  }
  for (const category of batch.created_categories)
    localEvidence(db,m,"category_visibility",category.id,{hidden:true});
  return {undone_batch_id:id,rules,transfers:batch.transfers,hidden_categories:batch.created_categories,
    ...impact(before,after)};
}
