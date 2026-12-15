# Working on moneyfile

## Why we're building this

People should be able to organize their finances once and use that work with any agent they choose. Moneyfile does the hard work of gathering, reconciling and maintaining financial records locally. The user owns a portable `.moneyfile` they can name, move, back up, restore and choose how to share.

Imagine switching agents after five years. A bank statement can tell the new agent that the user spent $120 at a hardware store. Only the user knew that $40 was for studio tools and $80 was for the household. Thousands of records and hard-won decisions like that split belong in the file, alongside the evidence. The next agent should be useful on the first question, with no old chat history or retraining.

## How to make product decisions

- **Preserve independence.** Keep the file usable offline. Reading, correcting, importing and backing up existing records should remain possible if an agent, bank feed or hosted service disappears. Preserve history, corrections and rules across upgrades.
- **Give people and agents the same tools.** A person in a terminal and a shell-capable agent use the same standalone CLI. Keep the commands discoverable and the JSON contract stable. A new interface should reuse the engine.
- **Let the agent understand intent and explain results.** Moneyfile computes the numbers in code. A small local model and a hosted model should get the same answer from the same records. Make totals traceable and surface missing coverage, unresolved items and estimates.
- **Handle complexity for the user.** Automate matching and reconciliation where the evidence supports it. Ask for judgment where it matters. Distinguish a one-time correction from a reusable rule. Make changes previewable and mistakes recoverable.
- **Keep financial authority separate.** Moneyfile never initiates payments, transfers or trades. Prefer direct institution connections and request the least access needed. Keep credentials outside the portable file. Be explicit about what an authorized agent can see, change or send to a hosted model. See the [connector policy](DESIGN.md#bank-connector-policy) and [security model](design/security-proposal.md).

When weighing a design, ask whether a fresh agent could open a restored copy, reproduce the answer, explain the user's past decisions and keep working without the previous agent. A backup should carry the user's knowledge without granting bank access.

## Working in this repository

- Start with [the README](README.md) for workflows and [the design](DESIGN.md) for the reasons behind the schema. The [runtime schema](book/001.sql) defines the current format.
- When a decision changes how moneyfile should work, record the reasoning in the design and update the relevant user guidance. Keep these principles focused on lasting goals. Distinguish agreed decisions from ideas still under discussion.
- Preserve source evidence. The [journal writer](book/journal.mjs) turns posted movements into entries that balance on each effective day. Balances, holdings, quotes, loan terms and plans have independent observation dates.
- [The executable](bin/moneyfile.mjs) parses flags and formats results. [The command registry](book/commands.mjs) supplies `describe`, edit previews and `apply`.
- Run `npm test` for schema, connector and end-to-end CLI checks. For hands-on work, [create the synthetic moneyfile](fixtures/README.md) and set `MONEYFILE_LEDGER_PATH` to it. Its two-month example has known answers for spending, refunds, transfers and uncertain classifications.
