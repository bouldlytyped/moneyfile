import { namedAccounts } from "./nicknames.mjs";
import { randomUUID } from "node:crypto";
import { lstatSync, readdirSync, readFileSync, unlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { credential, credentialStatus, saveSecret, storeHint } from "./credentials.mjs";
import { dataDirectory, privateDirectory, writeLocal } from "./platform.mjs";
import { digest, ledgerFile, openLedger, readLedger } from "./store.mjs";

const service = "moneyfile.bank";
// Offline descriptions of the connector policy, independent of credential status.
const providerAccess = {
  robinhood: "may_allow_agentic_trading",
  mercury: "read_only",
  simplefin: "read_only",
};
export const bankNames = Object.keys(providerAccess);
export const providerNames = {robinhood:"Robinhood", mercury:"Mercury", simplefin:"SimpleFIN"};

// The caller decides how to offer the corresponding action in its interface.
function accessError(message, name, action) {
  return Object.assign(new Error(message), {provider:name, bankAction:action});
}

export function loginNeeded(name) {
  if (name === "simplefin") return accessError("Reconnect SimpleFIN with a new setup token.",name,"connect");
  return accessError("Sign in to " + providerNames[name] + " to refresh this file.", name, "login");
}

// A rotating refresh token must only be exchanged by one process at a time.
// SQLite releases this local lock even if the process exits during a sync.
export async function withGrantLock(operation) {
  const dir = dataDirectory();
  privateDirectory(dir);
  const lock = new DatabaseSync(join(dir,"bank-sync-lock.sqlite"));
  try {
    try { lock.exec("BEGIN IMMEDIATE"); }
    catch (error) {
      if (error.errcode === 5) throw new Error("Another bank operation is running. Retry when it finishes.");
      throw error;
    }
    return await operation();
  } finally { lock.close(); }
}

// Copies retain book_id. Bind to the actual file as well as its configured path.
// A replacement (including key rotation) requires explicit reconnection.
export function fileIdentity(path) {
  const stat = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  return stat && digest([String(stat.ino), String(stat.birthtimeNs)]);
}

export function openBankBook(path = ledgerFile, writable = false) {
  path = resolve(path);
  const identity = fileIdentity(path);
  const db = writable ? openLedger(path) : readLedger(path);
  try {
    const { book_id } = db.prepare("SELECT book_id FROM book").get();
    const checkFile = () => {
      if (!identity || fileIdentity(path) !== identity)
        throw new Error("Moneyfile changed during bank access. Check the file and retry.");
    };
    checkFile();
    const dir = join(dataDirectory(), "banks");
    function credentials(name) {
      if (name !== "robinhood" && name !== "simplefin") throw new Error("Expected a single-login provider.");
      const binding = digest([path, book_id, name]);
      return localStore(name, join(dir, binding), binding, identity, checkFile);
    }
    const mercuryDir = join(dir, digest([path, book_id, "mercury logins"]));
    function mercuryStore(id = randomUUID()) {
      return localStore("mercury", join(mercuryDir, id), digest([path, book_id, "mercury", id]), identity, checkFile);
    }
    function registrations(name) {
      if (name !== "mercury") return [credentials(name)].filter(store => store.registered);
      let ids;
      try { ids = readdirSync(mercuryDir); }
      catch (error) { if (error.code === "ENOENT") return []; throw error; }
      return ids.filter(id => /^[0-9a-f-]{36}$/.test(id)).sort().map(mercuryStore).filter(store => store.registered);
    }
    return { db, credentials, registrations, mercuryStore };
  } catch (error) {
    db.close();
    throw error;
  }
}

// This non-secret registration lives outside the portable file. Without it we
// don't even query the credential store. Never fall back to the old machine-wide logins.
function localStore(name, file, binding, identity, checkFile) {
  let pin;
  try {
    pin = JSON.parse(readFileSync(file, "utf8"));
    if (!pin?.id || typeof pin.id !== "string" || typeof pin.identity !== "string") throw new Error();
  } catch (error) {
    if (error.code !== "ENOENT") throw new Error("Cannot read local bank registration for " + name + ".");
  }
  const account = () => name + "." + digest([binding, pin.id]);
  function check() {
    checkFile();
    if (pin && pin.identity !== identity)
      throw accessError("File replaced. Check the file, then disconnect the old login and reconnect.", name, "disconnect");
  }
  // Keep company names and account numbers out of the local registration.
  const fingerprint = key => digest([pin.id, key]);
  return {
    checkSetup() {
      check();
      // Reject a missing backend before consuming a one-time setup token.
      if (process.platform === "linux") {
        try { credential(service, pin ? account() : name + ".setup"); }
        catch { throw new Error("Cannot open the credential store. " + storeHint); }
      }
    },
    get registered() { return Boolean(pin); },
    get accountCount() { return pin?.identity === identity ? pin.accounts?.length ?? null : null; },
    matches(key) { return pin?.identity === identity && pin.accounts?.includes(fingerprint(key)); },
    recordAccounts(keys) {
      check();
      const accounts = [...new Set(keys.map(fingerprint))].sort();
      if (JSON.stringify(pin.accounts) === JSON.stringify(accounts)) return;
      const next = { ...pin, accounts };
      writeLocal(file, JSON.stringify(next));
      pin = next;
    },
    status() {
      if (!pin) return;
      if (pin.identity !== identity) return "changed";
      return credentialStatus(service, account());
    },
    load({ allowMissing = false } = {}) {
      check();
      if (!pin) return;
      try {
        const secret = credential(service, account()).getSecret();
        if (secret) return JSON.parse(Buffer.from(secret).toString("utf8"));
      } catch {
        throw Object.assign(new Error("Cannot read the " + name + " credential. " + storeHint),{syncAction:"credentials"});
      }
      if (!allowMissing) throw Object.assign(new Error("Missing credential for " + name + ". Reconnect this bank."),{syncAction:name==="simplefin" ? "connect" : "login"});
    },
    save(record) {
      check();
      if (!pin) {
        // Publish the locator first so even an interrupted save can be disconnected.
        pin = { id: randomUUID(), identity };
        writeLocal(file, JSON.stringify(pin), false);
      }
      try {
        saveSecret(credential(service, account()), Buffer.from(JSON.stringify(record)));
      } catch {
        throw new Error("Cannot save the " + name + " credential. " + storeHint + " Reconnect to retry.");
      }
    },
    disconnect() {
      checkFile();
      if (!pin) return false;
      try {
        credential(service, account()).deleteCredential();
        unlinkSync(file);
        pin = undefined;
        return true;
      } catch {
        throw accessError("Could not finish disconnecting " + providerNames[name] + ". Try again.", name, "disconnect");
      }
    },
  };
}

// Resolve display names from the unlocked ledger. Listing logins never contacts the bank.
export function loginDetails(db, name, stores) {
  const rows = db.prepare(`SELECT s.external_key, a.name, a.owner_label FROM sources s
    JOIN ${namedAccounts} a ON a.id=s.account_id WHERE s.connection_id=? ORDER BY a.name`).all(name);
  return stores.map(store => {
    const accounts = rows.filter(row => store.matches(row.external_key));
    const businesses = name === "mercury" ? [...new Set(accounts.map(row => row.owner_label))] : [];
    return {
      status: store.status(), account_count: store.accountCount,
      ...(name === "mercury" ? {business: businesses.join(", ") || null} : {}),
      accounts: accounts.map(row => row.name),
    };
  });
}

export function listConnections(path, provider, {details = Boolean(provider)} = {}) {
  if (provider && !bankNames.includes(provider)) throw new Error("Choose " + bankNames.join(", ") + ".");
  const {db, registrations} = openBankBook(path);
  try {
    const connections = [];
    for (const name of provider ? [provider] : bankNames) {
      const stores = registrations(name);
      if (!stores.length) continue;
      const logins = loginDetails(db, name, stores);
      const statuses = new Set(logins.map(l => l.status));
      const status = statuses.size === 1 ? logins[0].status : "mixed";
      const count = logins.every(l => l.status === "saved" && l.account_count !== null)
        ? logins.reduce((sum, l) => sum + l.account_count, 0) : null;
      connections.push({name, status, login_count: logins.length, account_count: count,
        moneyfile_access: "read_only", provider_access: providerAccess[name],
        ...(details ? {logins} : {})});
    }
    return {connections};
  } finally { db.close(); }
}
