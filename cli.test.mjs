import test from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {existsSync,mkdtempSync,realpathSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";

const cli = fileURLToPath(new URL("./bin/moneyfile.mjs",import.meta.url));

test("standalone import previews and applies changes to the default moneyfile",t => {
  const dir = mkdtempSync(join(tmpdir(),"moneyfile-cli-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const ledger = join(dir,"Moneyfile","my.moneyfile");
  writeFileSync(join(dir,"test card.csv"),"Date,Description,Amount\r\n2026-11-02,Example Store,4.20\r\n");
  const call = args => spawnSync(process.execPath,[cli,...args,"--json"],{
    cwd:dir,encoding:"utf8",env:{SystemRoot:process.env.SystemRoot,HOME:dir,USERPROFILE:dir,LOCALAPPDATA:dir,XDG_DATA_HOME:dir,PATH:dir}
  });
  const run = args => {
    const result = call(args);
    assert.equal(result.status,0,result.stderr);
    return JSON.parse(result.stdout);
  };
  assert.equal(run(["location"]).path,ledger);
  assert.deepEqual(run(["status"]), {path:ledger,protection:"missing",remembered:"off"});
  assert.deepEqual(run(["quotes","setup"]), {
    alphaVantage:"moneyfile quotes setup alphavantage", coinGecko:"moneyfile quotes setup coingecko",
  });
  assert.match(call(["quotes","setup","alphavantage"]).stderr,/interactive terminal/);
  assert.match(call(["accounts","--tui"]).stderr,/interactive terminal/);
  const commands = run(["describe"]).commands;
  for (const command of ["init", "protect", "status", "remember", "forget", "rekey", "recover"])
    assert.ok(commands.includes(command));
  assert.ok(!commands.includes("grant") && !commands.includes("revoke"));
  assert.equal(run(["accounts"]).transactions,null);
  const base = ["import","test card.csv","--account","Test Card","--kind","credit_card"];
  assert.equal(call(base).status,1);
  const args = [...base,"--spending-sign","positive"];
  assert.equal(run(args).status,"preview");
  assert.equal(existsSync(ledger),false);
  assert.match(call([...args,"--apply"]).stderr,/missing_ledger/);
  assert.equal(existsSync(ledger),false);
  assert.equal(run(["init","--plain"]).protection,"plain");
  assert.equal(run(["backups","status"]).daily,false);
  const directory = join(dir,"Saved snapshots");
  assert.deepEqual(run(["backups","set","--directory",directory,"--keep","7"]),{directory,keep:7,daily:true});
  assert.equal(run(args).backup_on_apply,true);
  assert.deepEqual(run(["backups","list"]).snapshots,[]);
  const imported = run([...args,"--apply"]);
  assert.equal(imported.added,1);
  assert.equal(run(["backups","list"]).snapshots[0].path,imported.backup);
  assert.equal(run(["backup"]).ok,true);
  const copies = run(["backups","list"]).snapshots;
  assert.equal(copies.length,2);
  assert.equal(run(["backups","status"]).total_bytes,copies[0].bytes+copies[1].bytes);
  const cleanup = run(["backups","prune","--include-legacy"]);
  assert.equal(cleanup.remove_count,0);
  assert.equal(run(["apply",cleanup.token]).keep_count,2);
  assert.equal(run(["backups","reset"]).daily,false);
  assert.equal(call(["init","--plain"]).status,1);
  assert.deepEqual(run(["status"]), {path:ledger,protection:"plain",remembered:"off"});
  assert.equal(run(["accounts"]).ledgerPath,ledger);
  assert.equal(run([...args,"--apply"]).alreadyImported,1);
  assert.equal(run(["accounts"]).transactions.accounts[0].count,1);
  assert.equal(run(["spending","2026-11"]).totalsCents.household,420);
  const bad = call([...args,"--preview","--apply"]);
  assert.equal(bad.status,1);
  // Node 22 can also write its node:sqlite experimental warning to stderr.
  const errorLine = bad.stderr.split("\n").find(line => line.startsWith("{"));
  assert.match(JSON.parse(errorLine).error,/preview or --apply/);
});

test("file selection persists across invocations and restore preserves both originals",t=>{
  const dir = realpathSync(mkdtempSync(join(tmpdir(),"moneyfile-selection-")));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const env={SystemRoot:process.env.SystemRoot,HOME:dir,USERPROFILE:dir,LOCALAPPDATA:dir,XDG_DATA_HOME:dir,PATH:dir};
  function call(args,ok=true,override) {
    const result=spawnSync(process.execPath,[cli,...args,"--json"],{cwd:dir,encoding:"utf8",
      env:{...env,MONEYFILE_LEDGER_PATH:override}});
    assert.equal(result.status,ok?0:1,result.stderr+result.stdout);
    return JSON.parse(ok ? result.stdout : result.stderr);
  }
  const a=join(dir,"Family book.moneyfile"), b=join(dir,"Studio.moneyfile");
  const archive=join(dir,"Archive.moneyfile"), restored=join(dir,"Restored.moneyfile");
  assert.deepEqual(call(["recent"]).paths,[]);
  assert.equal(call(["init","Family book.moneyfile","--plain"]).path,a);
  assert.equal(call(["location"]).path,a);
  call(["backup",archive]);
  call(["init",b,"--plain"]);
  assert.deepEqual(call(["recent"]).paths,[b,a]);
  assert.equal(call(["open",a]).path,a);
  assert.equal(call(["location"],true,b).path,b);
  assert.match(call(["open",b],false,b).error,/pins/);
  assert.deepEqual(call(["recent"]).paths,[a,b]);
  writeFileSync(join(dir,"bad"),"not sqlite");
  call(["open","bad"],false);
  call(["open","missing"],false);
  call(["restore",archive,a],false);
  assert.equal(call(["location"]).path,a);
  assert.equal(call(["restore",archive,restored]).path,restored);
  assert.deepEqual(call(["recent"]).paths,[restored,a,b]);
  for (const path of [archive,a,b,restored]) assert.ok(call(["verify"],true,path).ok);
  assert.match(call(["move","dest"],false).error,/interactive terminal/);
  rmSync(restored);
  assert.equal(call(["location"]).path,restored);
  assert.equal(call(["status"]).protection,"missing");
  assert.equal(call(["open",b]).path,b);
  assert.equal(call(["location"]).path,b);
});

test("direct document opens require a terminal and leave the selection alone",t=>{
  const dir=mkdtempSync(join(tmpdir(),"moneyfile-document-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const env={SystemRoot:process.env.SystemRoot,HOME:dir,USERPROFILE:dir,LOCALAPPDATA:dir,XDG_DATA_HOME:dir};
  const call=(...args)=>spawnSync(process.execPath,[cli,...args],{cwd:dir,env,encoding:"utf8"});
  assert.equal(call("init","first.moneyfile","--plain").status,0);
  const selected=call("location","--json").stdout;
  assert.equal(call("backup","Second book.moneyfile").status,0);
  assert.match(call("--","Second book.moneyfile").stderr,/interactive terminal/);
  assert.equal(call("location","--json").stdout,selected);
  assert.match(call("describe","install-finder","--json").stdout,/macOS/);
  assert.equal(call("install-finder","unexpected").status,1);
  if (process.platform!=="darwin") assert.match(call("install-finder").stderr,/requires macOS/);
});

test("Finder passes a literal path to the CLI in a fresh session",{skip:process.platform!=="darwin"},async t=>{
  const {finderScript}=await import("./book/finder.mjs");
  const dir=realpathSync(mkdtempSync(join(tmpdir(),"moneyfile-launcher-")));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const document=join(dir,"Sam's $(echo example) & $HOME.moneyfile");
  const probe=join(dir,'test "CLI".mjs');
  writeFileSync(document,"");
  writeFileSync(probe,"console.log(JSON.stringify([process.env.MONEYFILE_LEDGER_PATH,...process.argv.slice(2)]))");
  // Exercise the actual AppleScript and generated command without starting
  // Terminal, registering a file type or changing the user's Applications.
  const script=finderScript(process.execPath,probe)
    .replace('launchMoneyfile("")','return launchMoneyfile('+JSON.stringify(document)+')')
    .replace('do shell script "umask','return do shell script "umask')
    .replace("/usr/bin/open -b com.apple.Terminal","/bin/sh");
  const result=spawnSync("/usr/bin/osascript",["-e",script],{
    encoding:"utf8",env:{...process.env,MONEYFILE_LEDGER_PATH:"pinned.moneyfile"},
  });
  assert.equal(result.status,0,result.stderr);
  assert.deepEqual(JSON.parse(result.stdout),[null,"--",document]);
});

test("the CLI reports its package version without opening a ledger or running another command",async t=>{
  const {default:manifest} = await import("./package.json",{with:{type:"json"}});
  const home = mkdtempSync(join(tmpdir(),"moneyfile-version-"));
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  const path = join(home,"absent.moneyfile");
  const call = (...args)=>spawnSync(process.execPath,[cli,...args],{encoding:"utf8",cwd:home,
    env:{HOME:home,USERPROFILE:home,LOCALAPPDATA:home,XDG_DATA_HOME:home,SystemRoot:process.env.SystemRoot,MONEYFILE_LEDGER_PATH:path}});
  assert.equal(call("--version").stdout.trim(),manifest.version);
  assert.deepEqual(JSON.parse(call("-v","--json").stdout),{version:manifest.version});
  assert.equal(call("init","--plain","--version").status,1);
  assert.equal(existsSync(path),false);
});
