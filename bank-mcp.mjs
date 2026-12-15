import {spawn} from "node:child_process";
import {randomBytes} from "node:crypto";
import {createServer} from "node:http";
import {Client} from "@modelcontextprotocol/sdk/client/index.js";
import {auth, UnauthorizedError} from "@modelcontextprotocol/sdk/client/auth.js";
import {StreamableHTTPClientTransport, StreamableHTTPError} from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import {depositAccounts, requireReadOnly} from "./mercury.mjs";
import {windowsTool} from "./book/platform.mjs";
import {loginNeeded} from "./book/bank-access.mjs";

const robinhoodReads = new Set(["get_bank_accounts","get_banking_transactions","get_credit_card_account",
  "get_credit_transactions","get_accounts","get_portfolio","get_equity_positions","get_option_positions","get_crypto_positions"]);
const mercuryReads = new Set(["getAccounts","getAccountStatements","listTransactions"]);

export function bankProfile(name) {
  if (name === "robinhood") return {name, url:"https://agent.robinhood.com/mcp/trading", clientName:"Moneyfile", scope:"internal", reads:robinhoodReads};
  if (name === "mercury") {
    return {name, url:"https://mcp.mercury.com/mcp", clientName:"Moneyfile", scope:"read offline_access", reads:mercuryReads};
  }
  throw new Error("Choose robinhood or mercury.");
}

function checkGrant(profile, tokens) {
  if (!tokens?.access_token) throw loginNeeded(profile.name);
  if (profile.reads === mercuryReads) requireReadOnly(tokens.scope);
}

// The browser returns the code directly to this process. Only the attempt
// that created the state and PKCE verifier can finish the exchange.
async function loopback(state, port) {
  let complete;
  const callback = new Promise(resolve => { complete = resolve; });
  const server = createServer((req,res) => {
    const url = URL.parse(req.url, "http://127.0.0.1");
    if (req.method !== "GET" || url?.pathname !== "/callback" || url.searchParams.get("state") !== state) {
      res.writeHead(400).end("Invalid login callback.");
      return;
    }
    const code = !url.searchParams.has("error") && url.searchParams.get("code");
    res.writeHead(200, {"Content-Type":"text/plain","Cache-Control":"no-store","Referrer-Policy":"no-referrer"})
      .end("Return to your terminal to see the login result.");
    complete(code);
  });
  await new Promise((resolve,reject) => {
    server.once("error",reject);
    server.listen(port,"127.0.0.1",resolve);
  });
  return {
    url:"http://127.0.0.1:" + server.address().port + "/callback",
    async wait() {
      const timer = setTimeout(() => complete(null), 5 * 60_000);
      try {
        const code = await callback;
        if (!code) throw new Error("Bank login timed out or was declined. Sign in again to retry.");
        return code;
      } finally { clearTimeout(timer); }
    },
    close() { server.close(); server.closeAllConnections(); },
  };
}

function clientMetadata(profile, redirectUrl) {
  return {client_name:profile.clientName, redirect_uris:[redirectUrl], scope:profile.scope,
    token_endpoint_auth_method:"none", response_types:["code"], grant_types:["authorization_code","refresh_token"]};
}

// Some xdg-open implementations run the browser in the foreground. Wait
// for immediate launch errors, but never time out and kill a running browser.
function launch(exe, args, options) {
  return new Promise((resolve, reject) => {
    const child = spawn(exe, args, {...options, stdio:"ignore", windowsHide:true});
    const timer = setTimeout(() => { child.unref(); resolve(); }, 2000);
    child.once("error", error => { clearTimeout(timer); reject(error); });
    child.once("exit", code => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error("Browser launch failed."));
    });
  });
}

// Do not send OAuth data through a command shell. On Windows the script
// is fixed and the URL is passed separately as data.
export async function openBrowser(url, platform = process.platform, env = process.env, run = launch) {
  if (url.protocol !== "https:" || url.username || url.password) throw new Error("Invalid bank authorization URL.");
  const options = {env};
  try {
    if (platform === "darwin") return await run("/usr/bin/open", [url.href], options);
    if (platform === "win32") {
      const exe = windowsTool("WindowsPowerShell", "v1.0", "powershell.exe");
      return await run(exe, ["-NoProfile", "-NonInteractive", "-Command",
        "Start-Process -FilePath $env:MONEYFILE_LOGIN_URL -ErrorAction Stop"],
        {env:{...env, MONEYFILE_LOGIN_URL:url.href}});
    }
    if (platform === "linux" && (env.DISPLAY || env.WAYLAND_DISPLAY))
      return await run("xdg-open", [url.href], options);
  } catch {
    // A missing desktop opener should not end a valid PKCE attempt.
  }
  if (!process.stderr.isTTY || !process.stdin.isTTY || !process.stdout.isTTY || process.argv.includes("--json"))
    throw new Error("Open bank login in an interactive terminal.");
  const port = new URL(url.searchParams.get("redirect_uri")).port;
  console.error("Open this private link in your browser within five minutes. Do not share it.\n" +
    "For SSH, first forward local port " + port + " to 127.0.0.1:" + port + " on this host.\n" + url.href);
}

export async function loginBank(profile, store, {browse=openBrowser, request=fetch}={}) {
  store.checkSetup?.();
  const saved = store.load({allowMissing:true});
  const state = randomBytes(32).toString("hex");
  const callback = await loopback(state, saved ? Number(new URL(saved.redirectUrl).port) : 0);
  try {
    let client = saved?.client, verifier, code, tokens;
    const provider = {
      redirectUrl:callback.url, clientMetadata:clientMetadata(profile,callback.url), state:() => state,
      clientInformation:() => client, saveClientInformation:value => { client = value; },
      tokens:() => undefined, saveTokens:value => { checkGrant(profile,value); tokens = value; },
      saveCodeVerifier:value => { verifier = value; }, codeVerifier:() => verifier,
      async redirectToAuthorization(url) { await browse(url); code = await callback.wait(); },
      invalidateCredentials(scope) { if (scope === "all" || scope === "client") client = undefined; },
    };
    const options = {serverUrl:profile.url, scope:profile.scope, fetchFn:request};
    if (await auth(provider,options) !== "REDIRECT" || !code) throw new Error("Bank login did not return a code.");
    await auth(provider,{...options,authorizationCode:code});
    checkGrant(profile,tokens);
    store.save({client, tokens, redirectUrl:callback.url});
  } finally { callback.close(); }
}

export async function withBank(profile, store, run, request=fetch, record=store.load()) {
  checkGrant(profile,record?.tokens);
  const provider = {
    redirectUrl:record.redirectUrl, clientMetadata:clientMetadata(profile,record.redirectUrl),
    clientInformation:() => record.client, tokens:() => record.tokens,
    saveTokens(tokens) {
      // RFC 6749 allows unchanged scope to be omitted on refresh.
      const refreshed = {...tokens, scope:tokens.scope ?? record.tokens.scope};
      checkGrant(profile,refreshed);
      store.save({...record,tokens:refreshed});
      record.tokens = refreshed;
    },
    invalidateCredentials() { throw loginNeeded(profile.name); },
    saveCodeVerifier() { throw loginNeeded(profile.name); },
    redirectToAuthorization() { throw loginNeeded(profile.name); },
  };
  const client = new Client({name:"moneyfile",version:"0.1.0"});
  const transport = new StreamableHTTPClientTransport(new URL(profile.url),{authProvider:provider,fetch:request});
  try {
    await client.connect(transport);
    return await run(async (name,args) => {
      if (!profile.reads.has(name)) throw new Error("Unsupported bank read: " + name);
      const result = await client.callTool({name,arguments:args});
      const text = result.content?.find(item => item.type === "text")?.text;
      if (result.isError || !text) throw new Error(profile.name + " could not complete " + name + ".");
      const body = JSON.parse(text);
      const data = profile.name === "robinhood" ? body?.data : body;
      if (!data) throw new Error(profile.name + " returned no data for " + name + ".");
      return data;
    });
  } catch (error) {
    if (error instanceof UnauthorizedError || (error instanceof StreamableHTTPError && error.code === 401))
      throw loginNeeded(profile.name);
    throw error;
  } finally { await client.close(); }
}


// Inspect the new grant in memory before replacing any saved credential.
// A browser may still be signed into a different company.
export async function loginMercury(store, existing, options = {}) {
  const profile = bankProfile("mercury");
  let candidate;
  const staging = {checkSetup:store.checkSetup, load:store.load, save(record) { candidate = record; }};
  await loginBank(profile, staging, options);
  const accounts = await withBank(profile, staging, depositAccounts, options.request, candidate);
  if (!accounts.length) throw new Error("No Mercury deposit accounts found. Login was not saved.");
  const keys = accounts.map(a => a.id);
  if (existing.some(other => other !== store && keys.some(key => other.matches(key))))
    throw new Error("That Mercury business is already connected. Choose Reconnect for that business.");
  if (store.accountCount && !keys.some(key => store.matches(key)))
    throw new Error("These accounts do not match the selected Mercury business. The previous login was kept.");
  store.save(candidate);
  store.recordAccounts(keys);
  return [...new Set(accounts.map(a => a.legalBusinessName))];
}
