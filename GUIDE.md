# Moneyfile user guide

[Install Moneyfile](README.md#install) · [Security model](design/security-proposal.md) · [Sample data](fixtures/README.md)

| I want to… | Start here |
| --- | --- |
| Set up my files | [Create a ledger](#create-a-ledger) · [Open from Finder](#open-a-moneyfile-from-finder) · [Switch or move files](#choose-a-file) |
| Control access | [Passphrases, recovery and agents](#password-protection-and-agent-access) · [Credential storage and headless Linux](#local-credentials-and-headless-linux) |
| Get transactions | [Import a statement](#bring-in-activity) · [Connect a bank](#connect-a-bank) · [Schedule daily sync](#automatic-daily-sync) |
| Check the numbers | [Terminal navigation](#ask-a-question-and-check-the-answer) · [Search transactions](#browse-transactions-from-the-cli) · [Balances, spending and reconciliation](#check-balances-and-spending) |
| Organize spending | [Household and businesses](#separate-a-household-and-multiple-businesses) · [Categories](#change-a-category) · [Payee rules](#remember-a-payee-on-one-account) |
| Edit with the CLI | [Preview and apply](#teach-or-correct-your-moneyfile) · [Scopes](#manage-scopes-from-the-cli) · [Account names](#rename-an-account-or-plan) · [Holdings, loans and plans](#holdings-loans-and-plans) |
| Keep my records safe | [Back up and restore](#back-up-and-restore) · [Share or switch computers](#share-a-copy-or-switch-computers) · [Update or uninstall](#update-or-uninstall) |

Run `moneyfile --help` for command syntax or `moneyfile describe COMMAND --json` for a command's inputs, effects and examples. Replace uppercase placeholders such as `FILE`, `REF` and `TOKEN` with your own values.

## Create a ledger

Choose **Create a new moneyfile** to create an encrypted file. Encrypted files require Node.js 24 LTS (24.16+) or 26.1+. Set and confirm a passphrase of at least 12 characters. Save the recovery key separately and enter it once to confirm. Then choose how to unlock the file.

- **Ask for my passphrase each time** is the default. Press Enter to keep it. The file stays open for this session.
- **Automatically unlock on this computer** saves a local key. Agents and apps with the file and key can read and edit the entire moneyfile. You can [schedule daily sync](#automatic-daily-sync) separately.

You can also run `moneyfile init` from a terminal. Its auto-unlock prompt defaults to No.

To use ordinary SQLite instead, explicitly run `moneyfile init --plain` (Node.js 22.14 or later). Neither form of `init` overwrites an existing file. Imports, syncs and edits never automatically create one. If you already have a file, check `moneyfile status` first.

To look around without sharing financial records, choose **Explore a sample** on the welcome screen or under **Settings**. Press **q** on the sample’s home screen to discard the [two months of fictional activity](fixtures/README.md) and return. You can run `npx moneyfile` without a global install. Use the installed command for scheduled sync and Finder.

Use a user-writable npm prefix on your PATH. If PowerShell blocks script shims, use `npm.cmd` and `moneyfile.cmd`. The JSON argument examples below use POSIX shell quoting. In PowerShell 7.3+ use the PowerShell shim or invoke Node directly for native argument passing. Older Windows shells and batch shims may strip embedded quotes.

## Open a moneyfile from Finder

On macOS, run `moneyfile install-finder` once. This installs `~/Applications/Moneyfile.app` for your user. Double-click a `.moneyfile` in Finder or run `open ~/Moneyfile/my.moneyfile` to start a new Terminal session. Opening Moneyfile.app itself starts the usual Home or welcome screen.

When Moneyfile is the default app, Finder uses its document icon for existing and new `.moneyfile` files, including backups. A custom icon on an individual file takes precedence. Each Mac user sets up Finder separately.

If another app opens the file, select the file in Finder, choose **Get Info → Open with → Moneyfile**, then **Change All**. Run `moneyfile install-finder` again to refresh the launcher and document icons after an update or if the Node executable or CLI moves. To remove the launcher, move Moneyfile.app to the Trash.

On any supported system, run `moneyfile ~/Moneyfile/Household.moneyfile` to open that document in the current terminal. Opening a document directly leaves your saved selection unchanged. Edits still affect the file you opened, so use **Restore a backup** to work on a copy of an archive. Press **q** to quit.

## Choose a file

Open **Settings** on Home to switch files, revisit a recent file, save or restore a backup, move your moneyfile or manage agent access. The initial location is `~/Moneyfile/my.moneyfile` on macOS and Linux or `%USERPROFILE%\Moneyfile\my.moneyfile` on Windows. Press Enter to accept it when creating your first file, or type a different path.

| Command | Result |
| --- | --- |
| `moneyfile location` | Show the full path in this environment before making changes. |
| `moneyfile init ~/Moneyfile/Family.moneyfile` | Create and select a new encrypted ledger. |
| `moneyfile open ~/Moneyfile/Family.moneyfile` | Check an existing file and select it for future commands. |
| `moneyfile recent` | List up to ten local paths with the most recent first. |
| `moneyfile move ~/Moneyfile/Household.moneyfile` | Confirm a move or rename in your own terminal. |
| `moneyfile backup ~/Backups/December.moneyfile` | Save a verified snapshot and keep the current selection. |
| `moneyfile restore ~/Backups/December.moneyfile ~/Moneyfile/Restored.moneyfile` | Create and select a new working copy without overwriting the archive or your original ledger. |

The selection applies to future commands and agents running under the same OS user. Open sessions stay on their current file. Moneyfile keeps recent paths in `recent.json` in the local application data directory. If the selected file goes missing, Moneyfile keeps that path until you choose another one.

**Before moving**, finish imports, syncs and agent jobs and close other sessions. The move command verifies a copy at a fresh path, turns off daily sync, removes old local bank logins and auto-unlock, selects the copy and removes the original. Existing backups stay in their original folder. Review [backup settings](#back-up-and-restore), reconnect banks and opt into auto-unlock again if desired. If you only want another copy, use `backup`.

**For agents and scripts**, set `MONEYFILE_LEDGER_PATH` to pin a particular file regardless of the last selection. While pinned, `init` works at that path and file switching is disabled. Unset the variable to resume the saved selection. Check `moneyfile location --json` from the agent's environment.

```sh
export MONEYFILE_LEDGER_PATH="$HOME/Moneyfile/Household.moneyfile"
```

```powershell
$env:MONEYFILE_LEDGER_PATH = Join-Path $HOME 'Moneyfile\Household.moneyfile'
```

For Dropbox or iCloud Drive, [share a completed snapshot](#share-a-copy-or-switch-computers). Moneyfile cannot merge concurrent edits.

## Password protection and agent access

Open `moneyfile`, choose **Settings → Agent access** and press Enter. Choose **Turn on auto-unlock** and enter your passphrase once more to confirm. Moneyfile saves the encryption key using your system credential store. The file stays encrypted. Future terminal opens, ordinary CLI commands and local agents all use the same setting for this file at this path. Bank setup and security changes can still require your passphrase.

Choose **Turn off auto-unlock** on the same screen to remove the saved key. This leaves the current session open and your bank connections intact. New interactive sessions will ask for your passphrase. The terminal commands below use the same controls.

| Command | When to use it |
| --- | --- |
| `moneyfile status --json` | Check the path, encryption, remembered access, sync health and daily schedule without unlocking or showing balances. |
| `moneyfile protect` | Encrypt an existing plain file in place. Previous plaintext copies and cloud history remain readable. |
| `moneyfile remember` | Enter the passphrase once to save full read and write access locally for this file at this path. |
| `moneyfile forget` | Remove the saved key for the configured path. Open processes, copies of the key and other computers are unaffected. |
| `moneyfile rekey` | Use the current passphrase to replace the encryption key, passphrase and recovery key. |
| `moneyfile recover` | Use the recovery key to replace all three if you forgot the passphrase. |

Finish imports, syncs and agent jobs before protecting or replacing keys. Both replacement commands ask you to save a new recovery key and choose again whether to remember access. Older backups retain their original credentials. Keep those credentials if you need to restore them. If every key and the passphrase are lost, there is no reset service.

**Remembered access is full ledger access.** Any software able to use the saved key and the file can read and change it. Only enable it on a trusted computer. The operating system and your agent's sandbox can still require their own permissions. A hosted chat needs a tool on the computer and can receive whatever the tool returns. Keep credentials out of chat. An agent that can change the installed code could capture your next passphrase. Keep the installation outside untrusted writable workspaces.

With auto-unlock off, each new interactive command that opens an encrypted file prompts for the passphrase. JSON and piped commands return `locked` when the key is unavailable. They never ask the agent to supply it. A different path or computer needs its own `remember`. If moving a file outside Moneyfile, run `forget` at the old path first. If `status` reports `changed`, check which file is there before clearing the old enrollment. An `unknown` state means the CLI couldn't verify local access.

### Local credentials and headless Linux

| System | Credential storage | Local registration and lock files |
| --- | --- | --- |
| macOS | Keychain | `~/Library/Application Support/moneyfile` |
| Linux | An unlocked Secret Service on the user D-Bus session | `$XDG_DATA_HOME/moneyfile` or `~/.local/share/moneyfile` |
| Windows | Credential Manager holds a wrapping key for each encrypted local record | `%LOCALAPPDATA%\moneyfile` |

Keep the application data directory private and local. Only move the ledger or its verified backup. On a new computer, choose the new path, run `moneyfile verify` in a terminal using the original passphrase, then optionally run `moneyfile remember` and reconnect banks. Use the same path spelling across sessions. The ledger needs no conversion.

**Linux without a desktop** can run imports, reports, backups and edits in a terminal with just the passphrase. For unattended commands across sessions, run a persistent user D-Bus and Secret Service such as GNOME Keyring under a dedicated OS account. Give each job that account's home, data directory, ledger path and `DBUS_SESSION_BUS_ADDRESS`. Unlock the service through the host's login or secret provisioning system. A new private bus for each job will not share an unlocked service.

For an interactive server session with an existing user bus, install GNOME Keyring and use Bash with tracing off. The [daemon's unlock option](https://manpages.debian.org/testing/gnome-keyring/gnome-keyring-daemon.1.en.html) reads its own password from stdin and can create a new login keyring. Use a strong, nonempty keyring password separate from your moneyfile passphrase.

```bash
(
  set +x
  unset key
  read -rsp 'Keyring password: ' key && printf '\n' && [ -n "$key" ] || exit 1
  printf %s "$key" | gnome-keyring-daemon --unlock --components=secrets
)
moneyfile remember
moneyfile verify --json
```

Repeat the last check from the agent's environment. The service must be unlocked again if it stops or locks, including after reboot. A machine without an available store cannot save credentials. Moneyfile never falls back to a plaintext file or the volatile kernel keyring. Do not put passwords or recovery keys in arguments, environment variables, scripts or chat.

## Bring in activity

Run `moneyfile import FILE` in a terminal to choose an account, preview the rows and confirm. For an agent or script, pass `--json` and identify the account. Use `--kind` when creating one. Piped and JSON imports default to preview.

```sh
moneyfile import activity.xlsx --account "My Amex" --kind credit_card --preview --json
moneyfile import activity.xlsx --account "My Amex" --kind credit_card --apply --json
```

| File | How Moneyfile reads it |
|---|---|
| CSV | Supply a date, description and signed amount or separate debit/credit columns. For signed amounts, use `--spending-sign positive` or `negative` to identify the sign of a purchase. Export complete days so identical purchases without IDs can be counted correctly. |
| OFX or QFX | One USD account per file. Bank transaction IDs identify repeat rows, and Moneyfile remembers the account binding. |
| Amex activity XLSX | Export with additional transaction details enabled. The Reference column can match a Quicken import for the same card. Matching dates and amounts enrich the purchase with merchant details and tags. Conflicts stop the import. |

When available, Moneyfile keeps separate CSV payee, merchant, memo, check number, category and transaction date fields. OFX and QFX can also supply a reference number, transaction type and the original timestamp with its offset. Reimport the same export to add missing fields. Check the preview for updated source details. The original amount, posting date and classification stay in place.

For a backfill, select the existing account. An overlapping file row can be held for review. Use `review` to see candidates and `overlap` to include a distinct purchase or confirm a duplicate. A transaction file alone provides neither a closing balance nor proof that every day is covered.

**Already imported this account before connecting the bank?** On the first sync, Moneyfile offers file accounts of the same type. Choose the existing account even if you gave it a different name. Linking keeps its ID, name, spending scope and history. Choose **Keep separate** for a genuinely different account. If unsure, cancel and check the accounts before retrying. Accounts already connected as separate feeds stay separate.

After linking, check `moneyfile review` for held file rows. Confirm a duplicate only when the two observations describe the same purchase. The `overlap` preview shows the resulting lines, including any restored receipt split or correction. A later change in the bank date or amount can reopen a match.

In JSON mode, `account_choice_required` lists the new feeds and candidate file accounts before that provider saves any rows. For `sync --json`, check each item in `errors`. Ask the owner which accounts match. Retry the named provider with `--input` mapping each returned `source_id` to a candidate `id` or `"new"`. For example, replace the placeholders in `moneyfile sync robinhood --input '{"source_…":"file:…"}' --json`. Subsequent syncs remember the selection.

### Connect a bank

**Moneyfile never initiates payments, transfers or trades.** Its bank connectors only retrieve financial information. Edits you make in Moneyfile stay in your ledger.

Open **Connections** on Home and choose how to reach your bank.

- **Robinhood and Mercury** have their own servers that support the Model Context Protocol (MCP). Moneyfile uses them to sync directly. Sign in with the provider in your browser. You can sync without an AI agent.
- **Other banks** can connect through [SimpleFIN Bridge](https://bridge.simplefin.org/), a separate paid service that shares balances and transactions with Moneyfile through a read-only connection. [Check whether your bank is supported](https://beta-bridge.simplefin.org/search-institutions) before signing up. Moneyfile currently imports USD checking, savings and credit card accounts through Bridge. You can also import a statement without a subscription.

Some providers grant more access than Moneyfile uses. When you connect or reconnect, [Robinhood](https://robinhood.com/us/en/support/articles/onboarding-an-external-agent/) may grant permission to trade in a separate Agentic account. Moneyfile never uses that permission. `moneyfile connections --json` shows the full [connector policy](DESIGN.md#bank-connector-policy) offline. It does not check your live permissions at the bank.

Bank access belongs to one moneyfile at one path on this computer. **Disconnected** means this file has records from the bank but no local login. **Not set up** means Moneyfile found neither. Checking this list works offline.

Choose **Connect** for a new bank. **Reconnect** restores missing access or renews a rejected login. It keeps your account history. Use **Sync** for routine updates. Encrypted files require the passphrase for login, adding SimpleFIN accounts and disconnect, even with remembered access.

- **Robinhood and Mercury** open your browser. Finish signing in, then return and press Enter on **Sync Robinhood** or **Sync Mercury**. This refreshes just that bank. Robinhood supports one login per file on this computer. Mercury supports a login for each business.
- **SimpleFIN** syncs during setup. Sign in to [SimpleFIN Bridge](https://bridge.simplefin.org/), choose **New App Connection**, name it **Moneyfile**, create the connection and copy the setup token. Paste it at the hidden prompt in your terminal and press Enter. Choose an account type for each account you want to import. After sync, **View accounts** opens the account list. Select an account and press Enter to see its transactions.

If the default browser cannot launch, Moneyfile prints a private authorization link in your terminal. Linux desktop launch uses `xdg-open`. For a headless SSH session, open a second terminal on your workstation and run `ssh -N -L 127.0.0.1:PORT:127.0.0.1:PORT user@server`, substituting the displayed port in both places. Open the link locally, then close the tunnel after login. The callback listens only on loopback. Never post the link or callback in chat.

If you stop after saving the SimpleFIN login, choose **Add accounts** to finish setup. To add accounts later, link them in Bridge and run **Sync SimpleFIN**. Moneyfile refreshes existing accounts and offers **Add accounts** when it finds unlinked USD accounts. Skipped accounts stay out of your file until you select them.

If you used the pre-release shared logins or the old fixed Mercury login slots, reconnect each bank or business. Moneyfile ignores those old credentials and leaves them untouched. Revoke old grants at the provider if you no longer use them.

The same actions are available in the shell.

| Command | What it does |
|---|---|
| `moneyfile connections` | List providers, access, logins and account counts on this computer. This works offline with an unlocked ledger. Use `--json` for agents. |
| `moneyfile connections mercury` | See each company's login status and accounts. You can also inspect `robinhood` or `simplefin`. |
| `moneyfile disconnect mercury` | Stop syncing one Mercury business or all of them on this computer. Encrypted files require the passphrase even with remembered access. |

`saved` means a local credential exists. The bank can still require a new login. For `mixed`, inspect the provider to see which login needs attention. For `missing`, reconnect. For `unknown`, check access to your credential store. For `changed`, confirm the file is the one you intended, then disconnect that registration and reconnect.

For another Mercury business, choose **Add login**. If a login needs attention, choose **Manage logins** and select the business to reconnect. The same options are available by repeating `moneyfile login mercury` in the shell. One **Sync Mercury** refreshes all connected companies.

Counts use the last known account list for each login. The summary shows an unavailable count (`null` in JSON) when that list is incomplete or a credential needs attention. Account names come from the ledger after sync. Running a historical statement check leaves the current list intact.

**Disconnect** removes the saved login for this file from this computer. Your accounts, transactions, rules and SimpleFIN account selections stay in the file. Other files and devices are unaffected.

Disconnecting leaves the permissions you granted unchanged. You can revoke access separately in the [Robinhood app](https://invest.robinhood.com/us/en/agents/external-agents/), Mercury or SimpleFIN Bridge. `moneyfile forget` only removes the remembered file key.

The `move` command disconnects local bank logins. If moving the file by hand, disconnect its banks at the old path first. Connect again after a move, when opening a backup at another path or on another computer, or after replacing the file. `protect`, `rekey` and `recover` replace the file, so existing registrations will show `changed`.

Start login or account selection in an interactive terminal. Run `moneyfile sync` to refresh connected banks and selected SimpleFIN accounts, then update prices for current stock and crypto holdings. It uses the locally saved credentials, fetches each distinct symbol once, and reuses recent quotes (one hour for stocks, five minutes for crypto). Manual property estimates are updated with `moneyfile asset`. If a provider fails, sync continues with the others and reports the error. To refresh a single connection, pass its name. For example, `moneyfile sync robinhood` refreshes all accounts from Robinhood together, including the Gold Card. Use `moneyfile sync stocks` or `moneyfile sync crypto` to refresh prices for just those holdings. Use `moneyfile sync --json` for per-source results.

| Source | Setup and refresh |
|---|---|
| Robinhood | `moneyfile login robinhood`, then `moneyfile sync robinhood`. Reads checking, savings, Gold Card activity and brokerage holdings. Review the bank's consent screen, which can grant trading authority for the separate Agentic account. The CLI calls read tools. [Robinhood permissions](https://robinhood.com/us/en/support/articles/onboarding-an-external-agent/) |
| Mercury | `moneyfile login mercury` once per business, then `moneyfile sync mercury`. Sync fetches posted activity across authorized businesses, initially up to 90 days per account, then 30 days with catch-up after a gap. Supply a month, e.g. `moneyfile sync mercury 2026-11`, to check activity against that closed statement. [Mercury authorization](https://docs.mercury.com/docs/connecting-mercury-mcp) |
| SimpleFIN | Run `moneyfile simplefin connect`, paste the setup token at the hidden prompt and choose accounts to sync. Use `moneyfile sync simplefin` to refresh or `moneyfile simplefin accounts` to add accounts from Bridge. |

Robinhood normally requests 90 calendar days on first sync and refreshes the last 30 thereafter, extending the window for an earlier sync or older pending activity. SimpleFIN requests 45 days. Available history depends on the institution.

### Set up market prices

Open **Connections** on Home and choose a provider.

- **Alpha Vantage** requires your own key for stock prices. [Get an Alpha Vantage API key](https://www.alphavantage.co/support/#api-key), choose **Set up API key** and paste it at the hidden prompt.
- **CoinGecko** can refresh crypto prices without a key. To use a [CoinGecko Demo key](https://www.coingecko.com/en/api/pricing), choose **Set up API key**.

Press Enter to save or leave the prompt blank to cancel. **API key saved** means Moneyfile has stored the key locally. Choose **Sync prices** to refresh just that provider’s prices for the open file. The provider receives the stock symbols or coin IDs it needs for the lookup. A recent cached price can skip the request.

Each key is shared across your moneyfiles under your user account on this computer. **Replace API key** changes it for all of them. Backups carry recorded prices. Set up the key again on a new computer.

In a terminal, use `moneyfile quotes setup alphavantage` or `moneyfile quotes setup coingecko` for the same hidden prompt. Run `moneyfile sync stocks` or `moneyfile sync crypto` to refresh holdings, or `moneyfile quotes AAPL coin:ethereum` for individual prices.

## Automatic daily sync

Automatic sync starts **off**. Open **Sync → Automatic sync** to choose a local time, mute alerts or turn the schedule off. **Sync → Sync health** shows the last attempt and last success for each provider. Run **Sync → Sync now** once to finish any account choices. For encrypted files, first [enable auto-unlock](#password-protection-and-agent-access) on a trusted computer. This grants local agents with access to the saved key full read and write access too.

| Command | What it does |
| --- | --- |
| `moneyfile schedule daily --time 06:00` | Schedule connected banks and holding prices for 6 a.m. local time. The first schedule defaults to 06:00 with notifications on. |
| `moneyfile schedule daily --notifications off` | Mute desktop alerts and keep the existing time. Use `on` to restore alerts. |
| `moneyfile schedule status --json` | Show the configured time, next planned run, previous scheduled attempt, previous scheduled success and any issues. |
| `moneyfile status --json` | Include local provider health from both manual and scheduled syncs when available. |
| `moneyfile schedule off` | Remove this file's schedule on this computer. Manual sync remains available. |

Moneyfile uses a macOS LaunchAgent, a Linux systemd user timer or Windows Task Scheduler. The job runs under your OS account. Keep Node, Moneyfile and the ledger accessible to that account. On Linux, the job also needs the same user data directory, D-Bus session and unlocked Secret Service as your shell for saved credentials. Linux desktop alerts use `notify-send`. If the OS blocks notifications, check Settings for the result. After moving the CLI or Node executable, run `moneyfile schedule daily` again to update the installed job.

A missed run can catch up when the computer wakes or you next sign in. Several missed days produce one refresh. A temporary failure gets two retries, after one minute and then five more minutes, for affected providers only. An expired login, missing linked account or account choice calls for your attention. The desktop alert omits bank names, paths, amounts and account details. Reconnect a bank in **Connections** or choose **Sync → Sync now** to review matches. Other providers can keep updating.

Each job stays with the file and computer where you enabled it. Switching the active moneyfile leaves existing schedules alone. A missing or replaced file, or unavailable auto-unlock, blocks the job. After moving the file with `moneyfile move`, reconnect banks and enable the schedule again. Before moving a file outside Moneyfile, turn off its schedule. To disable a job for a missing file, set `MONEYFILE_LEDGER_PATH` to its original absolute path and run `moneyfile schedule off`. For a synced folder, schedule only one computer and avoid concurrent edits.

**Checking freshness.** Before giving a current answer, check `moneyfile status --json` and the report's coverage. Each entry in `sync` gives a provider, last attempt, last full success and any action needed. Stock and crypto refreshes are separate. A source is stale after 36 hours without a full success or when none is recorded. Missing local history means freshness is unknown. A successful refresh can still contain older prices or incomplete statement coverage. Local sync history begins with this version and stays on this computer. A backup keeps the original financial evidence.

## Ask a question and check the answer

Run `moneyfile` in a Unicode terminal with ANSI support such as Windows Terminal, using Node.js 24 or later for the TUI. With redirected input or output or `TERM=dumb`, the bare command shows help. Use ↑/↓ to select, Enter to open, Esc to go back one screen and q to quit. Press ? on Home for the command guide. Text help is available with `moneyfile --help`.

Home displays a five-line logo when it has 42 columns inside the margins and 20 rows. For a screen reader or a font that misaligns the lines, set `MONEYFILE_PLAIN_LOGO=1` to show `moneyfile` on one line at any size. Set `NO_COLOR=1` to turn off terminal colors.

- **Balances** shows [net worth](#check-balances-and-spending), assets, debts and the dates of the underlying values. Press **n** to [add a manual account](#holdings-loans-and-plans) or **z** to show or hide zero balances. Unknown balances stay visible as a dash. Press Enter on a bank or card account with activity to browse its transactions. Other rows open holdings, recorded values or plan details. Press **r** in any of these views to rename the account or plan. Enter previews the change, Enter again saves it and Esc cancels. Leave the field blank to restore the original name. `moneyfile accounts --tui` starts here.
- **Transactions** shows activity across accounts, newest first. This list and individual accounts open on **All**, with posted and pending activity. Use Page Up/Page Down to move a screen at a time or Home/End to jump. Moneyfile reads more rows from your local file as you scroll. Press Enter on a movement for details and **h** for the history of a posted transaction. Esc returns to the list.
  - Press **Tab** once for **Uncategorized** and **Shift+Tab** to return to **All**. Press **c** to assign a category. A split appears once and stays in the list until every line has a category.
  - Keep pressing **Tab** for **Transfers** (unmatched payments), **Overlaps** (possible duplicates) and **Flagged**. Press **m** to compare matches, confirm a one-sided transfer or resolve an overlap. You can keep an import as a separate payment or mark it as a duplicate. Press **u** on a matched transfer to separate the payments again.
  - Press **/** to search by payee and **Enter** to apply the search. Switching tabs keeps the search. Press **Esc** to clear it and stay on the current tab.
- **Trends** compares monthly income, spending and net cash flow, newest first. Press **c** to [follow one category over time](#follow-a-category-over-time) or **Enter** for the selected month’s breakdown. Use **←/→** to change months. Open a category to see payments and receipt lines, then open a payment to correct it. **Esc** returns one level at a time. Press **s** to manage scopes. With more than one scope, **Tab** switches between them and **All** combines them.
- **Sync → Sync now** starts a refresh. Watch the active service, account or price lookup as it runs. If a bank account could match a statement import, choose the existing account or keep it separate. Esc cancels that provider's sync. The result lists refreshed accounts, missing connections, provider errors, holding value changes and prices fetched or reused. If a bank needs attention, press Enter on **Manage connections** to highlight it. Esc returns to Home.
- **Connections** lets you [connect a bank](#connect-a-bank), [set up market prices](#set-up-market-prices), refresh one provider, inspect bank logins and accounts or disconnect a bank. When you create an empty file, this is the first item on Home.
- **Settings** shows the current file path and lets you switch files, manage backups and [change agent access](#password-protection-and-agent-access).

The **Connections** row on Home shows the most recent saved update. Open it for separate bank sync, price fetch and statement import times in local time. A price refresh can change net worth while the bank time stays the same. Reusing cached prices leaves the fetch time unchanged. The sync result shows which accounts refreshed and the market date of each price.

## Separate a household and multiple businesses

A scope groups activity for reporting. Each account has a default scope. Categories are shared. For example, you can track **Software** separately for a household and two businesses without creating three categories.

- In **Trends**, press **s** to see the scopes. Press **n** to create one or **r** to rename the selected scope. Enter previews the name, then Enter saves it. Renaming keeps the same accounts, rules and historical activity together.
- Open a bank or card account in **Balances** and press **s**. Select a scope or press **n** to create one for the account. If Mercury supplies a business name, **b** can use it to create a scope. For a second account at the same company, select the scope you already created.
- Check the list of existing payments that will move. Enter applies the default to those payments and future activity. Moneyfile makes a backup first. Explicit scope choices, rule assignments, receipt splits and transfers stay intact. Esc cancels.
- To record a business purchase on a personal card, open the payment, press **c**, and use **Tab** to choose the business. You can also set a different scope for each line on a receipt.
- In the monthly report, **Tab** moves forward and **Shift+Tab** moves back. **All** combines each recorded line once, including when a receipt spans multiple scopes. You can use **All** only in reports.

### Change a category

Press **c** on a posted transaction in the list or its details. For a split receipt, choose a line first. Use **←/→** to switch between Expense and Income, **↑/↓** to choose a category and **Tab** to switch scopes. Press **n** to name a new category. While entering the name, **↑/↓** switches its type. Choose **Uncategorized** to clear a category. Press **m** to look for the other side of a payment or **t** to mark a transfer directly.

Press **Enter** to preview your choice. Press **Enter** again to save just that change, or **Esc** to go back. Pending authorizations and held imports become editable once posted and included. Correct a mismatched split before categorizing it.

### Remember a payee on one account

On the preview, press **r** to see a rule for past and future transactions. Moneyfile starts with the selected payment’s direction. For example, choose Ticketing income for a Stripe deposit on Business checking. **Money in only** leaves Stripe charges alone. You can remember a separate category for those charges.

Use these keys in the rule preview. Each key updates the preview. Press it again to undo that choice.

| Key | Match |
| --- | --- |
| **a** | Only this amount. For example, remember $70 Venmo payments for lessons and leave other amounts alone. |
| **m** | Only this bank description, when available. |
| **d** | Both directions, useful when a purchase and its refund should share a category. |

Check the account, category, scope and affected payments. **Enter** saves the rule and applies it to the listed transactions together. **Esc** returns to the single change.

Moneyfile matches the full payee name on that account, ignoring case and surrounding spaces. Stripe Express and Stripe on another account stay separate. Other manual choices, receipt splits, loan allocations and transfers are protected. Later syncs and imports use saved rules locally, even without an agent. Choosing the same conditions again updates that rule. Remembered rules with amount or description conditions take priority over those without. Within each group, a single direction takes priority over both. Conflicting choices at equal priority need a decision. Find them with `moneyfile review`.

**Upgrading an older file.** Applying a standalone rule edit on V1 or V2 upgrades the file to V3. Applying a batch on V1 through V3 upgrades it to V4. Applying a category rename, archive, restore or merge upgrades an older file to V5. Each upgrade saves a verified backup first. Update Moneyfile on every computer that uses it. Older versions cannot open the upgraded file. Reading and previewing leave the file unchanged. Existing rules keep their conditions. Check `moneyfile rules --json` and [disable](#teach-or-correct-your-moneyfile) any broad rule you no longer want. A narrower rule leaves the broad rule active for other payments.

### Read-only classification tools

For a shell agent, use `moneyfile transactions --compact --json` to find the posted transaction ID. Inspect related activity before suggesting a category.

```sh
moneyfile context TRANSACTION_ID --match payee --json
moneyfile context TRANSACTION_ID --match amount --json
moneyfile context TRANSACTION_ID --match nearby --json
```

These look for earlier posted account sides. Omit `--match` to combine earlier matches by payee, absolute amount or proximity. Each row lists its reasons for inclusion. Choose `payee` for the same displayed payee, `amount` for the same absolute value, `nearby` for the preceding five minutes, `day` for earlier on the same observed day, or `all`. Add `--account` to distinguish two sides of a transfer. Page with `--limit` and `--offset`. The result includes weekdays, notes, split lines, opposite-amount matches and elapsed seconds where both timestamps are known. For exact ratios, `exact_ratio_bps` is the target divided by the earlier signed amount times 10,000. For example, 300 means 3%. A matching ratio or merchant alone cannot establish purpose.

### Browse transactions from the CLI

You can pass a month, a day, or two inclusive endpoints directly. For example, `moneyfile transactions 2026-11 --json` is equivalent to `moneyfile transactions --from 2026-11-01 --to 2026-11-30 --json`. For balances, `moneyfile net-worth 2026-11-30 --json` uses the same cutoff as `--as-of 2026-11-30`.

```sh
moneyfile transactions --account "Robinhood Gold Card" --from 2026-11-01 --to 2026-11-30
moneyfile transactions --account "Robinhood Gold Card" --status uncategorized
moneyfile transactions --payee "Cedar" --amount-minor=-12000 --json
moneyfile transactions --status review --limit 25 --offset 0 --compact --json
moneyfile transactions --transaction TRANSACTION_ID --details --json
```

For an agent with a small context window, start with `moneyfile describe --guide`. Use `moneyfile describe transactions --json` for the supported flags and types. Add `--compact` to shorten each JSON row while keeping account and line references, notes, review flags and held evidence IDs. Omit it for timestamps, versions, account defaults and the full evidence IDs. Follow `page.next_offset` until it is null before totaling a list.

Choose a transaction account by ID or unique name from `moneyfile accounts --json`. Dates include both endpoints. Payee search matches part of a name, ignoring case. Use `--category ID` to find transactions with any matching line. The default list includes posted and pending activity. Use `--status posted` or `pending` for posting status. The transaction filters correspond to `--status uncategorized`, `unmatched`, `held` and `flagged`. Use `--status review` to combine the lists. A flagged payment can also be uncategorized and appears once in the combined list.

Each row shows the **change to that account** in signed USD cents (`amount_minor`). A $120 card purchase is -12000, a $20 refund is +2000, and a matched card payment appears on both accounts with opposite signs. A split purchase appears once at its full amount. Its expense lines use positive cents for purchases and negative cents for refunds. For a booked transaction, pass `transaction_id` to `moneyfile explain` for the evidence and use a line's `ref` for a correction. For spending totals, use `moneyfile spending`.

### Inspect transaction details

Open a transaction in the terminal, or add `--details` to `moneyfile transactions` for a selected account, payee, date range or transaction. In JSON each row has a `details` object. Fields depend on the provider and the individual movement.

| Source | Examples |
|---|---|
| Robinhood | Person and last four digits of the card or account. The person label alone cannot establish who authorized a purchase. |
| Mercury | Bank category, merchant type, original payment kind, card ID, tracking number, receipt status and attachment count. |
| SimpleFIN | Transaction time, memo and merchant category code when supplied. |
| Amex workbook | Card member, statement name, extended details, location, category and annotations. |

Bank labels and memos are separate from your categories and notes. `day` remains the reporting day. SimpleFIN's `details.transacted_at` can be earlier than the posting date. File rows use noon UTC as a placeholder in `occurred_at`. Check `details.posted_at` for the original OFX timestamp.

Details travel with backups. `moneyfile explain REF --json` includes `detail_history` for individual transactions. A matched transfer keeps the original details for each account. Avoid sharing detailed output when a summary will do. Sync adds details for the transactions the provider returns during its usual refresh window.

### Check balances and spending

Run `moneyfile accounts` for net worth, followed by cash, investments, property, credit cards, loans and plans. Property and vehicle estimates appear under **Property and other assets**. Card debt appears as a negative balance. The overview hides zero-balance accounts and keeps accounts with unknown balances visible. Use `moneyfile accounts --details` for the full list, holdings and loan terms. The overview labels statement closing balances and values recorded investment positions using locally stored quotes or reported NAVs. For mixed quote dates it shows the oldest contributing price date. A dash means no balance or complete valuation is available.

```sh
moneyfile accounts --json
moneyfile spending 2026-11 --scope household --summary --json
moneyfile spending 2026-11 --scope business --group-by category --summary --json
moneyfile trends --scope all --json
moneyfile compare 2026-10 2026-11 --scope business --summary --json
moneyfile explain REF --json
moneyfile reconcile 2026-11 --json
moneyfile verify --json
```

Use `--summary` to omit payees, account names and transaction details. Omit the flag to see the full report. Spending and comparisons account for posted purchases, refunds, transfers and receipt splits. Follow the returned `explain_ref` to see contributing lines, then a line reference to see its source evidence and classification. Report references are tied to a moneyfile revision. Rerun the report after an edit. Detail commands accept `--limit` and `--offset`. Spending totals cover the whole period.

**Balances** shows your share of assets and debts. The right column shows each account’s contribution to **Net worth**. Debts are negative. Shared accounts show your percentage and the full value. Assets and debts include any transfer in transit counted by the report. Savings goals and expected expenses appear separately.

Check rows marked **Missing balance** or **Missing price**. Accounts without a usable value appear under **Not included**. A partly priced account contributes the amount Moneyfile can calculate.

Dates describe the value shown. **Prices** gives the earliest price date used for an account. A mortgage marked **Manual principal** uses the principal you recorded on the date shown. Sync refreshes bank feeds and quotes. To update a manual mortgage, record the new balance with `moneyfile plan` using the same loan name. Use `moneyfile net-worth --json` for all observation dates and coverage details.

The monthly report counts posted money in as income and money out as spending, including uncategorized payments. Recognized refunds reduce spending. Net is income minus spending. Transfers, credit card payments, pending charges and held imports stay out. If a description leaves the purpose unclear, open the transaction and check its type. A new category or rule can correct the type. A split contributes only its relevant lines to each scope.

Use `moneyfile trends --scope household --json` to compare monthly income, spending and net. The `months` array runs from the latest posted month to the earliest across the file. Months with no recorded cash flow in the selected scope show zero. Each row includes an `explain_ref` for `moneyfile explain`.

Use `moneyfile spending YYYY-MM --scope household --group-by category --summary --json` for the same totals as the TUI. Use a scope name, its stable ID or `all` for the combined report. Read `cashflow.income_minor`, `cashflow.spending_minor`, `cashflow.net_minor` and `cashflow.categories`. Pass `cashflow.explain_ref` to `moneyfile explain` for the contributing lines.

Spending and comparisons use the posted transactions in your moneyfile. You can compare a month in progress or activity from a feed that offers limited history. If an import is on hold as a possible duplicate, resolve it in **Transactions → Overlaps** before comparing the affected months. Sync reports connection errors, and `moneyfile reconcile` checks transactions against any statements you have recorded.

For compatibility, `classified_minor`, `by_category`, the top-level `explain_ref` and `compare` still use the original classified spending measure. This can differ from monthly spending when a payment has only an inferred type. Omitting the month in the CLI uses the last 30 days.

Reconciliation runs after imports and syncs and works offline on demand. A closed statement with matching balances and a matching transaction roster is `reconciled`. Balances alone can establish `balance_agrees`. Missing evidence or an open period yields `awaiting_evidence`. A `discrepancy` identifies a difference in money or statement membership. Use `moneyfile describe statement --json` to enter independently observed balances and an optional roster.

## Teach or correct your moneyfile

Run `moneyfile review --json` to see uncategorized payments, unmatched transfers, flagged payments and possible duplicates. A suggestion shows the category, scope and example reference when previous corrections agree for that payee, account and direction. Use `moneyfile review YYYY-MM --json` to inspect the month, including categorized lines.

```sh
moneyfile review --scope household --group-by payee --json
moneyfile review --group-by amount --limit 20 --json
moneyfile review 2026-11 --scope business --group-by payee --json
```

Groups with the most transactions come first. Each group includes the dates, accounts, signed total in cents, transaction and line counts and all contributing `refs`. Payee groups ignore case and outer whitespace and show the five most common amounts. Amount groups use exact line amounts and show the five most common payees. Purchases are positive, refunds negative. Income, expenses and transfers stay separate. A receipt split across scopes contributes only the relevant lines. Pagination applies to complete groups. Held imports appear separately by account scope.

### Transaction notes and follow-up

Open a posted transaction and press **n**. Enter a note, use **↑/↓** to toggle the flag and press **Enter** to preview. Press **Enter** again to save. Find flagged payments in **Transactions → Flagged**, even after assigning a category. The flag has no effect on totals.

```sh
moneyfile note REF --input '{"note":"Check against the original receipt","needs_review":true}' --json
moneyfile apply TOKEN --json
moneyfile transactions --needs-review --json
moneyfile review --needs-review --scope household --json
moneyfile note REF --input '{"needs_review":false}' --json
```

Use `note_ref` from `transactions` or a line `ref` from `review`. All lines of a receipt share one note. Each side of a matched transfer keeps its own. Use `transactions` for one row per account movement or `review` for the individual lines. Each note command previews a change. Apply the returned token to save it.

Omitted fields keep their values. A note can contain one line of up to 2,000 characters. Set `"note":null` to clear it. Prior versions remain in `moneyfile explain REF --json` under `note_history`. Anyone with access to the unlocked file can read notes and their history. Grouped results and spending reports omit note text.

### Categorize a payment

Use a line reference from spending or review. Preview the edit, inspect the result and pass its token to `apply`. Repeating an applied token returns its receipt. A stale preview requires a fresh one.

```sh
moneyfile categorize REF --type income --json
moneyfile categorize REF --scope business --json
moneyfile categorize REF --input '{"new_category":{"name":"Groceries","kind":"expense"}}' --json
moneyfile categorize REF --scope business --input '{"new_category":{"name":"Ticketing income","kind":"income"},"remember":true}' --json
moneyfile receipt REF --input '{"lines":[{"description":"Home","amount_minor":"3000","scope":"household"},{"description":"Studio","amount_minor":"2400","scope":"business"}]}' --json
moneyfile apply TOKEN --json
```

With `remember:true`, check `rule.direction`, `rule.changed` and `rule.impact` before applying. The default follows the selected transaction. Add `--direction both` to include both signs. If the preview includes `rule.both_directions_rule_id`, that earlier remembered rule can still match payments in the other direction. Moneyfile saves a backup before applying a retrospective rule. An agent can preview and apply a requested change in sequence. A preview token contains the edit inputs, so keep it out of public logs. To correct a mistake, use the current reference and categorize the purchase again. A correction applies to one line.

For a standalone `rule`, start with a payee, account or tag. You can narrow it by source, direction, amount and description. All conditions must match. Use IDs from `scopes` and `categories`. Each command below previews a separate rule.

```sh
moneyfile rule --input '{"account":"ACCOUNT_ID","payee":"Venmo","direction":"outflow","amount_minor":"7000","category":"CATEGORY_ID"}' --json
moneyfile rule --input '{"payee":"Stripe","direction":"outflow","description":"REG AGENT STRIPE ATLAS","description_mode":"contains","category":"CATEGORY_ID"}' --json
moneyfile rule --input '{"account":"ACCOUNT_ID","direction":"outflow","description":"Vast.ai","description_mode":"starts_with","min_amount_minor":"500","max_amount_minor":"2500","category":"CATEGORY_ID"}' --json
```

- **Direction** accepts `inflow` (positive account change), `outflow` (negative) or `both` (standalone default). A card purchase is an outflow. A refund is an inflow even when it reduces spending.
- **Amount** uses positive integer cents for the whole payment. Choose `amount_minor` for an exact amount or supply either or both inclusive bounds. The last example matches $5 through $25. In `rules --json`, equal minimum and maximum values mean an exact match.
- **Description** matches the bank’s `description` in `transactions --json`. Choose `exact` (default), `starts_with` or `contains`. Matching ignores case and surrounding whitespace. Punctuation is literal. If the bank supplied no description, the condition fails.

These same conditions work in `categorize` with `remember:true` when they match the selected payment. Standalone rules default to priority 0. If a remembered rule already covers these payments, check the preview and set an explicit higher `priority` to override it.

Set `"reapply":true` with a `from_day` to preview changes to existing entries. Use `transfer` to match both sides of a payment and `loan-payment` for a lender-confirmed allocation. The CLI constructs the balanced journal entries. Fields ending in `_minor` use USD cents.

To check a possible transfer or duplicate, run `moneyfile matches REF --json`. Use the transaction ID for payments or the held evidence ID for overlaps. Compare dates, accounts, payees and amounts before choosing the appropriate preview.

```sh
moneyfile transfer FROM_REF TO_REF --json
moneyfile categorize REF --type transfer --json
moneyfile unmatch TRANSACTION_ID --json
moneyfile overlap EVIDENCE_ID --input '{"decision":"duplicate","target":"TRANSACTION_ID"}' --json
moneyfile overlap EVIDENCE_ID --input '{"decision":"include"}' --json
```

Reapplying one rule leaves unrelated future-only rules alone. Check `impact.changed_transactions` and `impact.deltas` for the net change in cents by scope and category, then inspect individual changes as needed. To stop a rule for future bookings, take its `rule_id` from `moneyfile rules --json` and preview `moneyfile rule --input '{"id":"RULE_ID","enabled":false}' --json`. Apply the token to save the new version. Prior classifications stay in place.

### Edit many payments together

Put the edits in a private `changes.json` file. Replace `REF` with a payment or receipt line from `review`. This example creates a category, assigns one payment and sets a rule for future purchases.

```json
{
  "changes": [
    {"command":"category","as":"food","input":{"name":"Groceries"}},
    {"command":"categorize","ref":"REF","input":{"category":"$food","scope":"household"}},
    {"command":"rule","input":{"payee":"Alder Market","direction":"outflow","category":"$food"}}
  ]
}
```

Items run in order. Use `as` to name a category for later items. Each command accepts the fields in `moneyfile describe COMMAND --json`. To match a transfer, include `{"command":"transfer","args":["FROM_REF","TO_REF"]}`. Use each explicit payment or line reference and rule ID only once. Change account defaults separately.

```sh
moneyfile batch --input changes.json --json > preview.json
```

Inspect `changed` and `impact.by_scope` in the preview. Each affected scope shows all-time totals by category before and after, in cents. Check `rules` for matches and `transfers` for paired payments. If any item fails, fix it and preview again. When the result looks right, save the reviewed edits together.

```sh
moneyfile apply --input preview.json --summary --json
```

Apply takes one verified backup and writes one revision. Save the returned `batch_id` or look it up with `moneyfile batches --json`. Use `--input -` for stdin. You can also pass inline JSON to `batch` or a token to `apply`. Add `--summary` to omit the input and transaction details. Preview tokens still contain the edits. Keep both files and tokens private.

To reverse a batch, run `moneyfile undo BATCH_ID --json`. Review the result and run `moneyfile apply TOKEN --json` to save it. Undo takes a fresh backup, restores prior labels and rules, disables new rules, separates matched payments and hides categories created by the batch. Unrelated edits stay in place. If a later edit or import depends on the batch, Moneyfile stops and identifies the conflict.

### Manage categories

Start with `moneyfile categories --json` to find the IDs. Add `--all` to include archived and merged categories. Run `moneyfile category usage ID --json` to see the category’s history, current rules, total by scope and individual lines. Refunds reduce expenses. Two lines from one receipt count as one transaction. Use `--limit` and `--offset` to page through lines without changing the totals.

Each command below previews a separate change. Replace the IDs, check the result, then run `moneyfile apply TOKEN --json` to save it with a verified backup.

```sh
moneyfile category rename ID --input '{"name":"Youth sports"}' --json
moneyfile category archive ID --json
moneyfile category restore ID --json
moneyfile category merge FROM_ID TO_ID --json
```

- **Rename** keeps the ID and updates the name wherever the category appears. You can rename it again.
- **Archive** removes a category from new choices and suggestions. Existing reports and `transactions --category ID` still include its payments. Disable or redirect any enabled rules first. **Restore** makes the same ID available again and leaves disabled rules off.
- **Merge** moves payments, receipt lines and rules from the first category into the second. Both must be active and of the same kind. Check `destination.before`, `destination.after`, `rules` and `changed`. Use `--summary` to omit the individual lines. The old ID stays in history and points to the destination.

Built-in categories are fixed. Manage categories separately from batch edits. **To reverse a merge, [restore the pre-merge backup](#back-up-and-restore) to a fresh file.** This brings back the entire file as it was at that point, including unrelated records.

### Manage scopes from the CLI

Use `moneyfile scopes --json` to look up the scope IDs, account IDs and default assignments. The edits below each return a preview. Apply each chosen edit with `moneyfile apply TOKEN --json` before previewing the next. For an account change inspect `changed` first.

```sh
moneyfile scopes --json
moneyfile scope --input '{"name":"Studio","kind":"business"}' --json
moneyfile scope SCOPE_ID --input '{"name":"Design Studio"}' --json
moneyfile account-scope ACCOUNT_ID --scope "Design Studio" --json
moneyfile account-scope OTHER_ACCOUNT_ID --input '{"new_scope":"Ticketing"}' --json
moneyfile categorize REF --scope "Design Studio" --json
moneyfile spending 2026-11 --scope all --group-by category --summary --json
moneyfile compare 2026-10 2026-11 --scope "Design Studio" --json
```

New named scopes default to the business kind. The CLI also accepts `"kind":"household"` for another household. Use the same scope names or IDs with imports, receipt lines, rules and loan payment allocations. Changing a scope leaves the underlying bank connection and account ownership intact.

### Rename an account or plan

The name you choose stays in your moneyfile across syncs and backups. Your bank still uses its own name. You or your agent can look up the ID in `netWorth.accounts[].account_id` for accounts, assets and loans, or `plans[].planId` for goals and expected expenses.

```sh
moneyfile describe rename --json
moneyfile accounts --json
moneyfile rename ACCOUNT_ID --input '{"nickname":"Daily spending"}' --json
moneyfile apply TOKEN --json
```

Choose a unique name. Check `previous_name` and `name` in the preview before applying its token. To restore the original name, preview and apply the same command with `--input '{"nickname":null}'`.

## Follow a category over time

In **Trends**, press **c** and choose a spending or income category. If you already have a category highlighted in a monthly breakdown, **c** opens its history directly.

- Use **↑/↓** to select a month. The bottom row shows how the count, average and total changed from the prior month. The shaded **to date** bar compares the current month with the same days last month, ending at the last day available on the calendar.
- **Total** includes refunds. A net refund extends the bar left of zero. **Count** and **Avg each** use positive payments only. Multiple lines from the same receipt in that category count once. On narrow screens, the selected month’s count and average appear below the list.
- The monthly average uses the most recent six past months in the file, or fewer if the history is shorter. Months between the first and last posted months count even when the selected category has no activity. A zero means no net amount was recorded. Missing bank activity or uncategorized payments can affect the result.
- Press **Enter** for payments. Use **←/→** to compare nearby months, or open a payment to check or correct it. **Esc** returns to the selected month. Press **c** to switch categories or **Tab** to switch scopes.

From a shell, try `moneyfile trends --category Takeout --scope household --json`. Use a category ID when a name is ambiguous. Use `expense` or `income` for the two Uncategorized groups. Each month’s `explain_ref` retrieves only that category’s lines with `moneyfile explain REF`.

## Holdings, loans and plans

In **Balances**, press **n** to add a manual account. In an empty file, you can also press **Enter** on **Add manual account**. Choose the type and give it a unique name. Manual accounts work offline and record dated balances or holdings without creating transactions.

- For checking, savings or cash, enter the current balance in USD.
- For a brokerage, IRA, Roth IRA, 401(k) or crypto wallet, choose **First holding** to enter a symbol and quantity, or **Cash balance** for uninvested cash. Choose **Account total** if you want net worth to use a reported value that already includes all cash and holdings. Changes to individual holdings leave that total in place.

Review the amount or quantity and date. Press **Enter** to create the account or **Esc** to go back. Balances selects the new account, including when its balance is zero.

Open an investment account in **Balances**. Each row shows the holding, quantity, unit price and market value. A negative quantity marks a short position. Use **↑/↓**, **Page Up/Down** or **Home/End** to move through the list.

- **Enter** opens the selected position. Check when the quantity was recorded and which price and date were used. When available, you’ll also see cost basis, purchase price, reported net asset value (NAV) and dividend reinvestment. **Esc** returns to the same row.
- **b** shows the account breakdown, including cash, your ownership share for shared accounts and any asset totals Robinhood reported. **r** renames the account.
- **e** opens **Edit holdings** in a manual investment account. Choose **Change quantity** and enter the new total you hold. For **Add holding**, use **↑/↓** to choose shares or crypto, then enter the symbol and quantity. Check the dated preview and press **Enter** to save. **Esc** goes back without saving.
- **Remove holding** records a quantity of zero and keeps the history. Press **z** to show closed positions, select one and choose **e → Restore holding** to enter a new quantity. If the account itself has a zero balance, **z** in Balances reveals it.

The breakdown shows whether the account was entered manually or synced from Robinhood. Synced positions are read-only. Manual edits use today’s date in the file’s reporting time zone. They leave cash and any reported account total unchanged. Changing quantity keeps the recorded cost basis, purchase price, reinvestment setting and original NAV date. Use the CLI to record different cost details when needed.

**Reported value** is a dated total from the broker or a manual entry. It already includes cash and investments. Individual prices may come from other dates. **Known value** adds recorded cash and the positions Moneyfile can price, rounding once for the account. It can differ by a cent from adding the displayed rows.

A dash means a value is unavailable. Missing prices leave the other holdings visible. Moneyfile uses saved quotes or reported fund NAVs for valuation. A purchase price alone can’t establish market value. Options show their contracts and direction, even when only the broker’s combined options value is available. Opening holdings works offline. Use **Sync → Sync now** to refresh available prices.

```sh
moneyfile holding --input '{"kind":"position","createAccount":true,"account":"My IRA","accountType":"Roth IRA","symbol":"ABC","shares":"2.5","asOf":"2026-11-30"}' --json
moneyfile holding --input '{"kind":"quantity","account":"My IRA","accountType":"Roth IRA","symbol":"ABC","shares":"3","asOf":"2026-12-01"}' --json
moneyfile holding --input '{"kind":"cash","account":"My IRA","accountType":"Roth IRA","balance":"125.50"}' --json
moneyfile plan --input '{"kind":"expected_expense","name":"Roof","target":"12000.00","saved":"4000.00","due":"2028"}' --json
moneyfile value all --as-of 2026-11-30 --json
moneyfile net-worth --as-of 2026-11-30 --json
```

Apply each holding or plan preview to save it. Use `"createAccount":true` to require a new name. Omit it and reuse the account name and type to update a cash balance or holding. To update a reported total, use `"kind":"accountValue"` and supply `"accountValue"` in dollars.

Valuation uses the reported total when available. Otherwise it uses recorded positions and eligible prices, and identifies missing prices. `value` defaults to retirement accounts. Use `value roth` or `value all` to change its scope. [Set up market prices](#set-up-market-prices) in **Connections** or run `moneyfile quotes setup` to see the setup commands. Valuations read stored prices offline.

Ownership defaults to 100%. Use an account or asset ID from `moneyfile net-worth --json` to preview a dated change, for example `moneyfile ownership ACCOUNT_ID --input '{"percent":50,"asOf":"2026-03-01"}'`. Save it with the printed apply command. Net worth uses the latest percentage effective on the report date and rounds each share to cents. The accounts overview shows the full balance and the owned share.

Use `moneyfile asset` to record the full fair market value of a home, vehicle or other owned asset. The asset and any loans have independent names, dates and histories. Net worth counts the asset once and subtracts each outstanding loan balance. Reuse the asset name and type for subsequent valuations. An optional source note records where the estimate came from.

```sh
moneyfile asset --input '{"name":"Home","type":"property","fairMarketValue":"450000","asOf":"2026-11-30","source":"Appraisal"}'
```

Review the preview and run the printed `moneyfile apply` command to save it.

A loan can record original principal, outstanding balance, terms and payment history reported by the user. `moneyfile loan estimate LOAN_ID --payments-made N` estimates remaining principal from original borrowing, annual rate and monthly principal-and-interest payments. Goals and expected expenses accept partial information and year-only deadlines. Earmarking savings for a goal leaves account balances intact.

## Back up and restore

Open **Settings → Backups** to save a snapshot now, choose a folder, turn on daily backups or browse earlier snapshots. Moneyfile checks each copy before saving it. The default folder is `Backups` beside your moneyfile.

A local snapshot lets you undo a mistake you discover later. Keeping seven days gives you time to notice a problem before the last good copy expires. A disk failure could take the original and those snapshots with it. Keep an independent copy on another device or in a private backup service, outside the reach of software that edits your ledger.

| Command | What happens |
| --- | --- |
| `moneyfile backup` | Save a timestamped copy in your backup folder. |
| `moneyfile backup ~/Archive/December.moneyfile` | Save one copy at a fresh path you choose. |
| `moneyfile backups set --directory "~/Private copies"` | Choose a folder for future snapshots. Existing copies stay put. |
| `moneyfile backups set --keep 7` | Turn on daily snapshots. Choose 1 to 365, or 0 to turn them off. |
| `moneyfile backups status` | Check the folder, retention settings, snapshot count and total bytes for this file. |
| `moneyfile backups list` | List matching timestamped snapshots and their sizes, newest first. |
| `moneyfile backups prune` | Preview which automatic copies exceed the current limits. |
| `moneyfile backups prune --include-legacy` | Also check older safety copies against recorded changes in the moneyfile. |
| `moneyfile backups reset` | Return to the default folder and turn off daily backups. Existing copies stay put. |

**Daily snapshots** start off. When enabled, Moneyfile saves the state before the first edit, import, bank sync or price update that writes records each local day. No background task runs for backups. Days without writes need no new copy. To keep only the most recent daily snapshot, use `--keep 1`. A lower limit takes effect after the next successful automatic snapshot.

**Safety snapshots** are always on. Moneyfile saves one before a category rename, archive, restore or merge, applying or undoing a batch, changing an account's default scope, applying a rule to past activity or importing at least 100 new, held or enriched rows. Previews report `backup_on_apply` when a backup is due. If a required snapshot fails, the change stops. A blocked scheduled sync flags the backup folder in sync health. Reconnect the drive, choose another folder or run `moneyfile backups reset` and retry.

**Automatic cleanup** keeps the five most recent safety copies plus the first automatic copy on each of the last seven days with snapshots. One copy can count toward both limits. If daily backups are enabled, their configured number of days replaces seven. With daily backups off, the seven-day rule applies to safety copies alone. Manual backups and copies made before schema upgrades never expire. Run `moneyfile backup` after a large cleanup to save the finished work.

**Older copies** without local tracking stay untouched by default. Run `moneyfile backups prune --include-legacy --json` to check which older safety copies belong to this file. This requires access to the ledger. Review `remove` (files to delete permanently), `remove_bytes` and `adopt` (older copies to include in future rotation). Only `moneyfile apply TOKEN` performs the cleanup. If the inventory changes, preview again. Keep a separately named copy of any snapshot you want to preserve indefinitely.

**Recover an earlier version** through **Browse snapshots**, available even on the welcome screen if your selected file disappears. For a copy you named yourself, choose **Restore a backup** or run the following commands with your own paths.

```sh
moneyfile restore ~/Archive/December.moneyfile ~/Moneyfile/Recovered.moneyfile
moneyfile verify
```

Restore creates and selects a new working file. Check its dates and balances before continuing. The original and archive stay intact. Restoring brings back the whole ledger, including unrelated records as they were then. A snapshot keeps the original protection, so use the passphrase or recovery key from when it was saved. Plain copies remain readable. Review backup settings after a move, restore, encryption or key replacement.

### Share a copy or switch computers

1. Finish edits, imports and syncs. For a handoff, turn off daily sync on the old computer. Run `moneyfile backup` to include your latest changes.
2. Copy the finished, preferably encrypted snapshot to a private Dropbox or iCloud Drive folder. Wait for the upload and download to finish. Anyone with the file and a working key can read the entire history. Send a secret separately if you intend to grant that access.
3. On the second computer, restore the downloaded snapshot to a fresh local path and run `moneyfile verify`. Reconnect banks and set up auto-unlock, daily sync and backups as needed. Those permissions and settings stay on each computer.
4. Agree on one working copy for edits. Two people can review separate copies, but edits to either copy will stay separate. Folder sync can capture a live database mid-write. For the next handoff, make a fresh snapshot from the current working copy.

Use a private directory on a local filesystem with SQLite locks, hard links and atomic rename (for example APFS, ext4 or NTFS). Moneyfile refuses to overwrite a backup or silently copy into place if safe publication fails. Use NTFS with Windows access controls. Avoid shared writable directories, network filesystems and FAT/exFAT. If replacement fails on Windows, close other processes using the file before retrying.

## Update or uninstall

To update, finish active jobs, save a backup with `moneyfile backup`, and run `npm i -g moneyfile@latest`. Run `moneyfile --version` and `moneyfile verify`. If the Node or CLI path changes, reinstall any Finder launcher and set up any scheduled sync again.

Before uninstalling, run `moneyfile schedule off` for each file with daily sync. If retiring this computer, disconnect banks and run `moneyfile forget` for each file with saved access. Then run `npm uninstall --global moneyfile`. Your documents, backups and local settings remain. On macOS, remove any Finder launcher separately.
