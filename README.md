<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="design/brand/web/moneyfile-citron.svg">
    <img src="design/brand/web/moneyfile.svg" alt="Moneyfile" width="266">
  </picture>
</h1>

Moneyfile is a local-first personal finance tool for you and your AI agents. Your transactions, notes and rules live in one portable `.moneyfile`, encrypted by default. You can work offline and trace each spending total back to the purchases behind it.

Your bank shows a $120 charge at Cedar Hardware. Only you know that $80 went to home supplies and $40 to studio tools. Save that split once and your next agent can explain the household total without your old chat history.

## Install

**Pre-release** · macOS, Linux and Windows · [Node.js](https://nodejs.org/) 24 LTS (24.16+) or 26.1+ with npm

Install [Moneyfile from npm](https://www.npmjs.com/package/moneyfile) and open it in your terminal.

```sh
npm i -g moneyfile
moneyfile
```

For a quick look without a global install, run `npx moneyfile` and choose **Explore a sample**. Use the installed command for scheduled sync and Finder.

On macOS, run [`moneyfile install-finder`](GUIDE.md#open-a-moneyfile-from-finder) to open files by double-clicking and show the Moneyfile icon on documents and backups. Run it again after an update to refresh the icons.

## Try the sample

Choose **Explore a sample** on the welcome screen or under **Settings**. Open **Balances → Robinhood Gold Card** and select **Cedar Hardware** on November 10. Press **q** to discard the sample. You can also [try the same data with an agent](fixtures/README.md#run-the-example).

![A $120 Cedar Hardware purchase split between household supplies and studio tools](docs/transaction.svg)

## Start your own file

Choose **Create a new moneyfile** and set a passphrase. **Save your recovery key separately.** There’s no password reset service. Moneyfile asks for your passphrase each time by default. Choose **Automatically unlock on this computer** to save a key for you and local agents.

The default file is `~/Moneyfile/my.moneyfile` on macOS and Linux or `%USERPROFILE%\Moneyfile\my.moneyfile` on Windows.

- [Import a statement](GUIDE.md#bring-in-activity) with `moneyfile import statement.csv`. Moneyfile also reads OFX, QFX and Amex spreadsheets. Amounts are in USD.
- [Connect Robinhood, Mercury or SimpleFIN Bridge](GUIDE.md#connect-a-bank) under **Connections**. [Daily sync](GUIDE.md#automatic-daily-sync) is optional. Moneyfile never initiates payments, transfers or trades.
- For [stock prices](GUIDE.md#set-up-market-prices), open **Connections → Alpha Vantage → Set up API key**. For crypto prices, **CoinGecko** works without a key.
- In **Balances**, press **n** to [add a manual account](GUIDE.md#holdings-loans-and-plans) with a balance or first holding. Open an investment account and press **Enter** for price details, **b** for the account breakdown or **e** to edit manual holdings.
- Open **Balances** for net worth, holdings and individual accounts. Choose **Transactions** to search across accounts. Press **Tab** for **Uncategorized** and **c** to [categorize a purchase or save a rule](GUIDE.md#remember-a-payee-on-one-account). Keep pressing **Tab** to match transfers, resolve duplicates or check flagged payments.
- Open **Trends** to compare monthly income and spending. Press **c** to [follow one category over time](GUIDE.md#follow-a-category-over-time), then **Enter** on a month to see the payments.
- Open **Sync** to refresh banks and prices, set a daily time or check sync health.

## Use an agent

Choose an agent that can run `moneyfile` on your computer and access your file. In Codex, select **This computer**. Cloud-only sessions can’t reach your file directly.

For encrypted files, your agent also needs access to your system credential store, such as macOS Keychain. **Auto-unlock grants full read and write access** to software that can use the saved key and file. Even a local agent may send results to a hosted model. Keep your passphrase and recovery key out of chat.

To enable auto-unlock, run `moneyfile` in your own terminal and choose [**Settings → Agent access → Turn on auto-unlock**](GUIDE.md#password-protection-and-agent-access). Then try this prompt.

> Group my uncategorized purchases by merchant. Suggest categories, ask me about ambiguous purchases and show me the proposed changes before applying them.

Give your agent `moneyfile describe --guide` for a short command reference. It can look up flags and examples with `moneyfile describe COMMAND --json` and [preview a batch of edits](GUIDE.md#edit-many-payments-together). An agent with write access can also apply the changes.

Use `moneyfile context TRANSACTION_ID --match nearby --json` to look for related activity from the terminal.

Before giving an agent access to your own records, try the [synthetic moneyfile](fixtures/README.md). Check both its answers and the changes it proposes.

## Back up or move

Run `moneyfile backup` to save a verified copy. The default folder is `Backups/` beside your file. Use [**Settings → Backups**](GUIDE.md#back-up-and-restore) to change folders, enable daily backups or restore a copy. Keep a copy on another device.

To [move or rename your file](GUIDE.md#choose-a-file), use **Settings → Move or rename**. To [share a copy](GUIDE.md#share-a-copy-or-switch-computers), send a backup and restore it to a new local file. Bank logins stay on the original computer. Moneyfile can’t merge simultaneous edits.

## Development

From a source checkout, run `npm ci` and use `node bin/moneyfile.mjs` in place of `moneyfile`. Run `npm test` to check your changes. Use `npm run package` to build the archive and checksum in `dist/`, then `npm run test:package` to test an isolated install.

[User guide](GUIDE.md) · [Update or uninstall](GUIDE.md#update-or-uninstall) · [Design](DESIGN.md) · [Brand assets](design/brand/README.md) · [Security model](design/security-proposal.md) · [MIT License](LICENSE)
