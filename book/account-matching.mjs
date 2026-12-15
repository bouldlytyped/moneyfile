import { namedAccounts } from "./nicknames.mjs";
import { localEvidence, stableId } from "./store.mjs";

export function feedIdentity(account) {
  const provider = account.source ?? "robinhood";
  const external = account.externalId ?? account.id.replace(/^checking:/, "");
  const kind = account.kind ?? (account.id === "gold-card" ? "credit_card" : "checking");
  return { provider, external, kind, source_id: stableId("source", provider, external) };
}

// A file nickname tells us nothing reliable about the bank's account name.
// Ask once per new stream, even if the file only contains older history.
function fileAccountChoices(db, accounts) {
  if (!accounts.length || !db.prepare("SELECT 1 FROM sources WHERE primary_activity=1 AND connection_id='file' LIMIT 1").get())
    return [];
  const files = db.prepare(`SELECT a.id,a.name,a.kind,a.default_scope_id AS scope,
      (SELECT name FROM scopes WHERE id=a.default_scope_id) AS scope_name,
      min(o.posted_day) AS first_day,max(o.posted_day) AS last_day
    FROM sources s JOIN ${namedAccounts} a ON a.id=s.account_id
    LEFT JOIN current_activity o ON o.source_id=s.id AND o.status='posted'
    WHERE s.primary_activity=1 AND s.connection_id='file'
    GROUP BY a.id ORDER BY a.name,a.id`).all();
  const existing = db.prepare("SELECT 1 FROM sources WHERE connection_id=? AND external_key=?");
  const choices = [];
  for (const account of accounts) {
    const { provider, external, kind, source_id } = feedIdentity(account);
    if (existing.get(provider, external)) continue;
    const candidates = files.filter(f => f.kind === kind);
    if (candidates.length) choices.push({ provider, source_id, name: account.name, kind, candidates });
  }
  return choices;
}

function selectionRequired(choices) {
  const command = "moneyfile sync " + choices[0].provider;
  return Object.assign(new Error("Choose an existing file account or a separate new account. Run " +
    command + " in a terminal or pass --input mapping each source_id to a candidate ID or \"new\"."), {
    code: "account_choice_required", choices,
  });
}

// Collect answers outside the write transaction. The writer checks the sync
// revision and recomputes the candidates before making any binding changes.
export async function chooseFeedAccounts(db, accounts, choose) {
  if (!choose) return;
  const choices = fileAccountChoices(db, accounts);
  if (!choices.length) return;
  const answers = {};
  const taken = new Set();
  for (const choice of choices) {
    const candidates = choice.candidates.filter(f => !taken.has(f.id));
    const answer = candidates.length ? await choose({ ...choice, candidates }) : "new";
    if (!answer) throw new Error("Account selection cancelled. No accounts from this provider were saved.");
    answers[choice.source_id] = answer;
    taken.add(answer);
  }
  return answers;
}

export function bindFeedAccounts(db, mutation, accounts, answers = {}) {
  const choices = fileAccountChoices(db, accounts);
  if (Object.keys(answers).some(id => !choices.some(c => c.source_id === id)))
    throw new Error("Unknown or already connected source. Retry sync without --input.");
  const links = new Map(), taken = new Set();
  for (const choice of choices) {
    const answer = answers[choice.source_id];
    if (answer === "new") continue;
    if (!choice.candidates.some(f => f.id === answer)) throw selectionRequired(choices);
    if (taken.has(answer)) throw new Error("Choose a different file account for each bank account.");
    taken.add(answer);
    links.set(choice.source_id, answer);
  }
  for (const choice of choices) {
    const account = answers[choice.source_id];
    if (account !== "new") {
      db.prepare("UPDATE sources SET primary_activity=0 WHERE account_id=? AND connection_id='file'").run(account);
    }
    localEvidence(db, mutation, "account_selection", choice.source_id, { account, provider: choice.provider });
  }
  return links;
}
