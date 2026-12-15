// A non-secret pin rejects replacement (including plaintext) without
// querying the credential store on ordinary SQLite opens.
import { createHash } from "node:crypto";
import { readFileSync, unlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { dataDirectory, writeLocal } from "./platform.mjs";
import { credential, credentialStatus, saveSecret, storeHint } from "./credentials.mjs";

const service = "moneyfile.vault";
const account = path => createHash("sha256").update(resolve(path)).digest("hex");
const pin = path => join(dataDirectory(), "remembered", account(path));

function binding(path) {
  try {
    return readFileSync(pin(path), "utf8");
  } catch (error) {
    if (error.code !== "ENOENT") throw new Error("Cannot check local moneyfile enrollment.");
    return null;
  }
}

export function checkBinding(path, identity = null) {
  const saved = binding(path);
  if (saved !== null && saved !== identity)
    throw new Error("The file at this remembered path changed. Check the file before running moneyfile forget.");
  return saved !== null;
}

export function enrollment(path, identity) {
  try {
    const saved = binding(path);
    if (saved === null) return "off";
    if (saved !== identity) return "changed";
    return credentialStatus(service, account(path)) === "saved" ? "on" : "unknown";
  } catch {
    return "unknown";
  }
}

export function localKey(path) {
  const bytes = credential(service, account(path)).getSecret();
  if (bytes?.length !== 32) throw new Error("Saved key unavailable.");
  return Buffer.from(bytes);
}

export function saveKey(path, identity, key) {
  const enrolled = checkBinding(path, identity);
  try {
    const entry = credential(service, account(path));
    // Publish the pin before writing a key, once the store is available.
    if (!enrolled) writeLocal(pin(path), identity, false);
    saveSecret(entry, key);
  } catch {
    throw new Error("Could not confirm the saved key. Retry moneyfile remember or run moneyfile forget. " + storeHint);
  }
}

export function forget(path) {
  try {
    credential(service, account(path)).deleteCredential();
  } catch {
    throw new Error("Could not remove the saved key from the system credential store. Retry moneyfile forget. " + storeHint);
  }
  try {
    unlinkSync(pin(path));
  } catch (error) {
    if (error.code !== "ENOENT") throw new Error("Key removed but local enrollment could not be cleared.");
  }
}
