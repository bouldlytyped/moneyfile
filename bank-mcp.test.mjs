import { createLedger } from "./book/store.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {mkdtempSync,rmSync,renameSync,copyFileSync,readFileSync,readdirSync,unlinkSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {bankProfile,loginBank,withBank} from "./bank-mcp.mjs";
import {syncBank} from "./bank-sync.mjs";

const readOnly = {moneyfile_access:"read_only", provider_access:"read_only"};
const memory = initial => {
  let value = initial;
  return {load:() => value, save:record => { value = structuredClone(record); }, recordAccounts() {}};
};
function oauthServer(profile,grant) {
  const origin = new URL(profile.url).origin;
  let challenge;
  const request = async (url,{body}={}) => {
    const path = new URL(url).pathname;
    if (path.includes("oauth-protected-resource")) return Response.json({resource:profile.url,
      authorization_servers:[origin],scopes_supported:["read","write","offline_access"]});
    if (path.includes("oauth-authorization-server")) return Response.json({issuer:origin,
      authorization_endpoint:origin+"/authorize",token_endpoint:origin+"/token",registration_endpoint:origin+"/register",
      response_types_supported:["code"],code_challenge_methods_supported:["S256"]});
    if (path === "/register") {
      const metadata = JSON.parse(body);
      assert.equal(metadata.client_name,"Moneyfile");
      assert.equal(metadata.scope,profile.scope);
      return Response.json({...metadata,client_id:"demo"});
    }
    assert.equal(path,"/token");
    if (body.get("grant_type") === "refresh_token") {
      assert.equal(body.get("refresh_token"),"refresh");
      return Response.json({token_type:"Bearer",access_token:"renewed"});
    }
    assert.equal(body.get("code"),"demo-code");
    assert.equal(createHash("sha256").update(body.get("code_verifier")).digest("base64url"),challenge);
    return Response.json({access_token:"demo",refresh_token:"refresh",token_type:"Bearer",scope:grant});
  };
  const browse = async url => {
    assert.equal(url.searchParams.get("scope"),profile.scope);
    assert.equal(url.searchParams.get("code_challenge_method"),"S256");
    challenge = url.searchParams.get("code_challenge");
    const callback = new URL(url.searchParams.get("redirect_uri"));
    callback.searchParams.set("code","demo-code");
    callback.searchParams.set("state","wrong");
    assert.equal((await fetch(callback)).status,400);
    callback.searchParams.set("state",url.searchParams.get("state"));
    assert.equal((await fetch(callback)).status,200);
  };
  return {request,browse};
}

test("interactive Mercury login checks PKCE, callback state and the granted scope before replacing a credential",async () => {
  const p = bankProfile("mercury"), store = memory();
  await loginBank(p,store,oauthServer(p,"read offline_access"));
  const first = store.load();
  assert.equal(first.tokens.access_token,"demo");
  await assert.rejects(loginBank(p,store,oauthServer(p,"read write")),/permission/);
  assert.deepEqual(store.load(),first);
});

function bankCLI(t) {
  const dir = mkdtempSync(join(tmpdir(),"moneyfile-bank-test-"));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  const local = name => fileURLToPath(new URL(name,import.meta.url));
  const path = join(dir,"test.sqlite");
  const call = (args, {file=path, home=dir, error, env={}, owner=false, input, script}={}) => {
    const result = spawnSync(process.execPath,["--import",new URL("./fixtures/bank-mcp-fixture.mjs",import.meta.url).href,
      ...(script ? ["--input-type=module","-e",script] : [local("./bin/moneyfile.mjs"),...args,...(owner?[]:["--json"])])],
      {env:{SystemRoot:process.env.SystemRoot,HOME:home,USERPROFILE:home,LOCALAPPDATA:home,XDG_DATA_HOME:home,PATH:dir,DISPLAY:":fixture",MONEYFILE_LEDGER_PATH:file,OWNER:owner?"1":"",...env},cwd:dir,encoding:"utf8",input});
    if (error) {
      assert.equal(result.status,1);
      assert.match(result.stderr,error);
      return result.stderr;
    }
    assert.equal(result.status,0,result.stderr);
    return owner ? result.stdout : JSON.parse(result.stdout);
  };
  call(["init","--plain"]);
  return {dir,path,call};
}

test("standalone binary syncs the Robinhood MCP fixture twice against one isolated ledger", t => {
  const {call} = bankCLI(t);
  call(["connections"],{env:{ENROLL:"robinhood"}});
  const first = call(["sync","robinhood"]);
  assert.equal(first.accounts.find(a => a.name === "Gold Card").added,1);
  assert.equal(first.brokerage[0].positions,1);
  const [health]=call(["status"]).sync;
  assert.equal(health.source,"robinhood");
  assert.equal(health.status,"ok");
  assert.ok(Date.parse(health.last_success)>=Date.parse(health.last_attempt));
  assert.equal(call(["connections","robinhood"]).connections[0].account_count,3);
  assert.ok(call(["sync","robinhood"]).accounts.every(a => a.added === 0 && a.updated === 0));
  call(["sync","Gold Card"],{error:/choose robinhood, mercury, simplefin, stocks, or crypto/});
  assert.equal(call(["accounts"]).transactions.accounts.find(a => a.name === "Gold Card").count,1);
});

test("first bank sync returns actionable account choices and accepts an explicit file link", t => {
  const {dir,path,call} = bankCLI(t);
  writeFileSync(join(dir,"card.csv"),"Date,Description,Amount\n2026-11-29,Example,-1.25\n");
  call(["import","card.csv","--account","Personal","--kind","credit_card","--spending-sign","negative","--apply"]);
  const file = call(["accounts"]).transactions.accounts[0];
  call(["connections"],{env:{ENROLL:"robinhood"}});
  const before = readFileSync(path);
  const failure = JSON.parse(call(["sync","robinhood"],{error:/account_choice_required/}));
  assert.equal(failure.choices.length,1);
  assert.equal(call(["status"]).sync[0].action,"match");
  const [choice] = failure.choices;
  assert.equal(choice.candidates[0].id,file.id);
  assert.equal(choice.name,"Gold Card");
  assert.deepEqual(readFileSync(path),before);
  const answer = JSON.stringify({[choice.source_id]:file.id});
  const report = call(["sync","robinhood","--input",answer]);
  assert.equal(call(["status"]).sync[0].status,"ok");
  assert.equal(report.accounts.find(r=>r.linked_account_id===file.id).held_for_review,1);
  assert.equal(call(["spending","2026-11"]).classified_minor,"125");
  assert.ok(call(["sync","robinhood"]).accounts.every(a=>a.added===0));
  const cards = call(["accounts"]).transactions.accounts.filter(a=>a.kind==="credit_card");
  assert.deepEqual(cards.map(a=>[a.id,a.name,a.source]),[[file.id,file.name,"robinhood"]]);
  call(["sync","robinhood","--input",answer],{error:/already connected/});
  assert.equal(call(["verify"]).ok,true);
});

test("Mercury refreshes a token, reconciles two businesses, and rejects unsupported calls",async t => {
  const dir = mkdtempSync(join(tmpdir(),"moneyfile-mercury-cli-"));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  const profile = bankProfile("mercury");
  const credentials = Object.fromEntries(["mercury","second"].map(id => [id,memory({
    redirectUrl:"http://127.0.0.1:1234/callback",client:{client_id:"demo",issuer:new URL(profile.url).origin},
    tokens:{access_token:id,scope:"read offline_access",refresh_token:"refresh",issuer:new URL(profile.url).origin},
  })]));
  const request = async (url,init={}) => {
    if (String(url) !== profile.url) return oauthServer(profile).request(url,init);
    if (init.method === "GET") return new Response(null,{status:405});
    const token = new Headers(init.headers).get("authorization");
    if (token === "Bearer mercury") return new Response(null,{status:401});
    const id = token === "Bearer renewed" ? "business1" : "business2";
    const msg = JSON.parse(init.body);
    if (msg.id === undefined) return new Response(null,{status:202});
    let result;
    if (msg.method === "initialize") {
      result = {protocolVersion:msg.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:"fixture",version:"1"}};
    } else {
      const data = {getAccounts:{accounts:[{id,kind:"checking",legalBusinessName:id,createdAt:"2026-11-01"}]},
        getAccountStatements:{statements:[{id:"statement",startDate:"2026-11-01",endDate:"2026-11-30",
          endingBalance:1,transactions:[{id:"tx"}]}]},listTransactions:{transactions:[{id:"tx",accountId:id,
          kind:"deposit",postedAt:"2026-11-04T12:00:00Z",amount:1}]}};
      assert.ok(Object.hasOwn(data,msg.params.name));
      result = {content:[{type:"text",text:JSON.stringify({page:{},...data[msg.params.name]})}]};
    }
    return Response.json({jsonrpc:"2.0",id:msg.id,result});
  };
  const options = {credentials:Object.values(credentials),request,path:join(dir,"test.sqlite")};
  createLedger(options.path).close();
  options.now = new Date("2026-11-30T12:00:00Z");
  const rolling = await syncBank("mercury",undefined,options);
  assert.deepEqual(rolling.accounts.map(row => [row.added,row.start,row.end]),[
    [1,"2026-11-01","2026-11-30"],[1,"2026-11-01","2026-11-30"],
  ]);
  assert.deepEqual((await syncBank("mercury","2026-11",options)).accounts.map(r => r.added),[0,0]);
  assert.equal(credentials.mercury.load().tokens.scope,"read offline_access");
  assert.deepEqual((await syncBank("mercury","2026-11",options)).accounts.map(r => r.added),[0,0]);
});

test("bank MCP clients only dispatch reviewed reads", async () => {
  const allowed = {
    mercury: ["getAccounts","getAccountStatements","listTransactions"],
    robinhood: ["get_bank_accounts","get_banking_transactions","get_credit_card_account","get_credit_transactions",
      "get_accounts","get_portfolio","get_equity_positions","get_option_positions","get_crypto_positions"],
  };
  for (const [name,tools] of Object.entries(allowed)) {
    const profile = bankProfile(name);
    assert.deepEqual(profile.reads,new Set(tools));
    const store = memory({tokens:{access_token:"fixture",scope:profile.scope}});
    const sent = [];
    const request = async (url,init) => {
      if (init.method === "GET") return new Response(null,{status:405});
      const msg = JSON.parse(init.body);
      if (msg.id === undefined) return new Response(null,{status:202});
      if (msg.method === "tools/call") sent.push(msg.params.name);
      return Response.json({jsonrpc:"2.0",id:msg.id,result:{protocolVersion:msg.params.protocolVersion,
        capabilities:{tools:{}},serverInfo:{name:"fixture",version:"1"}}});
    };
    await withBank(profile,store,async read => {
      for (const tool of ["requestSendMoney","requestTransferMoney","updateTransaction","place_equity_order","cancel_option_order","unknownTool"])
        await assert.rejects(read(tool,{}),/Unsupported bank read/);
    },request);
    assert.deepEqual(sent,[]);
  }
});

test("bank credentials stay with one file and local enrollment across direct and aggregate sync", t => {
  const {dir,path,call} = bankCLI(t);
  const saved = {name:"robinhood",status:"saved",login_count:1,account_count:null,
    moneyfile_access:"read_only",provider_access:"may_allow_agentic_trading"};
  const empty = {connections:[]};
  const other = join(dir,"other.moneyfile"), home = join(dir,"other-device");
  const env = {NO_READ:"1",NO_NETWORK:"1"};
  assert.deepEqual(call(["connections"],{env:{...env,ENROLL:"robinhood"}}),{connections:[saved]});
  const summary = call(["connections"],{owner:true,env});
  assert.match(summary,/Moneyfile will only read from Robinhood/);
  assert.doesNotMatch(summary,/Agentic|permission to trade/);
  call(["backup",other]);
  for (const where of [{file:other},{home}]) {
    assert.deepEqual(call(["connections"],{...where,env}),empty);
    assert.deepEqual(call(["sync"],{...where,env}).banks,[]);
    call(["sync","robinhood"],{...where,env,error:/login robinhood/});
    call(["sync","mercury"],{...where,env,error:/login mercury/});
  }
  assert.equal(call(["sync"]).banks[0].source,"robinhood");
  const original = join(dir,"original");
  renameSync(path,original);
  createLedger(path).close();
  assert.deepEqual(call(["connections"],{env}),empty);
  call(["sync","robinhood"],{env,error:/login robinhood/});
  renameSync(other,path);
  assert.deepEqual(call(["connections"],{env}),{connections:[{...saved,status:"changed"}]});
  call(["sync","robinhood"],{env,error:/File replaced/});
  assert.match(call(["disconnect","robinhood"],{owner:true,env}),/Disconnected/);
  assert.deepEqual(call(["connections"]),empty);
});

test("disconnect is owner-only, retryable and scoped to one registration, preserving all evidence", t => {
  const {dir,path,call} = bankCLI(t);
  const other = join(dir,"other.moneyfile");
  call(["connections"],{env:{ENROLL:"robinhood,mercury:Alder,mercury:Birch"}});
  call(["sync","robinhood"]);
  const prior = readFileSync(path);
  copyFileSync(path,other);
  call(["connections"],{file:other,env:{ENROLL:"robinhood"}});
  assert.match(call(["describe","disconnect"]).example,/disconnect mercury$/);
  assert.ok(call(["describe"]).commands.includes("connections"));
  call(["disconnect","mercury"],{error:/interactive terminal/});
  call(["disconnect","all"],{owner:true,error:/one of/});
  call(["disconnect","mercury"],{owner:true,input:"2\n",env:{DENIED:"1"},error:/Run moneyfile disconnect/});
  assert.deepEqual(call(["connections"]).connections.map(c=>[c.name,c.login_count]),[["robinhood",1],["mercury",2]]);
  const mercury = call(["disconnect","mercury"],{owner:true,input:"2\n"});
  assert.match(mercury,/Disconnected 1 Mercury login on this computer\./);
  assert.doesNotMatch(mercury,/revoke/i);

  const robinhood = call(["disconnect","robinhood"],{owner:true});
  assert.match(robinhood,/Your records are still in your local moneyfile\./);
  assert.doesNotMatch(robinhood,/revoke/i);
  assert.match(call(["disconnect","robinhood"],{owner:true}),/already disconnected/);
  assert.deepEqual(call(["connections"]),{connections:[{...readOnly,name:"mercury",status:"saved",login_count:1,account_count:null}]});
  assert.deepEqual(readFileSync(path),prior);
  call(["sync","robinhood"],{error:/login robinhood/});
  assert.equal(call(["connections"],{file:other}).connections[0].status,"saved");
  assert.equal(call(["sync","robinhood"],{file:other}).accounts[0].added,0);
});

test("a missing bank credential is reported and can be disconnected without fetching", t => {
  const {dir,call} = bankCLI(t);
  call(["connections"],{env:{ENROLL:"mercury:Birch"}});
  unlinkSync(join(dir,readdirSync(dir).find(name=>name.startsWith("mercury."))));
  assert.deepEqual(call(["connections"]),{connections:[{...readOnly,name:"mercury",status:"missing",login_count:1,account_count:null}]});
  call(["sync","mercury"],{env:{NO_NETWORK:"1"},error:/Missing credential for mercury\./});
  call(["disconnect","mercury"],{owner:true});
  assert.deepEqual(call(["connections"]),{connections:[]});
});

test("SimpleFIN registration is local even when a backup contains selected accounts", t => {
  const {dir,path,call} = bankCLI(t);
  const script = `import {bankAction} from ${JSON.stringify(new URL("./bank-actions.mjs",import.meta.url).href)};
    const setupToken = Buffer.from("https://bridge.simplefin.org/simplefin/claim/demo").toString("base64");
    const messages = [];
    const setup = (token,select) => bankAction("connect","simplefin",process.env.MONEYFILE_LEDGER_PATH,{
      message:text=>messages.push(text),secret:prompt=>{messages.push(prompt); return token;},
      select,
    });
    const cancelled = await setup("");
    const stopped = await setup(setupToken,()=>undefined).catch(e=>({message:e.message,saved:e.loginSaved}));
    const result = await bankAction("accounts","simplefin",process.env.MONEYFILE_LEDGER_PATH,{
      message:text=>messages.push(text),select:(prompt,choices)=>choices[0],
    });
    if (JSON.stringify({messages,result}).includes(setupToken)) throw Error("Setup token in output");
    console.log(JSON.stringify({messages,cancelled,stopped,result}));`;
  const {messages,cancelled,stopped,result} = call([],{script});
  assert.equal(cancelled.data.status,"cancelled");
  assert.equal(stopped.saved,true);
  assert.match(stopped.message,/SimpleFIN login saved\. Selection cancelled/);
  assert.match(messages.join("\n"),/New App Connection[\s\S]*Name it Moneyfile[\s\S]*Paste the token here \(hidden\)/);
  assert.equal(result.data.accounts.length,0);
  assert.match(result.message,/1 account skipped/);
  call(["sync","simplefin"],{env:{NO_NETWORK:"1"},error:/moneyfile simplefin accounts/});
  assert.match(call(["simplefin","accounts"],{owner:true,input:"2\n"}),/Daily/);
  assert.match(call(["simplefin","accounts"],{owner:true}),/All accounts are already linked\.\nSynced 1 account/);
  assert.deepEqual(call(["connections"],{env:{NO_READ:"1"}}),{connections:[{...readOnly,name:"simplefin",status:"saved",login_count:1,account_count:1}]});
  const other = join(dir,"copy.moneyfile");
  call(["backup",other]);
  assert.equal(call(["sync","simplefin"]).accounts.length,1);
  const prior = readFileSync(path);
  for (const file of [other,path]) {
    if (file === path) call(["disconnect","simplefin"],{owner:true});
    const env = {NO_READ:"1",NO_NETWORK:"1"};
    call(["sync","simplefin"],{file,env,error:/simplefin connect/});
    call(["simplefin","accounts"],{file,env,owner:true,error:/simplefin connect/});
    assert.deepEqual(call(["sync"],{file,env}).banks,[]);
  }
  assert.deepEqual(readFileSync(path),prior);
});

test("Mercury groups existing company logins, supports adding more and disconnects the selected business", t => {
  const {call} = bankCLI(t);
  const listing = () => call(["connections","mercury"],{env:{NO_READ:"1",NO_NETWORK:"1"}}).connections[0];
  const login = (company,input,error) => call(["login","mercury"],{owner:true,input,env:{COMPANY:company},error});
  call(["connections"],{env:{ENROLL:"mercury:Alder,mercury:Birch"}});
  assert.equal(call(["sync","mercury"]).accounts.length,3);
  assert.deepEqual(listing().logins.map(l => [l.business,l.account_count]),[["Alder LLC",2],["Birch LLC",1]]);
  assert.doesNotMatch(JSON.stringify(listing()),/mercury-2/);
  assert.match(login("Cedar","3\n"),/Cedar LLC/);
  assert.equal(call(["sync"]).banks[0].accounts.length,4);
  assert.deepEqual(call(["connections"]),{connections:[{...readOnly,name:"mercury",status:"saved",login_count:3,account_count:4}]});
  login("Birch","4\n",/already connected/);
  login("Dogwood","1\n",/do not match/);
  assert.match(login("Alder","1\n"),/Authorized Mercury/);
  assert.match(call(["disconnect","mercury"],{owner:true,input:"\n"}),/cancelled/);
  assert.equal(listing().login_count,3);
  call(["disconnect","mercury"],{owner:true,input:"2\n"});
  assert.equal(listing().account_count,3);
  assert.deepEqual(call(["sync","mercury"]).accounts.map(a=>a.name),
    ["Alder LLC · checking","Alder LLC · savings","Cedar LLC · checking"]);
  assert.ok(call(["accounts"]).transactions.accounts.some(a => a.name.startsWith("Birch LLC")));
  call(["disconnect","mercury"],{owner:true,input:"3\n"});
  assert.deepEqual(call(["connections"]),{connections:[]});
  assert.match(login("Birch"),/Birch LLC/);
  assert.equal(call(["sync","mercury"]).accounts.length,1);
});
