import {evidence,transactionId} from "./store.mjs";

function lastFour(value) {
  return /^\d{4}$/.test(String(value)) ? String(value) : undefined;
}

export function bankDetails(provider,row) {
  if (provider==="robinhood") return {
    person:row.person,card_last4:lastFour(row.card_last4),account_last4:lastFour(row.account_last4),
  };
  if (provider==="mercury") return {
    source_type:row.kind,source_status:row.status,merchant_type:row.mercuryCategory,
    category:row.categoryData?.name,category_id:row.categoryData?.id,card_id:row.cardId,
    tracking_number:row.trackingNumber,attachment_count:row.attachmentsCount,
    receipt_compliant:row.compliantWithReceiptPolicy,created_at:row.createdAt,
    check_number:row.checkNumber,nickname:row.counterpartyNickname,memo:row.externalMemo,note:row.note,
  };
  if (provider==="simplefin") {
    const time = row.transacted_at;
    return {
      transacted_at:Number.isSafeInteger(time) && time>0 && time<=8640000000000
        ? new Date(time*1000).toISOString() : undefined,
      memo:row.memo,mcc:row.mcc,
    };
  }
}

export function mergeDetails(previous,fields) {
  const next = {...previous};
  for (let [key,value] of Object.entries(fields)) {
    if (typeof value==="string") value=value.trim();
    if (value===null || value==="") delete next[key];
    else if (["string","boolean"].includes(typeof value) || Number.isFinite(value)) next[key]=value;
  }
  return next;
}

export function recordDetails(db,mutation,stream,key,fields) {
  if (!fields) return false;
  const prior = db.prepare("SELECT payload FROM latest_evidence WHERE kind='activity_details' AND source_id=? AND record_key=?")
    .get(stream,key);
  const details = mergeDetails(prior && JSON.parse(prior.payload),fields);
  if (!prior && !Object.keys(details).length) return false;
  return evidence(db,mutation,stream,"activity_details",key,details).added;
}

function amexFields(payload) {
  const d = JSON.parse(payload).details;
  return {
    ...mergeDetails({},{
      cardholder:d.cardMember,description:d.description,statement_name:d.statementName,extended:d.extended,category:d.category,
      address:d.address,city_state:d.cityState,postal_code:d.postalCode,country:d.country,
    }),
    ...(d.annotations && {annotations:d.annotations}),
  };
}

export function detailReader(db) {
  const latest = db.prepare("SELECT payload FROM latest_evidence WHERE source_id=? AND kind=? AND record_key=?");
  return (stream,key,account,source)=>{
    const row = latest.get(stream,"activity_details",key);
    const amex = source==="file" && latest.get(stream,"amex_details",transactionId(account,key));
    return {...(row && JSON.parse(row.payload)),...(amex && amexFields(amex.payload))};
  };
}

export function detailHistory(db,tx) {
  const movements = db.prepare(`SELECT DISTINCT e.source_id,e.record_key,s.account_id,s.connection_id AS source
    FROM journal_entries j JOIN posting_evidence pe ON pe.entry_id=j.id JOIN evidence e ON e.id=pe.evidence_id
    JOIN sources s ON s.id=e.source_id WHERE j.transaction_id=? AND e.kind='activity'`).all(tx);
  const history = db.prepare(`SELECT id AS evidence_id,kind,version,received_at,change_id,payload FROM evidence
    WHERE source_id=? AND ((kind='activity_details' AND record_key=?) OR (kind='amex_details' AND record_key=?))
    ORDER BY change_id,id`);
  return movements.flatMap(({source_id,record_key,account_id,source})=>
    history.all(source_id,record_key,transactionId(account_id,record_key)).map(({payload,...r})=>({
      ...r,account_id,source,details:r.kind==="amex_details" ? amexFields(payload) : JSON.parse(payload),
    })));
}
