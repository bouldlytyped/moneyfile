# Moneyfile security model

A passphrase protects a portable file. New files ask for a passphrase on each open unless the owner opts into automatic unlocking. **Settings → Agent access** controls auto-unlock for both the terminal and local agents. Turning it on with `moneyfile remember` or in the terminal browser gives software with access to the file and its saved key full read and write access. The [CLI guide](../GUIDE.md#password-protection-and-agent-access) covers setup, recovery and key replacement.

For example, an agent can compare two months of [synthetic activity](../fixtures/README.md), inspect the $9 check, categorize it as household spending and verify that the November total changed from $240 to $249. Only the owner sets up access. The same CLI works across chats without a background service, session token or per-command approval.

## Where protection holds

The [current vault](../book/protection.mjs) encrypts the SQLite image with authenticated encryption. The passphrase derives a key that unlocks a random key. Recovery provides an independent path. A modified CLI can skip a question, but it still needs valid key material to read a stolen file. A weak passphrase can be guessed offline.

| Situation | Expected protection |
| --- | --- |
| Someone gets an encrypted backup or cloud copy alone | They need a valid secret. The filename and size remain visible. Keep the recovery key separately. |
| Someone steals a powered-off computer | Enable full-disk encryption on the volume containing downloads and working files. Examples include FileVault, LUKS and BitLocker. Moneyfile encryption travels with the file when it leaves that volume. |
| An agent can change the checkout used for the next unlock | It could capture the next passphrase or plaintext. The README's `npm link` workflow runs the checkout. Use synthetic data there. Run the real ledger from a trusted installation the agent cannot modify. |
| An attacker controls a running computer | Assume they can see anything an authorized process can see or wait for the next unlock. A file with no accessible key can still resist immediate disclosure. Encryption cannot prevent deletion or restoring an older valid copy. |

## Local access

The [local access module](../book/local-access.mjs) scopes remembered access to an absolute path and a fingerprint of the vault credentials. It saves the random key through the [system credential store](../book/credentials.mjs). Only opt in on a trusted computer. The operating system and host application can still ask for permission. A backup retains the source encryption. Someone with a copy of the key can decrypt any snapshot made with that key.

- macOS uses Keychain. Linux requires Secret Service, including on [headless servers](../GUIDE.md#local-credentials-and-headless-linux). Protect the user session bus and keep the unlocked session available only to trusted processes. Use a local, protected collection. Moneyfile cannot enforce a provider’s own sync or lock settings.
- On Windows, [local encrypted records](../DESIGN.md#one-file-across-operating-systems) and Credential Manager wrapping keys are both needed. A roaming wrapping key alone gives no ledger access. Anyone with copies of both pieces could recover the saved secret. Keep the application data directory out of shared or synchronized folders.
- `status`, Home and `connections` check only registered items. macOS probes item metadata. Linux and Windows can retrieve the corresponding secrets into process memory during these checks. No credentials are returned to callers.
- Hidden input requires a terminal and disables echo. Recovery setup displays a key once for confirmation. Disable session recording and keep terminal scrollback private. The CLI cannot protect memory, swap or crash dumps from a privileged observer.
- New private directories and files use POSIX modes 0700 and 0600 or a current-user Windows ACL on the staging directory. Use a private parent folder for SQLite side files too. Existing folders, restored copies, external backups and cloud version history may have other permissions. A plain file and its previews can contain readable records on disk.

An agent with unrestricted shell access can modify a writable CLI or bypass its prompts. For a less trusted agent, expose only a narrow tool under an independent OS identity or sandbox. Deny direct access to the file, keys, connector credentials and tool installation. Enforce allowed operations there. A hosted model can receive whatever the tool returns. Start with `spending --summary` or `compare --summary` and request details only as needed. See [OWASP on excessive agency](https://genai.owasp.org/llmrisk/llm062025-excessive-agency/).

Bank credentials live separately. A [local registration](../book/bank-access.mjs) under `banks` in the local application data directory links one file and login to a random credential address. An ordinary copy or backup alone grants no bank access. Replacing a file at its original path invalidates the registration when the file identity changes. This check cannot detect an in-place rollback of the same book or protect against someone controlling the local registration files and the system credential store. `disconnect` removes the local credential and registration, leaving provider revocation to the owner.

The [bank connector policy](../DESIGN.md#bank-connector-policy) limits Moneyfile to retrieving financial information. A ledger edit cannot initiate a payment, transfer or trade. Anyone who obtains a provider credential may be able to use permissions beyond the [client's read allowlist](../bank-mcp.mjs).

### Scheduled access

An opt-in daily job runs as the current OS user. It uses the installed Node executable and CLI code, the same system key store and the same local bank registrations as a manual sync. Only schedule from a trusted installation. The local application data directory stores the scheduled path and file identity, settings, provider identifiers, timestamps and action codes. These are readable without unlocking the ledger. Keep that directory private. Sync health and notifications omit balances, account names, credential material and raw provider errors. Removing auto-unlock blocks future encrypted runs. Disable the schedule separately to remove the OS job.

## Mistakes and recovery

- [Preview and apply](../book/commands.mjs) check the book and revision and return a receipt. The agent can perform both steps. The token encodes the proposed inputs. Treat it as sensitive in history and logs.
- Correct a mistaken classification using the current reference. The [journal](../book/journal.mjs) preserves the original evidence and adds a revision. There is no general undo operation.
- Keep independent backups outside the agent's write access. Review the local backup folder with `moneyfile backups status`. An agent with local write access can change that destination. Daily snapshots are optional. The CLI also saves copies before large imports, account scope changes and retrospective rules. Restoring rolls back unrelated changes made since the snapshot.
- Treat statement text as untrusted data. A merchant description cannot authorize changing settings, publishing a report or contacting a third party.
- After possible compromise, use a clean device and a known-good copy. Run `moneyfile rekey` with the passphrase or `moneyfile recover` with the recovery key. Choose a new, unique passphrase, store the new recovery key separately and enroll trusted computers again. Revoke exposed provider credentials separately. Previously copied data remains exposed. See [OWASP on key rotation](https://cheatsheetseries.owasp.org/cheatsheets/Cryptographic_Storage_Cheat_Sheet.html#key-lifetimes-and-rotation).
