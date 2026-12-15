import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, lstatSync, readFileSync, readdirSync, rmSync, unlinkSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { dataDirectory, privateDirectory, publishFile, scratchDirectory, userPath, writeLocal } from "./platform.mjs";
import { digest, openLedger, readLedger, revision, writerPath } from "./store.mjs";
import { fileIdentity } from "./bank-access.mjs";
import { recentFiles } from "./selection.mjs";
import { verify } from "./checks.mjs";

export function backupBook(path, to) {
  to = userPath(to);
  if (!lstatSync(path,{throwIfNoEntry:false})?.isFile()) throw new Error("Choose a regular moneyfile to back up.");
  if (occupied(to)) throw new Error("Choose a new backup destination without SQLite side files.");
  privateDirectory(dirname(to));
  const scratch = scratchDirectory(dirname(to), "backup");
  let db, copy;
  try {
    db = new DatabaseSync(path, { readOnly: true });
    const snapshot = join(scratch, "snapshot.moneyfile");
    // VACUUM INTO captures committed WAL contents from one read snapshot.
    db.prepare("VACUUM INTO ?").run(snapshot);
    chmodSync(snapshot, 0o600);
    copy = readLedger(snapshot, path);
    const result = verify(copy);
    if (result.findings.length) throw new Error("Backup failed integrity checks.");
    copy.close();
    copy = null;
    publishFile(snapshot, to);
    return { destination: to, book_revision: result.book_revision, ok: result.ok };
  } finally {
    copy?.close();
    db?.close();
    rmSync(scratch, { recursive: true, force: true });
  }
}

const sidecars = ["-journal","-wal","-shm"];
const occupied = path => ["",...sidecars].some(suffix=>lstatSync(path+suffix,{throwIfNoEntry:false}));

// Preferences and retention receipts are per machine and per actual file.
// A restored or replacement ledger must not inherit a cloud destination.
function context(path) {
  const identity = fileIdentity(path);
  const base = join(dataDirectory(),"backups",digest(resolve(path)));
  return {base,identity,settings:join(base,"settings.json"),local:join(dirname(resolve(path)),"Backups"),prefix:basename(path)+"."};
}

function read(file,fallback) {
  try { return JSON.parse(readFileSync(file,"utf8")); }
  catch (error) {
    if (error.code==="ENOENT") return fallback;
    throw new Error("Cannot read backup settings. Check "+file+".");
  }
}

function policy(path, allowMissing=false) {
  const ctx = context(path);
  if (!ctx.identity && !allowMissing) throw new Error("Moneyfile missing. Check moneyfile location.");
  // A missing file can still be recovered from its last folder. Only the
  // original file may use that folder for future automatic writes.
  const saved = read(ctx.settings,{});
  const {directory=ctx.local,keep=0} = !ctx.identity || saved?.identity===ctx.identity ? saved ?? {} : {};
  if (typeof directory!=="string" || !isAbsolute(directory) || !Number.isInteger(keep) || keep<0 || keep>365)
    throw new Error("Invalid local backup settings. Run moneyfile backups reset.");
  return {...ctx,directory,keep,history:join(ctx.base,digest([ctx.identity,directory])+".json")};
}

function destination(folder,path,kind,now) {
  const stamp = now.toISOString().replaceAll(":","-");
  return join(folder,basename(path)+"."+stamp+"."+kind+"."+randomUUID()+".moneyfile");
}

function prepareFolder({directory,local}) {
  if (directory===local) privateDirectory(directory);
  if (!lstatSync(directory,{throwIfNoEntry:false})?.isDirectory())
    throw new Error("Backup folder unavailable. Reconnect it or run moneyfile backups reset.");
}

export function saveBackup(path,to) {
  if (to!==undefined) return backupBook(path,to);
  const config = policy(path);
  prepareFolder(config);
  return backupBook(path,destination(config.directory,path,"manual",new Date()));
}

const safetyKeep = 5, recoveryDays = 7;
const generated = /^(\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d\.\d{3}Z)\.(daily|manual|before-(?:account-scope|category|rule|import|batch|undo|upgrade))(?:\.[0-9a-f-]{36})?\.moneyfile$/;
function list({directory:folder,local,prefix}) {
  if (!existsSync(folder)) {
    if (folder===local) return [];
    throw new Error("Backup folder unavailable. Check " + folder + ".");
  }
  return readdirSync(folder,{withFileTypes:true}).flatMap(entry=>{
    if (!entry.isFile() || !entry.name.startsWith(prefix)) return [];
    const match = generated.exec(entry.name.slice(prefix.length));
    if (!match) return [];
    const created = match[1].replace(/T(\d\d)-(\d\d)-(\d\d)/,"T$1:$2:$3");
    const path = join(folder,entry.name);
    const stat = lstatSync(path,{throwIfNoEntry:false});
    return stat?.isFile() ? [{path,created,kind:match[2],bytes:stat.size}] : [];
  }).sort((a,b)=>b.created.localeCompare(a.created));
}

export function backups(path,[action="status",...args]=[],flags={}) {
  if (action==="prune" && !args.length && flags.directory===undefined && flags.keep===undefined)
    return pruneBackups(path,Boolean(flags["include-legacy"]));
  if (args.length || flags["include-legacy"] || !["status","list","set","reset"].includes(action) ||
      (action==="set") !== (flags.directory!==undefined || flags.keep!==undefined))
    throw new Error("Use backups status, list, prune [--include-legacy], set --directory PATH and/or --keep COUNT, or reset.");
  if (action==="reset") rmSync(context(path).settings,{force:true});
  const config = policy(path,action!=="set");
  if (action==="set") {
    if (flags.keep!==undefined) {
      if (!/^(0|[1-9]\d{0,2})$/.test(flags.keep) || Number(flags.keep)>365)
        throw new Error("Choose 1 to 365 daily snapshots or 0 to turn them off.");
      config.keep = Number(flags.keep);
    }
    if (flags.directory!==undefined) {
      if (!flags.directory.trim()) throw new Error("Choose a backup directory.");
      config.directory = userPath(flags.directory);
      privateDirectory(config.directory);
      prepareFolder(config);
      // Check that the target can publish a new file without overwriting.
      const probe = scratchDirectory(config.directory,"check");
      try { writeLocal(join(probe,"test"),"",false); }
      finally { rmSync(probe,{recursive:true,force:true}); }
    }
    writeLocal(config.settings,JSON.stringify({identity:config.identity,directory:config.directory,keep:config.keep}));
  }
  const {directory,keep} = config;
  const settings = {directory,keep,daily:keep>0};
  if (action==="set" || action==="reset") return settings;
  const result = {...settings,safety_keep:safetyKeep,recovery_days:keep || recoveryDays};
  let snapshots;
  try { snapshots = list(config); }
  catch (error) {
    if (action==="list") throw error;
    return {...result,snapshot_count:null,total_bytes:null};
  }
  return {...result,snapshot_count:snapshots.length,total_bytes:snapshots.reduce((n,row)=>n+row.bytes,0),
    ...(action==="list" && {snapshots})};
}

function localDay(now) {
  return [now.getFullYear(),now.getMonth()+1,now.getDate()].map(n=>String(n).padStart(2,"0")).join("-");
}

function stamp(path) {
  const stat = lstatSync(path,{bigint:true,throwIfNoEntry:false});
  if (!stat?.isFile() || stat.nlink!==1n) return;
  return digest([stat.dev,stat.ino,stat.birthtimeNs,stat.mtimeNs,stat.ctimeNs,stat.size].map(String));
}

function snapshotKind(config,row) {
  if (typeof row?.name!=="string" || !row.name.startsWith(config.prefix)) return;
  return generated.exec(row.name.slice(config.prefix.length))?.[2];
}

function eligible(config,row,recent) {
  const kind = snapshotKind(config,row);
  if (!kind || kind==="manual" || kind==="before-upgrade" || !row.stamp) return false;
  const path = join(config.directory,row.name);
  return !recent.includes(path) && !sidecars.some(suffix=>existsSync(path+suffix)) && stamp(path)===row.stamp;
}

function retention(config,rows) {
  const first = new Map(), keep = new Set();
  let safety = 0;
  for (const row of rows) {
    const kind = snapshotKind(config,row);
    if (kind==="daily" && !config.keep) {
      keep.add(row);
      continue;
    }
    if (kind!=="daily" && safety<safetyKeep) {
      keep.add(row);
      safety++;
    }
    first.set(row.day,row);
  }
  for (const row of [...first.values()].slice(0,config.keep || recoveryDays)) keep.add(row);
  return {keep:rows.filter(row=>keep.has(row)),remove:rows.filter(row=>!keep.has(row))};
}

function rotate(config,{keep,remove}) {
  writeLocal(config.history,JSON.stringify(keep));
  const removed = [];
  for (const row of remove) {
    try {
      if (!eligible(config,row,recentFiles())) continue;
      unlinkSync(join(config.directory,row.name));
      removed.push(row);
    } catch { continue; }
  }
  return removed;
}

function legacyReceipts(db,path,config,snapshots,tracked,recent) {
  const source = db.prepare("SELECT book_id FROM book").get().book_id;
  const changes = db.prepare(`SELECT id,operation,recorded_at,json_extract(receipt,'$.backup') AS backup
    FROM changes WHERE json_extract(receipt,'$.backup') IS NOT NULL
      AND json_extract(receipt,'$.schema_upgrade') IS NULL`).all();
  const receipts = new Map(changes.map(change=>[change.backup,change]));
  const rows = [];
  for (const copy of snapshots) {
    const name = basename(copy.path);
    const change = receipts.get(copy.path);
    if (!change || tracked.has(name)) continue;
    const operation = change.operation==="categorize" ? "rule" : change.operation;
    if (copy.kind!=="before-"+operation) continue;
    const row = {name,day:localDay(new Date(copy.created)),stamp:stamp(copy.path)};
    if (!eligible(config,row,recent)) continue;
    const stat = lstatSync(copy.path);
    const recorded = Date.parse(change.recorded_at);
    if (!Number.isFinite(recorded) || Date.parse(copy.created)>recorded ||
        Math.floor(Math.max(stat.birthtimeMs,stat.ctimeMs,stat.mtimeMs))>recorded) continue;
    let backup;
    try {
      backup = readLedger(copy.path,path);
      if (backup.prepare("SELECT book_id FROM book").get().book_id===source && revision(backup)===change.id-1 &&
          stamp(copy.path)===row.stamp) rows.push(row);
    } catch { continue; }
    finally { backup?.close(); }
  }
  return rows;
}

export function pruneBackups(path,legacy,token) {
  const db = token ? openLedger(path) : readLedger(path);
  try {
    db.exec(token ? "BEGIN IMMEDIATE" : "BEGIN");
    const config = policy(path);
    const snapshots = list(config);
    const recent = recentFiles();
    const history = read(config.history,[]);
    const tracked = new Map(history.map(row=>[row.name,row]));
    const older = legacy ? legacyReceipts(db,path,config,snapshots,tracked,recent) : [];
    for (const row of older) tracked.set(row.name,row);
    const rows = snapshots.map(copy=>tracked.get(basename(copy.path))).filter(row=>eligible(config,row,recent));
    const plan = retention(config,rows);
    const sizes = new Map(snapshots.map(copy=>[basename(copy.path),copy.bytes]));
    const bytes = group=>group.reduce((total,row)=>total+sizes.get(row.name),0);
    const key = "backup-prune-" + (legacy ? "legacy-" : "") + digest([
      resolve(path),config.identity,config.directory,config.keep,revision(db),snapshots,history,plan,
    ]);
    if (!token) return {
      status:"preview",command:"backups prune",directory:config.directory,base_revision:revision(db),
      snapshot_count:snapshots.length,remove_count:plan.remove.length,remove_bytes:bytes(plan.remove),
      keep_count:snapshots.length-plan.remove.length,legacy_count:older.length,
      remove:plan.remove.map(row=>row.name),adopt:older.filter(row=>plan.keep.includes(row)).map(row=>row.name),token:key,
    };
    if (token!==key) throw new Error("stale_preview: backup inventory changed. Preview cleanup again.");
    const removed = plan.remove.length || older.length ? rotate(config,plan) : [];
    return {status:"applied",command:"backups prune",removed_count:removed.length,removed_bytes:bytes(removed),
      skipped_count:plan.remove.length-removed.length,keep_count:snapshots.length-removed.length};
  } finally {
    if (db.isTransaction) db.exec("ROLLBACK");
    db.close();
  }
}

function todayCovered(config,rows,now) {
  const latest = rows[0];
  return snapshotKind(config,latest) && latest.day===localDay(now) && latest.stamp && latest.stamp===stamp(join(config.directory,latest.name));
}

export function backupDue(path,now=new Date()) {
  const config = policy(path);
  return config.keep>0 && !todayCovered(config,read(config.history,[]),now);
}

// The caller holds the writer reservation. A separate SQLite reader sees
// only the preceding committed state, including an encrypted outer vault.
export function beforeChange(db,operation,now=new Date()) {
  const path = writerPath(db);
  if (!path) {
    if (operation) throw new Error("A backup requires a writable moneyfile.");
    return;
  }
  try { return takeSnapshot(policy(path),path,operation,now); }
  catch (error) {
    error.syncAction = "backup";
    throw error;
  }
}

function takeSnapshot(config,path,operation,now) {
  if (!config.keep && !operation) return;
  const rows = read(config.history,[]);
  const daily = config.keep>0 && !todayCovered(config,rows,now);
  if (!operation && !daily) return;
  prepareFolder(config);
  const to = destination(config.directory,path,operation ? "before-"+operation : "daily",now);
  backupBook(path,to);
  try {
    const receipt = {name:basename(to),day:localDay(now),stamp:stamp(to)};
    if (!receipt.stamp) return to;
    const recent = recentFiles();
    const previous = rows.filter(row=>eligible(config,row,recent));
    const plan = retention(config,operation==="upgrade" ? previous : [receipt,...previous]);
    if (operation==="upgrade") plan.keep.unshift(receipt);
    rotate(config,plan);
  } catch (error) {
    if (config.keep) throw error;
  }
  return to;
}
