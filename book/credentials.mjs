// Load the native binding only when a credential is actually needed.
// Offline work and passphrase unlock must survive a missing native store.
import { spawnSync } from "node:child_process";
import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync, unlinkSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { dataDirectory, writeLocal } from "./platform.mjs";

const require = createRequire(import.meta.url);
export const storeHint = process.platform === "linux"
  ? "Check that Secret Service is unlocked on this user's D-Bus session."
  : "Check access to the system credential store.";

// Credential Manager has a small blob limit and may roam. Keep only a
// random wrapping key there. The corresponding ciphertext and random item
// identifier live in LocalAppData. Refresh replaces just the ciphertext.
function windowsRecord(file, address, entry) {
  const aad = Buffer.from("moneyfile-local-v1/" + address);
  function read() {
    try {
      const bytes = readFileSync(file);
      if (bytes.length < 44) throw new Error("Damaged local credential.");
      return bytes;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  const item = bytes => entry(bytes.subarray(0, 16).toString("hex"));
  return {
    getSecret() {
      const bytes = read();
      if (!bytes) return null;
      const key = item(bytes).getSecret();
      if (!key) return null;
      const cipher = createDecipheriv("aes-256-gcm", Buffer.from(key), bytes.subarray(16, 28));
      cipher.setAAD(aad);
      cipher.setAuthTag(bytes.subarray(28, 44));
      return Buffer.concat([cipher.update(bytes.subarray(44)), cipher.final()]);
    },
    setSecret(secret) {
      const prior = read();
      const id = prior?.subarray(0, 16) ?? randomBytes(16);
      const native = item(id);
      const saved = prior && native.getSecret();
      const key = saved ? Buffer.from(saved) : randomBytes(32);
      const nonce = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", key, nonce);
      cipher.setAAD(aad);
      const encrypted = Buffer.concat([cipher.update(secret), cipher.final()]);
      // Publish the locator first, so deletion remains possible after interruption.
      writeLocal(file, Buffer.concat([id, nonce, cipher.getAuthTag(), encrypted]), Boolean(prior));
      if (!saved) native.setSecret(key);
    },
    deleteCredential() {
      const bytes = read();
      if (!bytes) return;
      item(bytes).deleteCredential();
      unlinkSync(file);
    },
  };
}

export function credential(service, account, platform = process.platform) {
  const { Entry } = require("@napi-rs/keyring");
  if (platform === "win32") {
    const address = createHash("sha256").update(JSON.stringify([service, account])).digest("hex");
    return windowsRecord(join(dataDirectory(), "credentials", address), address,
      id => new Entry(service, account + "." + id));
  }
  if (platform === "darwin") return new Entry(service, account);
  if (platform !== "linux") throw new Error("Unsupported system credential store.");
  // Never accept the library's automatic fallback to a volatile kernel keyring.
  const native = new Entry(service, account, { linux: { store: "secret-service" } });
  // Some Secret Service providers only preserve UTF-8 strings.
  return {
    setSecret: bytes => native.setSecret(Buffer.from(Buffer.from(bytes).toString("base64"))),
    getSecret() {
      const bytes = native.getSecret();
      if (bytes == null) return null;
      const text = Buffer.from(bytes).toString();
      const decoded = Buffer.from(text, "base64");
      if (decoded.toString("base64") !== text) throw new Error("Damaged local credential.");
      return decoded;
    },
    deleteCredential: () => native.deleteCredential(),
  };
}

export function saveSecret(entry, bytes) {
  entry.setSecret(bytes);
  if (!timingSafeEqual(bytes, Buffer.from(entry.getSecret() ?? []))) throw new Error("Credential verification failed.");
}

export function credentialStatus(service, account) {
  try {
    if (process.platform === "darwin") {
      // Keep the existing metadata-only probe to avoid Keychain prompts.
      const { status } = spawnSync("/usr/bin/security", [
        "find-generic-password", "-s", service, "-a", account,
      ], { stdio: "ignore", timeout: 5000 });
      return status === 0 ? "saved" : status === 44 ? "missing" : "unknown";
    }
    return credential(service, account).getSecret() == null ? "missing" : "saved";
  } catch { return "unknown"; }
}
