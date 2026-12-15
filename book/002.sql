ALTER TABLE rule_versions ADD COLUMN match_direction TEXT NOT NULL DEFAULT 'both'
  CHECK (match_direction IN ('inflow','outflow','both'));
PRAGMA user_version=2;
