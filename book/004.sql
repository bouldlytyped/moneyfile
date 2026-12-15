CREATE INDEX posting_details_ref ON posting_details(ref,entry_id);
CREATE INDEX journal_by_change ON journal_entries(change_id,transaction_id);
CREATE INDEX evidence_by_change ON evidence(change_id,kind);
CREATE UNIQUE INDEX one_batch_undo ON evidence(record_key) WHERE kind='batch_undo';
PRAGMA user_version=4;
