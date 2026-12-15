CREATE INDEX postings_by_category ON postings(category_id,entry_id) WHERE category_id IS NOT NULL;
CREATE INDEX rules_by_category ON rule_versions(category_id,rule_id) WHERE category_id IS NOT NULL;
PRAGMA user_version=5;
