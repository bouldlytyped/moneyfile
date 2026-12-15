ALTER TABLE rule_versions ADD COLUMN match_min_amount_minor INTEGER CHECK (match_min_amount_minor > 0);
ALTER TABLE rule_versions ADD COLUMN match_max_amount_minor INTEGER
  CHECK (match_max_amount_minor > 0 AND match_max_amount_minor >= match_min_amount_minor);
ALTER TABLE rule_versions ADD COLUMN match_description TEXT CHECK (length(match_description) > 0);
ALTER TABLE rule_versions ADD COLUMN match_description_mode TEXT
  CHECK ((match_description IS NULL) = (match_description_mode IS NULL)
    AND match_description_mode IN ('exact','starts_with','contains'));
PRAGMA user_version=3;
