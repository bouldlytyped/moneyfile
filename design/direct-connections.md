# Direct connection candidates

US-focused review of public documentation, December 12, 2026. These are leads for beta feedback. No live accounts were connected or tested.

Moneyfile needs a way for an owner to authorize a local client, retrieve balances and transactions, and repeat the sync with stable account and transaction identifiers. An MCP announcement alone leaves those questions open. Each integration still needs a review against the [connector policy](../DESIGN.md#bank-connector-policy).

## Business accounts

| Provider | What looks usable | What to check before building |
| --- | --- | --- |
| [Brex](https://developer.brex.com/docs/mcp) | Custom MCP clients, browser sign-in and dynamic client registration. The `accounts.cash.readonly` scope covers business balances and banking transactions. | Best fit for the existing client. Verify that an admin can enable the feature and a user can grant only the reads needed. Check card coverage separately. |
| [Rho](https://docs.rho.co/docs/v1/auth) | Owners and admins can create business API tokens with account and transaction read scopes. | Confirm the permitted use of owner-provided tokens in a distributed app. [Partner OAuth](https://docs.rho.co/docs/v1/partner-auth) is a separate route. |
| [Ramp](https://agents.ramp.com/docs/guides/connecting) | Custom MCP clients can request access. Users can select read-only access at sign-in. | Ramp must approve the exact callback URL. Connections expire after 30 days. Verify compatibility with local callbacks and the data available to a cardholder. |
| [Grasshopper Bank](https://www.grasshopper.bank/banking-solutions/read-only-api/read-only-api-documentation/) | Its business API beta offers self-service read-only tokens, balances and pending and posted transactions. | Every token needs an approved IP address, which complicates laptop use. Its [MCP beta](https://support.grasshopper.bank/hc/en-us/articles/40312349814164-How-the-MCP-Based-AI-Connector-Works-and-Why-It-Matters) lists Claude and ChatGPT only. |
| [Wise Business](https://docs.wise.com/guides/developer/auth-and-security/personal-api-token) | US business customers can retrieve balance statements using a personal API token. | Verify a read-only grant and supported currencies. Statement access varies by country. |

## Personal accounts

- [First Internet Bank](https://www.firstib.com/press-and-news/first-internet-bank-puts-ai-powered-financial-intelligence-directly-in-customers-hands/) supports personal and business accounts over read-only MCP. Its [setup guide](https://www.firstib.com/faq/setup-instructions-for-mcp-server-claude/) identifies Narmi, whose [FAQ](https://help.narmi.com/api/apidocs/mcp-faq-and-troubleshooting-guide) lists only Claude and ChatGPT and only posted transactions.
- [Wealthfront](https://support.wealthfront.com/hc/en-us/articles/53444466225940-How-can-I-use-Wealthfront-s-MCP-server-with-an-AI-app) exposes balances and holdings over MCP. Transaction history is unavailable. Custom client access also needs confirmation.
- [Interactive Brokers](https://www.interactivebrokers.com/docs/web-api/flex-web-service/introduction) has a reporting API. [Individual customers](https://www.ibkrguides.com/clientportal/performanceandstatements/flex-web-service.htm) can generate a token and configure reports. Check third-party distribution rules and the setup burden. [Schwab](https://developer.schwab.com/user-guides/apis-and-apps/create-an-app) has an individual developer approval process. Neither route establishes a drop-in bank feed.
- For [Chase](https://www.chase.com/digital/data-sharing), [Capital One](https://www.capitalone.com/about/newsroom/data-sharing-agreement/), [Wells Fargo](https://www.wellsfargo.com/privacy-security/data-sharing-terms-and-conditions/), [American Express](https://developer.americanexpress.com/open-banking) and [Fidelity](https://scs.fidelity.com/security/fidelity-access-data-security), the review found data-sharing programs but could not verify self-service access for a local Moneyfile client.

## Beta recommendation

Ask which institutions and account types testers need and whether they can sync them through [SimpleFIN Bridge](https://beta-bridge.simplefin.org/search-institutions). Prioritize a direct connection when it fills a real gap. If a tester uses Brex, start by verifying read-only authorization, identifiers, pagination, pending-to-posted changes and reconciliation against a statement.
