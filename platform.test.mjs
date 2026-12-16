import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { credential } from "./book/credentials.mjs";
import { dataDirectory, windowsTool, writeLocal } from "./book/platform.mjs";
import { createLedger } from "./book/store.mjs";
import { backupBook } from "./book/backup.mjs";
import { openBrowser } from "./bank-mcp.mjs";
import { lookupQuotes, setupQuoteKey } from "./quotes.mjs";

function isolate(t) {
  const dir = mkdtempSync(join(tmpdir(), "moneyfile Café # "));
  const home = {HOME:dir, USERPROFILE:dir, LOCALAPPDATA:dir, XDG_DATA_HOME:dir,
    SystemRoot:process.env.SystemRoot || "C:\\Windows"};
  const before = Object.keys(home).map(k => [k,process.env[k]]);
  Object.assign(process.env,home);
  t.after(() => {
    for (const [k,v] of before) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(dir, { recursive:true, force:true });
  });
  assert.ok(dataDirectory().startsWith(dir));
  return dir;
}

function mockStore(t, Entry) {
  const require = createRequire(import.meta.url);
  const module = require.resolve("@napi-rs/keyring");
  const prior = require.cache[module];
  require.cache[module] = { loaded:true, exports:{ Entry } };
  t.after(() => { if (prior) require.cache[module] = prior; else delete require.cache[module]; });
}

test("local metadata respects native absolute user directories", () => {
  assert.equal(dataDirectory("darwin", {}, "/Users/A"), "/Users/A/Library/Application Support/moneyfile");
  assert.equal(dataDirectory("linux", {XDG_DATA_HOME:"/data"}, "/home/a"), "/data/moneyfile");
  assert.equal(dataDirectory("linux", {XDG_DATA_HOME:"relative"}, "/home/a"), "/home/a/.local/share/moneyfile");
  assert.equal(dataDirectory("win32", {LOCALAPPDATA:"D:\\Local"}, "C:\\Users\\A"), "D:\\Local\\moneyfile");
  assert.equal(dataDirectory("win32", {}, "C:\\Users\\A"), "C:\\Users\\A\\AppData\\Local\\moneyfile");
});

test("Linux requires Secret Service even when unavailable and preserves arbitrary bytes", t => {
  let value, calls = 0;
  mockStore(t, class {
    constructor(service, account, options) {
      assert.deepEqual(options, {linux:{store:"secret-service"}});
      if (++calls > 1) throw new Error("no service");
    }
    setSecret(bytes) { value = bytes.toString("utf8"); }
    getSecret() { return Buffer.from(value); }
  });
  const item = credential("v","a","linux");
  const secret = Buffer.from([0,128,255,1,0]);
  item.setSecret(secret);
  assert.deepEqual(item.getSecret(), secret);
  assert.throws(() => credential("v","a","linux"), /no service/);
  assert.equal(calls,2);
});

test("Windows credentials require both local authenticated ciphertext and the native wrapping key", t => {
  isolate(t);
  const items = new Map();
  mockStore(t, class {
    constructor(service,account) { this.name = service + account; }
    getSecret() { return items.get(this.name) ?? null; }
    setSecret(bytes) { assert.equal(bytes.length,32); items.set(this.name,bytes); }
    deleteCredential() { items.delete(this.name); }
  });
  const record = () => credential("bank","id","win32");
  const secret = Buffer.from("sensitive token".repeat(1000));
  record().setSecret(secret);
  assert.deepEqual(record().getSecret(),secret);
  const dir = join(dataDirectory(),"credentials");
  const [name] = readdirSync(dir);
  const file = join(dir,name);
  const bytes = readFileSync(file);
  assert.ok(!bytes.includes(Buffer.from("sensitive token")));
  record().setSecret(secret);
  assert.notDeepEqual(readFileSync(file),bytes);
  assert.equal(items.size,1);
  bytes[44] ^= 1;
  writeFileSync(file,bytes);
  assert.throws(() => record().getSecret());
  items.clear();
  assert.equal(record().getSecret(),null);
  record().setSecret(secret);
  record().deleteCredential();
  assert.equal(items.size,0);
  assert.deepEqual(readdirSync(dir),[]);
});

test("price setup stores a verified key and never passes store failures to the network", async t => {
  const path = join(isolate(t), "quotes.moneyfile");
  createLedger(path).close();
  let bytes, denied = false;
  mockStore(t, class {
    constructor(service) { assert.equal(service,"moneyfile.alphavantage"); }
    getSecret() { if (denied) throw Error("private details"); return bytes; }
    setSecret(data) { bytes = data; }
  });
  setupQuoteKey("alphavantage", () => "synthetic");
  const [quote] = await lookupQuotes(["XYZ"], {path, pace:async()=>{}, request:async url => {
    assert.equal(url.searchParams.get("apikey"),"synthetic");
    return Response.json({"Global Quote":{"01. symbol":"XYZ","05. price":"2.99","07. latest trading day":"2026-10-01"}});
  }});
  assert.equal(quote.price,"2.99");
  denied = true;
  const [failure] = await lookupQuotes(["ABC"], {path, request:async () => assert.fail()});
  assert.match(failure.message,/Cannot read the Alpha Vantage key/);
  assert.doesNotMatch(failure.message,/private details|synthetic/);
});

test("publication is private, exclusive and cleans up staging in Unicode directories", t => {
  const folder = join(isolate(t),"Test records");
  const file = join(folder,"日.moneyfile"), copy = join(folder,"backup.moneyfile"), pin = join(folder,"pin");
  createLedger(file).close();
  backupBook(file,copy);
  writeLocal(pin,"original",false);
  assert.throws(() => writeLocal(pin,"other",false), {code:"EEXIST"});
  assert.equal(readFileSync(pin,"utf8"),"original");
  writeLocal(pin,"updated");
  assert.equal(readFileSync(pin,"utf8"),"updated");
  assert.deepEqual(readdirSync(folder).sort(),["backup.moneyfile","pin","日.moneyfile"]);
  if (process.platform !== "win32") {
    for (const path of [file,copy,pin,folder]) assert.equal(statSync(path).mode & 0o077,0);
  } else {
    // Read explicit and inherited rules without depending on Get-Acl module autoloading.
    const shell = windowsTool("WindowsPowerShell","v1.0","powershell.exe");
    const acl = spawnSync(shell, ["-NoProfile","-NonInteractive","-Command",
      "[IO.File]::GetAccessControl($env:TEST_FILE).GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]).Count"],
      {env:{...process.env,TEST_FILE:file},encoding:"utf8"});
    assert.equal(acl.status,0,acl.stderr);
    assert.equal(acl.stdout.trim(),"1",acl.stderr);
  }
});

test("browser launch keeps URLs out of shell code and rejects non-HTTPS requests", async t => {
  isolate(t);
  const link = new URL("https://example.org/login?state=a&x=$foo;bar");
  const calls = [];
  const run = async (...args) => calls.push(args);
  for (const platform of ["darwin","linux","win32"]) await openBrowser(link,platform,{DISPLAY:":1"},run);
  assert.equal(calls[0][0],"/usr/bin/open");
  assert.equal(calls[1][0],"xdg-open");
  for (const [,args,options] of calls.slice(0,2)) {
    assert.deepEqual(args,[link.href]);
    assert.ok(!options.shell);
  }
  const [exe,args,options] = calls[2];
  assert.match(exe,/powershell\.exe$/);
  assert.ok(!args.join(" ").includes(link.href));
  assert.equal(options.env.MONEYFILE_LOGIN_URL,link.href);
  await assert.rejects(openBrowser(new URL("file:///tmp/file"),"linux",{},run), /Invalid/);
});

test("headless OAuth shows the private link only to an interactive terminal", async t => {
  const link = new URL("https://example.org/login");
  link.searchParams.set("redirect_uri","http://127.0.0.1:54321/callback");
  link.searchParams.set("state","test-state");
  const messages = [];
  t.mock.method(console,"error",text => messages.push(text));
  for (const stream of [process.stdin,process.stdout,process.stderr]) {
    const original = Object.getOwnPropertyDescriptor(stream,"isTTY");
    Object.defineProperty(stream,"isTTY",{configurable:true,value:false});
    t.after(() => {
      if (original) Object.defineProperty(stream,"isTTY",original);
      else delete stream.isTTY;
    });
  }
  const run = () => assert.fail("No desktop");
  await assert.rejects(openBrowser(link,"linux",{},run), /interactive terminal/);
  assert.deepEqual(messages,[]);
  for (const stream of [process.stdin,process.stdout,process.stderr])
    Object.defineProperty(stream,"isTTY",{configurable:true,value:true});
  await openBrowser(link,"linux",{},run);
  assert.match(messages[0],/127\.0\.0\.1:54321/);
  assert.ok(messages[0].endsWith(link.href));
});
