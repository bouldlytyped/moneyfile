// Exercise the archive through npm's real global launcher, far from the checkout.
// Use a throwaway prefix and home so this never replaces a developer's installation.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {createHash} from "node:crypto";
import {existsSync, mkdtempSync, readFileSync, realpathSync, rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {delimiter, dirname, join, resolve} from "node:path";
import manifest from "../package.json" with {type:"json"};

const filename = manifest.name+"-"+manifest.version+".tgz";
const archive = resolve("dist",filename);
const hash = createHash("sha256").update(readFileSync(archive)).digest("hex");
assert.equal(readFileSync(archive+".sha256","utf8").trim(),hash+"  "+filename);

const home = realpathSync(mkdtempSync(join(tmpdir(),"Moneyfile install ")));
const prefix = join(home,"Global tools");
const windows = process.platform==="win32";
const bin = windows ? prefix : join(prefix,"bin");
const env = {
  HOME:home, USERPROFILE:home, LOCALAPPDATA:home, XDG_DATA_HOME:home,
  SystemRoot:process.env.SystemRoot, PATHEXT:process.env.PATHEXT, PATH:[bin,dirname(process.execPath)].join(delimiter),
};
const options = {cwd:home,env,encoding:"utf8"};
const npm = (...args) => execFileSync(process.execPath,[process.env.npm_execpath,...args,
  "--global","--prefix",prefix,"--ignore-scripts","--no-audit","--no-fund"],{cwd:home,encoding:"utf8"}).trim();
function cli(...args) {
  // All arguments are fixed test literals. No paths enter the Windows shell.
  return (windows
    ? execFileSync(process.env.ComSpec,["/d","/c","moneyfile.cmd",...args],options)
    : execFileSync(join(bin,"moneyfile"),args,options)).trim();
}
const json = (...args) => JSON.parse(cli(...args,"--json"));

try {
  npm("install","--include=optional",archive);
  const installed = join(npm("root"),manifest.name);
  assert.ok(installed.startsWith(prefix));
  const pkg = JSON.parse(readFileSync(join(installed,"package.json"),"utf8"));
  assert.equal(pkg.name,"moneyfile");
  assert.equal(pkg.version,manifest.version);
  assert.equal(pkg.bin.moneyfile,"bin/moneyfile.mjs");
  assert.equal(pkg.private,undefined);
  assert.equal(pkg.scripts,undefined);
  assert.equal(pkg.license,"MIT");
  assert.deepEqual(readFileSync(join(installed,"LICENSE")),readFileSync("LICENSE"));
  for (const file of manifest.files.filter(file=>file.startsWith("design/brand/"))) {
    assert.deepEqual(readFileSync(join(installed,file)),readFileSync(file),file);
  }
  assert.ok(!existsSync(join(installed,"gitignore")));
  assert.equal(cli("--version"),manifest.version);
  assert.equal(json("-v").version,manifest.version);
  assert.match(cli("--help"),/moneyfile install-finder/);
  assert.ok(json("describe").commands.includes("backup"));
  assert.match(cli("describe","--guide"),/transactions.*--compact/);
  assert.equal(json("describe","transactions").options.compact,"boolean");
  assert.ok(json("describe").commands.includes("context"));
  assert.equal(json("status").protection,"missing");

  // Exercise lazy imports and the platform binding without using real credentials.
  execFileSync(process.execPath,["--input-type=module","--eval",`
    import assert from "node:assert/strict";
    import {createTestApp} from "tui";
    import {homeView} from "./home-tui.mjs";
    import {ledgerFile} from "./book/store.mjs";
    import "./book/finder.mjs";
    import "./book/scheduled-sync.mjs";
    import "./bank-mcp.mjs";
    import "@napi-rs/keyring";
    const view = homeView({},ledgerFile,"Help",()=>{});
    const app = createTestApp({...view,columns:80,rows:24});
    assert.match(app.screen().join(" "),/Welcome to Moneyfile.*Explore a sample/);
    assert.ok(app.find("┏━━┳━━┓"));
  `],{...options,cwd:installed});
  execFileSync(process.execPath,[join(installed,"fixtures","test-ledger.mjs"),"sample.moneyfile"],options);
  json("open","sample.moneyfile");
  const summary = json("spending","2026-11","--summary");
  assert.equal(summary.classified_minor,"24000");
  assert.equal(summary.unclassified_minor,"900");
  assert.equal(json("backup","copy.moneyfile").ok,true);
  assert.equal(json("restore","copy.moneyfile","recovered.moneyfile").ok,true);
  assert.equal(json("verify").ok,true);
  npm("install","--include=optional",archive);
  assert.equal(json("verify").ok,true);
  assert.equal(json("spending","2026-11","--summary").classified_minor,"24000");

  npm("uninstall",manifest.name);
  assert.ok(!existsSync(join(bin,windows ? "moneyfile.cmd" : "moneyfile")));
  assert.ok(existsSync(join(home,"recovered.moneyfile")));
  console.log(filename+" passed install, welcome screen, CLI, sample, recovery, reinstall and uninstall checks.");
} finally {
  rmSync(home,{recursive:true,force:true});
}
