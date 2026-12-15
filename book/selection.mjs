import {existsSync, readFileSync} from "node:fs";
import {homedir} from "node:os";
import {isAbsolute, join} from "node:path";
import {dataDirectory, userPath, writeLocal} from "./platform.mjs";

const defaultFile = () => join(homedir(), "Moneyfile", "my.moneyfile");
export const pinned = Boolean(process.env.MONEYFILE_LEDGER_PATH);
const settingsFile = () => join(dataDirectory(), "recent.json");

// The first entry is the selection, even when a volume is offline. Never
// silently redirect a write to another ledger if the selected one disappears.
export function recentFiles() {
  const settings = settingsFile();
  try {
    const paths = JSON.parse(readFileSync(settings,"utf8"));
    if (!Array.isArray(paths) || !paths.length ||
        !paths.every(path => typeof path === "string" && isAbsolute(path) && !path.includes("\0")))
      throw new Error();
    return paths;
  } catch (error) {
    if (error.code === "ENOENT") return existsSync(defaultFile()) ? [defaultFile()] : [];
    throw new Error("Cannot read " + settings + ". Check this file or set MONEYFILE_LEDGER_PATH explicitly.");
  }
}

// Resolve once per CLI invocation, inside the CLI's JSON error boundary.
// Modules with explicit paths (including fixture builders) need no preferences.
export let ledgerFile = pinned ? userPath(process.env.MONEYFILE_LEDGER_PATH) : defaultFile();
export function loadSelection() {
  if (!pinned) ledgerFile = recentFiles()[0] ?? defaultFile();
}

export function requireUnpinned() {
  if (pinned) throw new Error("MONEYFILE_LEDGER_PATH pins this session. Unset it before switching files.");
}

export function selectFile(path, previous) {
  requireUnpinned();
  const paths = recentFiles().filter(item => item !== path && item !== previous);
  writeLocal(settingsFile(), JSON.stringify([path,...paths.slice(0,9)]) + "\n");
  return {path};
}
