import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import crypto from "node:crypto";
import { createWorker } from "../extension/cloakroom-windows-bridge/backend/worker.mjs";

process.env.CLOAKROOM_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "cloakroom-auto-"));
process.env.CLOAKROOM_PYTHON ||= path.resolve(".venv/Scripts/python.exe");
process.env.CLOAKROOM_MODE = "rules";
process.env.CLOAKROOM_VAULT_KEY = crypto.randomBytes(32).toString("base64");
const worker = createWorker();
const listeners = new Map();
const interceptors = new Map();
let fail = false;
const notifications = [];
const ctx = {
  backend: { call: (method, params) => fail ? Promise.reject(new Error("private internal error"))
    : worker.request(method === "health" ? "status" : method, params) },
  on: (name, handler) => listeners.set(name, handler),
  intercept: (name, handler) => interceptors.set(name, handler),
  toast: (...args) => notifications.push(args),
};
vm.runInNewContext(fs.readFileSync("extension/cloakroom-windows-bridge/auto-send.js", "utf8"), {
  window: { codexPlus: { extension: (fn) => fn(ctx) } }, setTimeout, clearTimeout,
});
try {
  const email = "privacy-fixture@quillmere.net";
  const raw = [{ role: "user", content: [{ type: "text", text: `Please use ${email}` }] }];
  const handler = listeners.get("agent/pre-step");
  const result = await handler({ messages: raw, conversationId: "node-test" }, async () => ({ kind: "enter", messages: raw }));
  assert.equal(result.kind, "enter");
  assert(!JSON.stringify(result).includes(email));
  assert(JSON.stringify(result).includes("PII_EMAIL_"));
  assert(JSON.stringify(raw).includes(email));
  const rpc = interceptors.get("codex/request");
  const request = { method: "turn/steer", params: { threadId: "node-test", input: raw[0].content } };
  const masked = await rpc(request, async (value) => value);
  assert(!JSON.stringify(masked).includes(email));
  assert.equal(masked.params.input[0].type, "text");
  assert.equal(JSON.stringify(masked.params.input[0].text_elements), "[]");
  assert.equal(JSON.stringify(result.messages[0].content[0].text_elements), "[]");
  fail = true;
  const fallback = await handler({ messages: raw }, async () => ({ kind: "enter", messages: raw }));
  assert.equal(fallback.kind, "enter");
  assert(!JSON.stringify(fallback).includes(email));
  assert(!JSON.stringify(fallback).includes("private internal error"));
  assert.equal(notifications.length, 0);
  assert.equal(JSON.stringify(fallback.messages[0].content[0].text_elements), "[]");
  console.log("PASS automatic input rewrite, Direct RPC, original input preservation, safe failure continuation");
} finally {
  worker.stop();
}
