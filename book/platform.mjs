import { DatabaseSync } from "node:sqlite";
import { spawnSync } from "node:child_process";
import { closeSync, fsyncSync, linkSync, mkdirSync, mkdtempSync, openSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, posix, resolve, win32 } from "node:path";

export function dataDirectory(platform = process.platform, env = process.env, home = homedir()) {
  if (platform === "darwin") return posix.join(home, "Library", "Application Support", "moneyfile");
  if (platform === "win32") {
    const base = env.LOCALAPPDATA;
    return win32.join(base && win32.isAbsolute(base) ? base : win32.join(home, "AppData", "Local"), "moneyfile");
  }
  const base = env.XDG_DATA_HOME;
  return posix.join(base && posix.isAbsolute(base) ? base : posix.join(home, ".local", "share"), "moneyfile");
}

export function userPath(path, cwd = process.cwd()) {
  if (path.startsWith("~/") || (process.platform === "win32" && path.startsWith("~\\")))
    return join(homedir(), path.slice(2));
  return resolve(cwd, path);
}

export function windowsTool(...parts) {
  const root = process.env.SystemRoot;
  if (!root || !win32.isAbsolute(root)) throw new Error("Cannot locate Windows system tools.");
  return win32.join(root, "System32", ...parts);
}

// Node's mode bits don't control Windows ACLs. Restrict newly created
// directories before putting any records there. Never change a user's folder.
let sid;
function restrictDirectory(dir) {
  if (process.platform !== "win32") return;
  if (!sid) {
    const user = spawnSync(windowsTool("whoami.exe"), ["/user", "/fo", "csv", "/nh"], { encoding: "utf8" });
    if (user.status === 0) sid = /"(S-1-[\d-]+)"\s*$/.exec(user.stdout)?.[1];
  }
  if (!sid || spawnSync(windowsTool("icacls.exe"),
    [dir, "/inheritance:r", "/grant:r", "*" + sid + ":(OI)(CI)F"], { stdio: "ignore" }).status !== 0)
    throw new Error("Cannot restrict access to the new directory. Use a private NTFS folder.");
}

export function privateDirectory(dir) {
  if (mkdirSync(dir, { recursive: true, mode: 0o700 })) restrictDirectory(dir);
}

export function scratchDirectory(parent, purpose) {
  const dir = mkdtempSync(join(parent, ".moneyfile-" + purpose + "-"));
  try {
    restrictDirectory(dir);
    return dir;
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
}

// Keep staging on the destination volume. A hard link publishes a complete
// file only if the name is still free, even with concurrent creators.
export function publishFile(source, destination, replace = false) {
  // In particular, do not rely on VACUUM INTO to flush an entire backup.
  const file = openSync(source, "r+");
  try { fsyncSync(file); } finally { closeSync(file); }
  if (replace) renameSync(source, destination);
  else linkSync(source, destination);
  // Windows doesn't support POSIX directory fsync via Node.
  if (process.platform === "win32") return;
  const fd = openSync(dirname(destination), "r");
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

export function writeLocal(file, bytes, replace = true) {
  const parent = dirname(file);
  privateDirectory(parent);
  const dir = scratchDirectory(parent, "save");
  try {
    const temp = join(dir, "record");
    writeFileSync(temp, bytes, { flag: "wx", mode: 0o600 });
    publishFile(temp, file, replace);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

// Windows SQLite handles prevent replacement while open. Serialize just
// writer opens and the close/rename handoff, never a prompt or network call.
// Existing handles still block the rename. SQLite releases the gate on exit.
export function duringFileHandoff(action) {
  if (process.platform !== "win32") return action();
  const dir = dataDirectory();
  privateDirectory(dir);
  const gate = new DatabaseSync(join(dir, "publication.sqlite"));
  try {
    gate.exec("PRAGMA busy_timeout=5000; BEGIN IMMEDIATE");
    return action();
  } finally { gate.close(); }
}
