<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="design/brand/web/moneyfile-citron.svg">
    <img src="design/brand/web/moneyfile.svg" alt="Moneyfile" width="266">
  </picture>
</h1>

Moneyfile syncs your bank transactions to a file you own. Organize them yourself in the terminal or work with an AI agent.

Tell your agent, “Alder Market is groceries.” Once you approve the rule, Moneyfile saves it alongside your transactions in a `.moneyfile` on your computer. The next time you shop there, Moneyfile categorizes the purchase even if no agent is running.

Switch agents whenever you like. Point the new one at the same file and it can explain both purchases without your old chat history.

[Website](https://moneyfile.org/) · [User guide](GUIDE.md) · [npm](https://www.npmjs.com/package/moneyfile)

## Install

**Pre-release** · macOS, Linux and Windows · [Node.js](https://nodejs.org/) 24 LTS (24.16+) or 26.1+ with npm

```sh
npm i -g moneyfile
moneyfile
```

## Start your own file

Choose **Create a new moneyfile**, pick a location and set a passphrase. Moneyfile encrypts new files by default. **Save your recovery key separately.** There’s no password reset service.

- **[Connect a bank](GUIDE.md#connect-a-bank)** under **Connections**. Sign in to Robinhood or Mercury, then choose **Sync Robinhood** or **Sync Mercury**. Other supported banks sync through SimpleFIN Bridge, a paid service.
- **[Import a statement](GUIDE.md#bring-in-activity)** without connecting a bank. Run `moneyfile import statement.csv` to preview the transactions before saving. Moneyfile also reads OFX, QFX and Amex spreadsheets. Amounts are in USD.

To [sync automatically each day](GUIDE.md#automatic-daily-sync), enable [auto-unlock](GUIDE.md#password-protection-and-agent-access) on a trusted computer and choose **Sync → Automatic sync**. Moneyfile never initiates payments, transfers or trades.

To organize purchases yourself, open **Transactions**, select a posted purchase and press **c**. Choose a category or press **n** to create one. Press **Enter** to preview the change. Save it for this purchase alone or press **r** to [preview a rule for this merchant](GUIDE.md#remember-a-payee-on-one-account).

## Use an agent

Choose an agent that can run `moneyfile` on your computer. It can use a local or hosted model. In Codex, select **This computer**.

For encrypted files, choose [**Settings → Agent access → Turn on auto-unlock**](GUIDE.md#password-protection-and-agent-access) if you haven’t already. **Any app with access to the file and saved key can read and change your records.** An agent may send results to a hosted model. Keep your passphrase and recovery key out of chat.

Ask your agent to help with one purchase.

> Run `moneyfile describe --guide`. Find my most recent uncategorized purchase. Ask me what it was for and whether to save a rule for that merchant on that account. Show me what would change and wait for my approval.

### Switch agents

Give the new agent access to the same file. It can check the path with `moneyfile location`. Start a fresh chat.

> Use Moneyfile to total my grocery spending this month. Show the purchases behind the total and flag any gaps in the data.

If you spent $58.20 at Alder Market before switching and $32.40 there afterward, the new agent can show you both trips and the **$90.60** total. You only had to explain Alder Market once.

## Back up or move

Run `moneyfile backup` to save a verified copy. Keep one on another device. Use [**Settings → Backups**](GUIDE.md#back-up-and-restore) for daily backups and restores.

You can [move your file](GUIDE.md#choose-a-file) or [restore it on another computer](GUIDE.md#share-a-copy-or-switch-computers) and work offline. Transactions, notes and rules travel with the file. Bank logins stay on the original computer.

## Development

From a source checkout, run `npm ci` and use `node bin/moneyfile.mjs` in place of `moneyfile`. Run `npm test` to check your changes. Use the [synthetic ledger](fixtures/README.md) to test an agent without sharing financial records.

Run `npm run package` to build the archive and checksum in `dist/`, then `npm run test:package` to test an isolated install.

[Finder integration](GUIDE.md#open-a-moneyfile-from-finder) · [Update or uninstall](GUIDE.md#update-or-uninstall) · [Design](DESIGN.md) · [Brand assets](design/brand/README.md) · [Security model](design/security-proposal.md) · [MIT License](LICENSE)
