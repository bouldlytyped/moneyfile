import { localEvidence, stableId } from "./store.mjs";

// Keep the provider's latest name and all identity keys intact. Existing v1
// books already support versioned assertions, including an explicit reset.
const nicknames = `(SELECT record_key AS id,json_extract(payload,'$.nickname') AS nickname
  FROM latest_evidence WHERE kind='nickname' AND source_id='${stableId("source","manual","assertions")}')`;

export const namedAccounts = `(SELECT a.id,coalesce(n.nickname,a.name) AS name,a.name AS original_name,n.nickname,
  a.kind,a.subtype,a.owner_label,a.default_scope_id,a.statement_zone,a.opened_day,a.closed_day
  FROM accounts a LEFT JOIN ${nicknames} n ON n.id=a.id)`;

export const namedPlans = `(SELECT p.id,p.kind,coalesce(n.nickname,v.name) AS name,v.name AS original_name,n.nickname
  FROM plans p JOIN plan_versions v ON v.plan_id=p.id
  LEFT JOIN ${nicknames} n ON n.id=p.id
  WHERE v.version=(SELECT max(version) FROM plan_versions WHERE plan_id=p.id))`;

// Manual entries can still be updated using the name on their original
// observation. Resolve an alias before deriving any name-based identity.
export function originalName(db,kind,name) {
  const plans = kind === "goal" || kind === "expected_expense";
  const sql = plans ? `SELECT * FROM ${namedPlans} WHERE kind=?`
    : kind === "loan" ? `SELECT * FROM ${namedAccounts} WHERE kind='loan'`
    : `SELECT a.* FROM ${namedAccounts} a JOIN sources s ON s.account_id=a.id WHERE s.connection_id='manual_accounts'`;
  const rows = plans ? db.prepare(sql).all(kind === "goal" ? "savings_goal" : kind) : db.prepare(sql).all();
  const key = name.toLowerCase();
  const matches = rows.filter(r => r.name.toLowerCase() === key || r.original_name.toLowerCase() === key);
  if (matches.length > 1) throw new Error("More than one account or plan has that name. Choose a unique name.");
  return matches[0]?.original_name ?? name;
}

function nameTargets(db) {
  return db.prepare(`SELECT id,name,original_name,'account' AS type FROM ${namedAccounts}
    UNION ALL SELECT id,name,original_name,'plan' FROM ${namedPlans}`).all();
}

function uniqueName(targets,name,current) {
  if (typeof name !== "string" || !name.trim() ||
      /[\p{Cc}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069]/u.test(name))
    throw new Error("Enter a name on a single line.");
  name = name.trim();
  if (name === current?.original_name) return null;
  const key = name.toLowerCase();
  if (targets.some(r => r !== current && [r.name,r.original_name,r.id].some(value => value.trim().toLowerCase() === key)))
    throw new Error("That name is already in use. Choose another name.");
  return name;
}

export function newAccountName(db,name) {
  return uniqueName(nameTargets(db),name);
}

export function rename(db,mutation,id,nickname) {
  const targets = nameTargets(db);
  const target = targets.find(row => row.id === id);
  if (!target) throw new Error("Choose an account or plan ID from moneyfile accounts --json.");
  if (nickname !== null) nickname = uniqueName(targets,nickname,target);
  const ref = target.type === "account" ? {account_id:id} : {plan_id:id};
  localEvidence(db,mutation,"nickname",id,{...ref,nickname});
  return {...ref,previous_name:target.name,original_name:target.original_name,nickname,name:nickname ?? target.original_name};
}
