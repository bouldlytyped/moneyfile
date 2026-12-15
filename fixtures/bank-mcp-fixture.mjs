// Preloaded only in CLI subprocess tests. All bank RPC and credential reads are synthetic.
import {createRequire, syncBuiltinESMExports} from "node:module";
import {existsSync, readFileSync, unlinkSync, writeFileSync} from "node:fs";
import childProcess from "node:child_process";
import {EventEmitter} from "node:events";
import {join} from "node:path";
import {credential,saveSecret} from "../book/credentials.mjs";
import {openBankBook} from "../book/bank-access.mjs";
import assert from "node:assert/strict";
import {mock} from "node:test";

// Both CLI invocations sync the same Pacific statement day, even across UTC midnight.
mock.timers.enable({apis:["Date"], now:new Date("2026-11-30T03:00:00Z")});

// A single synthetic keychain shared across child processes, even when
// changing HOME to simulate a second device. Reject all legacy lookups.
const require = createRequire(import.meta.url);
function target(service,account) {
  if (service === "moneyfile.alphavantage") return join(process.cwd(),"alphavantage");
  assert.equal(service,"moneyfile.bank");
  assert.match(account,/^(robinhood|mercury|simplefin)\.[a-f0-9]{64}(?:\.[a-f0-9]{32})?$/);
  return join(process.cwd(),account);
}
class Entry {
  constructor(service,account,options) {
    if (process.platform === "linux") assert.equal(options.linux.store,"secret-service");
    if (!account.endsWith(".setup")) this.file = target(service,account);
  }
  getSecret() {
    if (process.platform === "darwin" && process.env.NO_READ && !this.saving) throw new Error("Unexpected secret read");
    return existsSync(this.file) ? readFileSync(this.file) : null;
  }
  setSecret(data) { this.saving = true; writeFileSync(this.file,data); }
  deleteCredential() {
    if (process.env.DENIED) throw new Error("Synthetic denial");
    if (!existsSync(this.file)) return false;
    unlinkSync(this.file);
    return true;
  }
}
require.cache[require.resolve("@napi-rs/keyring")] = { loaded:true, exports:{Entry} };
const spawn = childProcess.spawnSync;
childProcess.spawnSync = (bin,args,options) => {
  if (process.platform === "win32" && /\\(whoami|icacls)\.exe$/i.test(bin))
    return spawn(bin,args,options);
  assert.equal(bin,"/usr/bin/security");
  assert.deepEqual(args.slice(0,2),["find-generic-password","-s"]);
  assert.equal(args.length,5);
  return {status:existsSync(target(args[2],args[4])) ? 0 : 44};
};
childProcess.execFileSync = () => assert.fail("Unexpected child process");
const localFetch = globalThis.fetch;
childProcess.execFile = () => assert.fail("Unexpected child process");
childProcess.spawn = (bin,args,options) => {
  const child = new EventEmitter();
  child.unref = () => {};
  setImmediate(async () => {
    assert.ok(bin === "/usr/bin/open" || bin === "xdg-open" || bin.endsWith("powershell.exe"));
    const url = new URL(options.env?.MONEYFILE_LOGIN_URL ?? args[0]);
    assert.equal(url.origin,"https://mcp.mercury.com");
    const callback = new URL(url.searchParams.get("redirect_uri"));
    assert.equal(callback.hostname,"127.0.0.1");
    callback.searchParams.set("code","synthetic");
    callback.searchParams.set("state",url.searchParams.get("state"));
    assert.equal((await localFetch(callback)).status,200);
    child.emit("exit",0);
  });
  return child;
};
syncBuiltinESMExports();
if (!process.env.NO_READ) saveSecret(credential("moneyfile.alphavantage","moneyfile"),Buffer.from("fixture"));
if (process.env.OWNER) {
  for (const stream of [process.stdin,process.stdout,process.stderr]) Object.defineProperty(stream,"isTTY",{value:true});
}
if (process.env.ENROLL) {
  const {db,credentials,mercuryStore} = openBankBook();
  try {
    for (const [i,name] of process.env.ENROLL.split(",").entries()) {
      const store = name.startsWith("mercury:") ? mercuryStore("00000000-0000-4000-8000-" + String(i).padStart(12,"0")) : credentials(name);
      store.save({
        // Let the OS pick a free loopback port for synthetic reconnects.
        redirectUrl:"http://127.0.0.1:0/callback", client:{client_id:"fixture"},
        tokens:{access_token:name.split(":").at(-1),scope:name === "robinhood" ? "internal" : "read offline_access"},
      });
    }
  } finally { db.close(); }
}

globalThis.fetch = async (url,init={}) => {
  if (process.env.NO_NETWORK) throw new Error("Unexpected network request");
  if (url.host === "www.alphavantage.co")
    return Response.json({"Global Quote":{"01. symbol":"EX","05. price":"5","07. latest trading day":"2026-11-27"}});
  if (url.host === "bridge.simplefin.org") {
    if (init.method === "POST") return new Response("https://demo:fixture@bridge.simplefin.org/simplefin");
    assert.equal(init.headers.Authorization,"Basic "+Buffer.from("demo:fixture").toString("base64"));
    return Response.json({connections:[{conn_id:"c",org_name:"Bank"}],errlist:[],accounts:[
      {id:"checking",name:"Daily",conn_id:"c",currency:"USD",balance:"10.00","balance-date":1795910400,transactions:[]},
    ]});
  }
  const {origin,pathname} = new URL(url);
  const mercury = origin === "https://mcp.mercury.com";
  if (mercury && pathname !== "/mcp") {
    if (pathname.includes("oauth-protected-resource")) return Response.json({resource:origin+"/mcp",authorization_servers:[origin]});
    if (pathname.includes("oauth-authorization-server")) return Response.json({issuer:origin,
      authorization_endpoint:origin+"/authorize",token_endpoint:origin+"/token",registration_endpoint:origin+"/register",
      response_types_supported:["code"],code_challenge_methods_supported:["S256"]});
    if (pathname === "/register") return Response.json({...JSON.parse(init.body),client_id:"demo"});
    assert.equal(pathname,"/token");
    return Response.json({access_token:process.env.COMPANY,token_type:"Bearer",scope:"read offline_access"});
  }
  if (!mercury) assert.equal(String(url),"https://agent.robinhood.com/mcp/trading");
  if (init.method === "GET") return new Response(null,{status:405});
  const message = JSON.parse(init.body);
  if (message.id === undefined) return new Response(null,{status:202});
  let result;
  if (message.method === "initialize") {
    result = {protocolVersion:message.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:"fixture",version:"1"}};
  } else if (mercury) {
    const id = new Headers(init.headers).get("authorization").slice(7);
    const business = id;
    const data = {getAccounts:{accounts:(business === "Alder" ? ["checking","savings"] : ["checking"]).map(kind =>
      ({id:business+"-"+kind,name:kind,kind,legalBusinessName:business+" LLC",createdAt:"2026-11-01"}))},
      listTransactions:{transactions:[]}};
    assert.ok(Object.hasOwn(data,message.params.name));
    result = {content:[{type:"text",text:JSON.stringify({page:{},...data[message.params.name]})}]};
  } else {
    assert.equal(message.method,"tools/call");
    const row = {id:"purchase",date:"2026-11-29T20:00:00Z",
      amount:"1.25",status:"POSTED",type:"PURCHASE",merchant:"Example"};
    const feeds = {
      get_bank_accounts:{bank_accounts:[{id:"checking",name:"Checking",account_type:"CHECKING",current_balance:"15.00"}]},
      get_banking_transactions:{status:"ok",transactions:[]},
      get_credit_card_account:{credit_account:{}},get_credit_transactions:{status:"ok",transactions:[row]},
      get_accounts:{accounts:[{account_number:"1234"}]},get_portfolio:{currency:"USD",cash:"5",total_value:"10"},
      get_equity_positions:{positions:[{symbol:"EX",quantity:"1"}]},get_option_positions:{positions:[]},
    };
    assert.ok(Object.hasOwn(feeds,message.params.name));
    result = {content:[{type:"text",text:JSON.stringify({data:feeds[message.params.name]})}]};
  }
  return Response.json({jsonrpc:"2.0",id:message.id,result});
};
