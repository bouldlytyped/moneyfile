import {localEvidence,transactionId} from "./store.mjs";

export const emptyNote = {note:null,needs_review:false};

export function transactionNotes(db) {
  const rows = db.prepare("SELECT record_key,payload FROM latest_evidence WHERE kind='transaction_note'").all();
  return new Map(rows.map(r=>[r.record_key,JSON.parse(r.payload)]));
}

export function noteHistory(db,ref) {
  const rows = db.prepare(`SELECT version,change_id,received_at,payload FROM evidence
    WHERE kind='transaction_note' AND record_key=? ORDER BY version`).all(ref);
  return rows.map(({payload,...row})=>({...row,...JSON.parse(payload)}));
}

export function editNote(db,m,ref,input) {
  const note_ref = db.prepare(`SELECT j.transaction_id FROM posting_details d JOIN current_entries j ON j.id=d.entry_id
    WHERE d.ref=?`).get(ref)?.transaction_id ?? ref;
  db.function("movement_id",{deterministic:true},(account,key)=>transactionId(account,key));
  const target = db.prepare(`SELECT j.transaction_id,l.account_id,o.posted_day AS day,coalesce(o.payee,j.payee) AS payee
    FROM activity_links l JOIN current_entries j ON j.transaction_id=l.transaction_id
    JOIN current_activity o ON o.account_id=l.account_id AND o.record_key=l.provider_id
    WHERE movement_id(l.account_id,l.provider_id)=? AND o.status='posted'`).get(note_ref);
  if (!target) throw new Error("Choose a posted transaction or receipt line.");
  const previous = db.prepare("SELECT payload FROM latest_evidence WHERE kind='transaction_note' AND record_key=?").get(note_ref);
  const before = previous ? JSON.parse(previous.payload) : emptyNote;
  const after = {...before,...input};
  if (after.note !== null) {
    if (typeof after.note !== "string" || !after.note.trim() || after.note.length>2000 ||
        /[\p{Cc}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069]/u.test(after.note))
      throw new Error("Use a single line of up to 2000 characters or null to clear the note.");
    after.note = after.note.trim();
  }
  if (typeof after.needs_review !== "boolean") throw new Error("needs_review must be true or false.");
  if (before.note===after.note && before.needs_review===after.needs_review)
    throw new Error("Change the note or needs_review flag.");
  localEvidence(db,m,"transaction_note",note_ref,after);
  return {...target,note_ref,before,after};
}
