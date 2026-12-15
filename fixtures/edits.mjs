import { existsSync } from "node:fs";
import { createLedger, openLedger } from "../book/store.mjs";
import { bookCommand } from "../book/commands.mjs";

export function legacyRules(path, version) {
  const db = openLedger(path);
  try {
    db.exec("DROP INDEX postings_by_category; DROP INDEX rules_by_category; PRAGMA user_version=4");
    if (version === 4) return;
    db.exec(`DROP INDEX posting_details_ref;
      DROP INDEX journal_by_change;
      DROP INDEX evidence_by_change;
      DROP INDEX one_batch_undo;
      PRAGMA user_version=3;`);
    if (version === 3) return;
    db.exec(`ALTER TABLE rule_versions DROP COLUMN match_description_mode;
      ALTER TABLE rule_versions DROP COLUMN match_description;
      ALTER TABLE rule_versions DROP COLUMN match_max_amount_minor;
      ALTER TABLE rule_versions DROP COLUMN match_min_amount_minor;
      PRAGMA user_version=2;`);
    if (version === 1) db.exec("ALTER TABLE rule_versions DROP COLUMN match_direction; PRAGMA user_version=1");
  } finally { db.close(); }
}

export function previewEdit(path, command, input, ...refs) {
  if (!existsSync(path)) createLedger(path).close();
  return bookCommand(command, refs, { input: JSON.stringify(input) }, path).token;
}

export function applyEdit(path, command, input, ...refs) {
  const token = previewEdit(path, command, input, ...refs);
  return bookCommand("apply", [token], {}, path);
}
