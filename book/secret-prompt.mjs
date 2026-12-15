// Only the answer goes to stdout, a private pipe back to the parent.
// Use the native console on fd 0. Windows need not support a TTY on fd 3.
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";

const input = process.stdin;
if (!input.isTTY || process.stdout.isTTY) throw new Error("Expected a terminal and a private output pipe.");
const silent = new Writable({ write(_chunk, _encoding, done) { done(); } });
const reader = createInterface({ input, output: silent, terminal: true, historySize: 0 });
const cancel = new AbortController();
reader.once("SIGINT", () => cancel.abort());
reader.once("close", () => cancel.abort());
try {
  if (!input.isRaw) throw new Error();
  process.stdout.write(await reader.question("", { signal: cancel.signal }));
} catch {
  process.exitCode = 1;
} finally {
  reader.close();
}
