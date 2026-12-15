import {page} from "./reports.mjs";
import {categoryDirectory,localEvidence,revision,stableId} from "./store.mjs";
import {normalizeMatch} from "./rule-conditions.mjs";
import {rebuildActivity} from "./journal.mjs";

function lookup(db,id) {
  const row = db.prepare(`SELECT * FROM ${categoryDirectory} WHERE id=? AND state!='hidden'`).get(id);
  if (!row) throw new Error("Unknown category ID. Choose one from moneyfile categories --all.");
  return row;
}

function categoryLines(db,{id,kind}) {
  const rows = db.prepare(`SELECT p.transaction_id,d.ref,p.effective_day AS day,p.payee,p.scope_id,
    CAST(p.amount_minor AS TEXT) AS amount_minor
    FROM current_postings p JOIN posting_details d USING(entry_id,line_no)
    WHERE p.category_id=? ORDER BY day DESC,p.transaction_id,p.line_no`).all(id);
  if (kind === "income") for (const row of rows) row.amount_minor = String(-BigInt(row.amount_minor));
  return rows;
}

function totals(lines) {
  return {
    transaction_count:new Set(lines.map(line=>line.transaction_id)).size,
    line_count:lines.length,
    amount_minor:String(lines.reduce((sum,line)=>sum+BigInt(line.amount_minor),0n)),
  };
}

function usage(db,category,lines) {
  const rules = db.prepare(`SELECT rule_id,version,enabled FROM rule_versions r WHERE category_id=?
    AND version=(SELECT max(version) FROM rule_versions WHERE rule_id=r.rule_id) ORDER BY rule_id`).all(category.id);
  const scopes = Map.groupBy(lines,line=>line.scope_id);
  return {...totals(lines),by_scope:[...scopes].map(([scope_id,group])=>({scope_id,...totals(group)})),rules};
}

export function categoryUsage(db,id,flags) {
  const category = lookup(db,id);
  const lines = categoryLines(db,category);
  const result = page(lines,flags);
  const history = db.prepare(`SELECT change_id AS revision,received_at,kind,payload FROM evidence
    WHERE kind IN ('category_name','category_visibility') AND record_key=? ORDER BY change_id`).all(id)
    .map(({payload,...row})=>({...row,...JSON.parse(payload)}));
  return {book_revision:revision(db),currency:"USD",category,history,...usage(db,category,lines),
    lines:result.rows,page:result.page};
}

function categoryName(value) {
  const name = typeof value === "string" && value.trim().normalize("NFC");
  if (!name || /[\p{Cc}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069]/u.test(name))
    throw new Error("Supply a single-line category name.");
  if (normalizeMatch(name)==="uncategorized") throw new Error("Choose a specific category name.");
  return name;
}

function namedCategory(db,kind,name) {
  const key = normalizeMatch(name);
  return db.prepare(`SELECT * FROM ${categoryDirectory} WHERE kind=? ORDER BY state='hidden',id`).all(kind)
    .find(row=>normalizeMatch(row.name)===key);
}

export function createCategory(db,m,input) {
  if (!input || Object.keys(input).some(key=>!["name","kind"].includes(key)))
    throw new Error("Supply a category name and optional kind.");
  const name = categoryName(input.name), kind = input.kind ?? "expense";
  if (!["expense","income"].includes(kind)) throw new Error("Choose expense or income.");
  const prior = namedCategory(db,kind,name);
  if (prior) {
    if (prior.state==="archived") throw new Error("Category archived. Use moneyfile category restore " + prior.id + ".");
    if (prior.state==="merged") throw new Error("Category merged. Use " + prior.merged_into + ".");
    if (prior.state==="hidden") localEvidence(db,m,"category_visibility",prior.id,{hidden:false});
    return {category_id:prior.id,name:prior.name,kind};
  }
  const key = normalizeMatch(name);
  let id = stableId("category",kind,key);
  if (db.prepare("SELECT 1 FROM categories WHERE id=?").get(id)) id = stableId("category",kind,key,m.id);
  db.prepare("INSERT INTO categories VALUES (?,?,?,NULL)").run(id,name,kind);
  return {category_id:id,name,kind};
}

function editable(db,id) {
  const category = lookup(db,id);
  if (["expense","income","loan_interest","loan_fees"].includes(id))
    throw new Error("Built-in categories cannot be changed.");
  if (category.state==="merged") throw new Error("Category already merged into " + category.merged_into + ".");
  return category;
}

export function editCategory(db,m,[action,id,target],input,moveRule) {
  const category = editable(db,id);
  if (action==="restore" ? category.state!=="archived" : category.state!=="active")
    throw new Error(action==="restore" ? "Choose an archived category." : "Choose an active category.");
  const lines = categoryLines(db,category);
  const result = {action,category_id:id,name:category.name,kind:category.kind,usage:usage(db,category,lines)};
  if (action==="rename") {
    if (Object.keys(input).some(k=>k!=="name")) throw new Error("Only the category name can change.");
    const name = categoryName(input.name);
    if (name===category.name) throw new Error("Choose a different category name.");
    const prior = namedCategory(db,category.kind,name);
    if (prior && prior.id!==id && prior.state!=="hidden") throw new Error("That category name is already in use.");
    const change = {previous_name:category.name,name};
    localEvidence(db,m,"category_name",id,change);
    db.prepare("UPDATE categories SET name=? WHERE id=?").run(name,id);
    return {...result,...change};
  }
  if (Object.keys(input).length) throw new Error("Use category " + action + " without --input.");
  if (action==="archive" || action==="restore") {
    const archived = action==="archive";
    const enabled = result.usage.rules.filter(rule=>rule.enabled);
    if (archived && enabled.length)
      throw new Error("Disable or redirect " + enabled.map(rule=>rule.rule_id).join(", ") + " before archiving, or merge the category.");
    localEvidence(db,m,"category_visibility",id,{hidden:archived,archived});
    return {...result,archived};
  }
  if (action!=="merge") throw new Error("Unknown category edit.");
  return mergeCategory(db,m,result,lines,target,moveRule);
}

function mergeCategory(db,m,result,lines,target,moveRule) {
  const {category_id:id,kind} = result;
  const destination = editable(db,target);
  if (id===target || destination.state!=="active" || kind!==destination.kind)
    throw new Error("Choose two different active categories of the same kind.");
  const before = categoryLines(db,destination);
  const aliases = db.prepare(`SELECT id FROM ${categoryDirectory} WHERE merged_into=? ORDER BY id`).all(id);
  const redirect = {hidden:true,merged_into:target};
  const reason = localEvidence(db,m,"category_visibility",id,redirect);
  for (const alias of aliases) localEvidence(db,m,"category_visibility",alias.id,redirect);
  const prior = db.prepare("SELECT * FROM rule_versions WHERE rule_id=? AND version=?");
  const rules = result.usage.rules.map(({rule_id,version,enabled})=>{
    const saved = moveRule(prior.get(rule_id,version),target);
    return {rule_id,previous_version:version,version:saved.version,enabled};
  });
  const links = db.prepare("SELECT account_id,provider_id FROM activity_links WHERE transaction_id=?");
  for (const tx of new Set(lines.map(line=>line.transaction_id))) {
    const members = links.all(tx);
    if (members.length!==1) throw new Error("Cannot safely merge transaction " + tx + ".");
    rebuildActivity(db,m,members[0].account_id,members[0].provider_id,reason.id);
  }
  const after = categoryLines(db,destination);
  const expected = new Map([...before,...lines].map(line=>[line.ref,line]));
  if (after.length!==expected.size || after.some(line=>JSON.stringify(line)!==JSON.stringify(expected.get(line.ref))))
    throw new Error("Category merge would change payments beyond the requested reassignment.");
  return {...result,merged_into:target,destination:{...destination,before:totals(before),after:totals(after)},
    rules,changed:lines};
}
