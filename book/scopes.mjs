import {ensureScope,localEvidence,revision,stableId} from "./store.mjs";
import {namedAccounts} from "./nicknames.mjs";
import {rebuildActivity} from "./journal.mjs";

const normalize = name => name.trim().normalize("NFC").toLowerCase();
export const allScopes = {id:"all",name:"All"};

// Old files can have an unused built-in Business row. Named scopes are
// intentional, so they remain available even before their first payment.
export function activeScopes(db) {
  return db.prepare(`SELECT id,name,kind FROM scopes WHERE id!='business' OR name!='Business'
    OR EXISTS(SELECT 1 FROM accounts WHERE default_scope_id='business')
    OR EXISTS(SELECT 1 FROM current_postings WHERE scope_id='business')
    OR EXISTS(SELECT 1 FROM rule_versions r WHERE r.scope_id='business' AND r.enabled=1
      AND r.version=(SELECT max(version) FROM rule_versions WHERE rule_id=r.rule_id))
    ORDER BY CASE id WHEN 'household' THEN 0 WHEN 'business' THEN 1 ELSE 2 END,name COLLATE NOCASE,id`).all();
}

export function scopeDirectory(db) {
  const scopes=activeScopes(db);
  const accounts=db.prepare(`SELECT a.id,a.name,a.default_scope_id AS scope,
    CASE WHEN s.connection_id='mercury' THEN a.owner_label END AS business_name
    FROM ${namedAccounts} a JOIN sources s ON s.account_id=a.id AND s.primary_activity=1
    ORDER BY a.name COLLATE NOCASE,a.id`).all();
  return {book_revision:revision(db),scopes,accounts};
}

export function resolveScope(db,value,{report=false}={}) {
  if (typeof value!=="string" || !value.trim()) throw new Error("Choose a scope from moneyfile scopes.");
  const key=normalize(value);
  if (key==="all") {
    if (report) return allScopes;
    throw new Error("All is only available in reports. Choose a specific scope.");
  }
  const rows=db.prepare("SELECT id,name,kind FROM scopes").all();
  const match=rows.find(s=>s.id===key) ?? rows.find(s=>normalize(s.name)===key);
  if (match) return match;
  if (key==="business") return {id:"business",name:"Business",kind:"business"};
  throw new Error("Unknown spending scope. Choose a name or ID from moneyfile scopes.");
}

export function editScope(db,m,id,input) {
  const name=typeof input.name==="string" ? input.name.trim().normalize("NFC") : "";
  if (!name || name.length>80 || /[\p{Cc}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069]/u.test(name))
    throw new Error("Enter a single-line scope name of up to 80 characters.");
  const prior=id==null ? null : resolveScope(db,id);
  const kind=input.kind ?? prior?.kind ?? "business";
  if (!["household","business"].includes(kind) || (prior && prior.kind!==kind))
    throw new Error("Choose household or business when creating a scope. Renaming keeps its kind.");
  const key=normalize(name);
  if ((["all","review","transfer","household","business"].includes(key) && key!==prior?.id) ||
      key.startsWith("scope_") || db.prepare("SELECT id,name FROM scopes").all().some(r=>r.id!==prior?.id && normalize(r.name)===key))
    throw new Error("Choose a unique scope name. All, Household and Business are reserved.");
  if (name===prior?.name) throw new Error("Choose a different scope name.");
  const scope_id=prior?.id ?? stableId("scope",m.id,key);
  const result={scope_id,name,kind,previous_name:prior?.name ?? null};
  localEvidence(db,m,"scope",scope_id,result);
  if (prior) {
    ensureScope(db,scope_id);
    db.prepare("UPDATE scopes SET name=? WHERE id=?").run(name,scope_id);
  } else db.prepare("INSERT INTO scopes VALUES (?,?,?)").run(scope_id,name,kind);
  return result;
}

export function setAccountScope(db,m,id,input) {
  const account=scopeDirectory(db).accounts.find(a=>a.id===id);
  if (!account) throw new Error("Choose a transaction account ID from moneyfile scopes.");
  if ((input.scope!=null)===(input.new_scope!=null)) throw new Error("Choose a scope or supply a new_scope name.");
  const created=input.new_scope==null ? null : editScope(db,m,null,{name:input.new_scope});
  const next=resolveScope(db,created?.scope_id ?? input.scope);
  if (next.id===account.scope) throw new Error("This account already uses that scope.");
  ensureScope(db,next.id);
  const change={account_id:id,account:account.name,previous_scope:account.scope,
    previous_name:resolveScope(db,account.scope).name,scope:next.id,name:next.name};
  const reason=localEvidence(db,m,"account_scope",id,change);
  // Select whole defaulted payments only. Unassigned payments inherit the
  // account scope at read time. Explicit scopes and rules stay on their lines.
  const rows=db.prepare(`SELECT p.transaction_id,p.scope_id,p.payee,p.effective_day AS day,
      CAST(p.amount_minor AS TEXT) AS amount_minor,l.provider_id
    FROM current_postings p JOIN posting_details d USING(entry_id,line_no)
    JOIN classification_decisions c USING(entry_id,line_no)
    JOIN activity_links l ON l.transaction_id=p.transaction_id
    WHERE l.account_id=? AND c.field='scope' AND c.origin='adapter'
      AND d.ref=p.transaction_id AND d.split_mismatch=0
      AND (p.scope_id=? OR p.system_role='unresolved')
    ORDER BY p.effective_day DESC,p.transaction_id`).all(id,account.scope);
  db.prepare("UPDATE accounts SET default_scope_id=? WHERE id=?").run(next.id,id);
  for (const row of rows) {
    if (row.scope_id) rebuildActivity(db,m,id,row.provider_id,reason.id);
  }
  return {...change,changed:rows.map(({provider_id,scope_id,...row})=>row)};
}

export function inScope(label,scope) {
  return scope==="all" ? label!=="transfer" && label!=="review" : label===scope;
}
