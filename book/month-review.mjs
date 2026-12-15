import {postedLines,uncategorized} from "./flows.mjs";
import {normalizeMatch} from "./rule-conditions.mjs";
import {calendarMonth,page} from "./reports.mjs";
import {activeCategories,revision,transactionId} from "./store.mjs";
import {resolveScope} from "./scopes.mjs";
import {possibleMatches} from "./matches.mjs";
import {emptyNote,transactionNotes} from "./notes.mjs";
import {namedAccounts} from "./nicknames.mjs";

// Suggestions are hints only. Require agreement across previous single-payment
// corrections on the same account, with the same payee and direction.
function suggestions(lines,active) {
  const history = new Map();
  const key = r => JSON.stringify([r.account_id,normalizeMatch(r.payee),r.flow,BigInt(r.amount_minor)<0n]);
  for (const r of lines) {
    if (r.ref!==r.transaction_id || !r.user_corrected || uncategorized(r.category_id) || !active.has(r.category_id)) continue;
    const k = key(r);
    if (!history.has(k)) history.set(k,{category:r.category_id,scope:r.scope,example_ref:r.ref});
    const prior = history.get(k);
    if (prior && (prior.category!==r.category_id || prior.scope!==r.scope)) history.set(k,null);
  }
  return r => r.ref===r.transaction_id && !r.user_corrected && !r.split_mismatch ? history.get(key(r)) : null;
}

function reviewItem(line,suggest) {
  const reason = line.flow==="transfer" ? line.confirmed_transfer ? null : "transfer_in_transit"
    : uncategorized(line.category_id) ? "uncategorized" : null;
  if (!reason && !line.needs_review) return;
  const actions = reason==="transfer_in_transit" ? ["matches","transfer","categorize"]
    : reason && line.ref===line.transaction_id ? ["categorize","receipt","loan-payment","matches","transfer"]
    : reason ? ["categorize"] : [];
  return {...line,effective_day:line.day,reason:reason ?? "needs_review",actions:[...actions,"note"],
    suggestion:reason==="uncategorized" ? suggest(line) ?? null : null};
}

function flaggedTransfers(db,notes) {
  if (![...notes.values()].some(n=>n.needs_review)) return [];
  const rows = db.prepare(`SELECT j.transaction_id,l.account_id,l.provider_id,a.name AS account,
    coalesce(a.default_scope_id,'household') AS scope,o.posted_day AS day,coalesce(o.payee,j.payee) AS payee,
    CAST(-o.account_delta_minor AS TEXT) AS amount_minor
    FROM current_entries j JOIN activity_links l ON l.transaction_id=j.transaction_id
    JOIN current_activity o ON o.account_id=l.account_id AND o.record_key=l.provider_id
    JOIN ${namedAccounts} a ON a.id=l.account_id
    WHERE NOT EXISTS (SELECT 1 FROM posting_details d WHERE d.entry_id=j.id)
    ORDER BY day DESC,l.account_id,l.provider_id`).all();
  return rows.flatMap(({provider_id,...row})=>{
    const ref = transactionId(row.account_id,provider_id);
    return notes.get(ref)?.needs_review ? [{...row,ref,note_ref:ref,flow:"transfer",confirmed_transfer:true}] : [];
  });
}

function frequent(lines,field) {
  const groups = Map.groupBy(lines,r=>field==="payee" ? normalizeMatch(r.payee) : r.amount_minor);
  return [...groups.values()].map(rows=>({[field]:rows[0][field],count:rows.length}))
    .sort((a,b)=>b.count-a.count).slice(0,5);
}

function grouped(lines,by) {
  const key = r => JSON.stringify([r.flow,BigInt(r.amount_minor)<0n,
    by==="payee" ? normalizeMatch(r.payee) : r.amount_minor]);
  return [...Map.groupBy(lines,key).values()].map(rows=>{
    const first = rows[0];
    const days = rows.map(r=>r.day).sort();
    const accounts = [...new Map(rows.map(r=>[r.account_id,r.account]))].map(([account_id,name])=>({account_id,name}));
    return {
      ...(by==="payee" ? {payee:first.payee.trim(),common_amounts:frequent(rows,"amount_minor")}
        : {amount_minor:first.amount_minor,common_payees:frequent(rows,"payee")}),
      flow:first.flow,direction:BigInt(first.amount_minor)<0n ? "inflow" : "outflow",
      transaction_count:new Set(rows.map(r=>r.transaction_id)).size,line_count:rows.length,
      total_minor:String(rows.reduce((total,r)=>total+BigInt(r.amount_minor),0n)),
      first_day:days[0],last_day:days.at(-1),accounts,refs:rows.map(r=>r.ref),
    };
  }).sort((a,b)=>b.transaction_count-a.transaction_count || b.line_count-a.line_count);
}

export function review(db,month,flags) {
  const by = flags["group-by"];
  if (by!=null && !["payee","amount"].includes(by)) throw new Error("Group review by payee or amount.");
  const scope = resolveScope(db,flags.scope ?? "all",{report:true}).id;
  const {start,end} = month ? calendarMonth(month) : {};
  const notes = transactionNotes(db);
  const lines = postedLines(db,start,end,scope==="all" ? null : scope);
  const categories = db.prepare(`SELECT id,name,parent_id,kind FROM ${activeCategories} ORDER BY kind,name,id`).all();
  const suggest = !month && suggestions(lines,new Set(categories.map(c=>c.id)));
  const items = [];
  for (const r of flaggedTransfers(db,notes)) {
    if (month && (r.day<start || r.day>end)) continue;
    if (scope==="all" || r.scope===scope) lines.push(r);
  }
  for (const r of lines) {
    const note_ref = r.note_ref ?? r.transaction_id;
    const line = {...r,note_ref,...(notes.get(note_ref) ?? emptyNote)};
    if (flags["needs-review"] && !line.needs_review) continue;
    const item = month ? line : reviewItem(line,suggest);
    if (item) items.push(item);
  }
  items.sort((a,b)=>month ? a.day.localeCompare(b.day) : b.day.localeCompare(a.day));
  const report = {currency:"USD",book_revision:revision(db),scope};
  if (month) report.month = month;
  else {
    const held = page(flags["needs-review"] ? [] : db.prepare(`SELECT h.* FROM open_import_holds h
      JOIN accounts a ON a.id=h.account_id WHERE ?='all' OR coalesce(a.default_scope_id,'household')=?
      ORDER BY day,evidence_id`).all(scope,scope),flags);
    report.held_page = held.page;
    report.held = held.rows.map(h=>({...h,candidates:possibleMatches(db,h.evidence_id).map(row=>row.ref),
      actions:["matches","overlap"]}));
  }
  if (by) {
    const result = page(grouped(items,by),flags);
    return {...report,group_by:by,groups:result.rows,page:result.page};
  }
  const result = page(items,flags);
  return {...report,items:result.rows,...(month ? {categories,page:result.page} : {items_page:result.page})};
}
