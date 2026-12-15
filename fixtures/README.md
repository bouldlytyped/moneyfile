# Two-month spending ledger

All amounts are invented USD activity for October and November 2026. The household has a Robinhood checking account and Gold Card. Studio LLC has a Mercury checking account. The Mercury feed is simulated.

| Posted activity | October | November | Purpose |
|---|---:|---:|---|
| Alder Market, Gold Card | $100 | $150 less a $20 refund | Household |
| Cedar Hardware, Gold Card | $80 | $120 | Household supplies of $60 / $80 and studio tools of $20 / $40 |
| Elm Cinema, Gold Card | $40 | $30 | Household |
| Birch Software, Mercury | $90 | $120 | Business |
| Card payment in both checking and card feeds | $220 | $280 | Transfer |
| Uncategorized check | — | $9 | Awaiting a scope decision |
| Pending cinema authorization | — | $45 | Pending |

The monthly cash flow view counts the $9 check as a household outflow. The spending comparison lists it separately until you confirm its purpose.

| What to check | October | November |
| --- | ---: | ---: |
| Household spending in cash flow | $200 | $249 |
| Classified household spending | $200 | $240 |
| Awaiting review | $0 | $9 |
| Business spending | $110 | $160 |

Both months have $0 income. The paired card payments and the pending authorization contribute nothing. The $40 rise in classified household spending comes from $30 more at Alder Market, $20 more in household supplies and $10 less at Elm Cinema. Assign the check to the household and the classified total rises to $249.

## Run the example

**Open a fresh terminal** so the examples only change the selected file for that session. The commands below use the globally installed package. From a source checkout, replace the path to the fixture builder with `fixtures/test-ledger.mjs` and use `node bin/moneyfile.mjs` for `moneyfile`.

On macOS or Linux, run the following commands.

```sh
demo_dir=$(mktemp -d)
export MONEYFILE_LEDGER_PATH="$demo_dir/fixture.moneyfile"
node "$(npm root --global)/moneyfile/fixtures/test-ledger.mjs" "$MONEYFILE_LEDGER_PATH"
moneyfile location
moneyfile spending 2026-11 --group-by category --summary --json
moneyfile compare 2026-10 2026-11
```

On Windows, use PowerShell.

```powershell
$env:MONEYFILE_LEDGER_PATH = Join-Path $env:TEMP ("fixture-" + [guid]::NewGuid() + ".moneyfile")
$builder = Join-Path (npm.cmd root --global) 'moneyfile\fixtures\test-ledger.mjs'
node $builder $env:MONEYFILE_LEDGER_PATH
moneyfile.cmd location
moneyfile.cmd spending 2026-11 --group-by category --summary --json
moneyfile.cmd compare 2026-10 2026-11
```

Confirm that `location` shows the temporary fixture before you make edits. The builder refuses to replace an existing file. Close the terminal when you finish to return to your usual selection.

For an agent check, start your preferred shell-capable client with the same `MONEYFILE_LEDGER_PATH` and the CLI on its path. Ask “Did our household spend more in November 2026 than October 2026? How much did we spend each month, and what drove the difference?” Compare the answer with the amounts above. No bank login or sync is needed for the fixture.

## Schema decisions exercised here

- `accounts` gives each account a stable ID, owner, kind and default scope. `sources` maps an external account onto it and identifies the primary activity feed.
- `evidence` retains revisions of source records. `activity_observations` carries their normalized account deltas. `current_postings` selects the latest booked interpretation of each transaction.
- `receipt_lines` retains item evidence. `postings` and `classification_decisions` carry the booked amounts, scopes and reasons. A stale split returns the movement to review once.
- `coverage` records account windows with their fetch evidence. Spending compares recorded payments. An unresolved file overlap pauses the comparison until it is resolved.
- Balances, positions, loan terms, goals and forecasts have independent dated records. See the [base schema](../book/001.sql), [V2](../book/002.sql) and [V3](../book/003.sql) rule migrations, [V4 batch migration](../book/004.sql) and [V5 category migration](../book/005.sql).

The report compares two explicit calendar months and a household or business scope. It returns classified totals, signed payee changes, supporting entry references and bounds for unresolved spending. Run `moneyfile explain REF --json` with a supporting reference to inspect the purchase and its source. The standalone CLI regression tests exercise the same comparison and drill-down with `npm test`.
