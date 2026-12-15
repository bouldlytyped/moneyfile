import {lstatSync, unlinkSync} from "node:fs";
import {DatabaseSync} from "node:sqlite";
import {backupBook} from "./backup.mjs";
import {bankNames, openBankBook, withGrantLock} from "./bank-access.mjs";
import {checkBinding, forget} from "./local-access.mjs";
import {duringFileHandoff, userPath} from "./platform.mjs";
import {authenticate, followSnapshot, protectionStatus} from "./protection.mjs";
import {requireUnpinned, selectFile} from "./selection.mjs";
import {configureSchedule,readJob,scheduleId} from "./schedule.mjs";
import {readLedger} from "./store.mjs";

export function openFile(file) {
  requireUnpinned();
  const path = userPath(file);
  readLedger(path).close();
  return selectFile(path);
}

function freshDestination(file) {
  const path = userPath(file);
  checkBinding(path);
  for (const suffix of ["","-wal","-shm","-journal"]) {
    if (lstatSync(path+suffix,{throwIfNoEntry:false}))
      throw new Error("Choose a new filename without an existing moneyfile or SQLite side files.");
  }
  return path;
}

export function restoreFile(backup, file) {
  requireUnpinned();
  const source = userPath(backup);
  const path = freshDestination(file);
  readLedger(source).close();
  const {book_revision,ok} = backupBook(source,path);
  selectFile(path);
  followSnapshot(source,path);
  return {path,book_revision,ok};
}

function regular(path) {
  const stat = lstatSync(path,{bigint:true});
  if (!stat.isFile() || stat.nlink !== 1n) throw new Error("Choose a regular moneyfile with no hard links.");
  return stat;
}

// A move is an owner action. Reserve the source while taking a verified
// snapshot, retiring its local registrations and selecting the new path.
// Never remove the original if copying or saving the selection failed.
export function moveFile(source, file, prompt) {
  requireUnpinned();
  const path = freshDestination(file);
  const original = regular(source);
  authenticate(source,prompt);
  return withGrantLock(() => {
    const {db,registrations} = openBankBook(source);
    let stores;
    try { stores = bankNames.flatMap(registrations); }
    finally { db.close(); }
    const lock = duringFileHandoff(() => new DatabaseSync(source));
    try {
      lock.exec("BEGIN IMMEDIATE");
      if (lock.prepare("PRAGMA journal_mode").get().journal_mode !== "delete")
        throw new Error("Use moneyfile backup and open for a database with a custom journal mode.");
      const {book_revision,ok} = backupBook(source,path);
      const copy = regular(path);
      const check = () => {
        for (const [name,before] of [[source,original],[path,copy]]) {
          const now = regular(name);
          if (now.dev !== before.dev || now.ino !== before.ino || now.mtimeNs !== before.mtimeNs)
            throw new Error("A file changed during the move. Both paths need review.");
        }
      };
      check();
      if (readJob(scheduleId(source))) configureSchedule(source,"off");
      for (const store of stores) store.disconnect();
      if (protectionStatus(source).remembered !== "off") forget(source);
      selectFile(path,source);
      duringFileHandoff(() => {
        if (process.platform === "win32") lock.close();
        check();
        unlinkSync(source);
      });
      followSnapshot(source,path);
      return {path,book_revision,ok};
    } finally { if (lock.isOpen) lock.close(); }
  });
}
