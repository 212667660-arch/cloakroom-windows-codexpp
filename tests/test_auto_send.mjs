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
const interceptors = new Map();
let fail = false;
let failProject = "";
let resolvedProject = "";
const notifications = [];
const ctx = {
  backend: { call: (method, params) => fail || params?.project === failProject ? Promise.reject(new Error("private internal error"))
    : worker.request(method === "health" ? "status" : method,
      params?.session === "session-without-cwd" ? { ...params, project: resolvedProject } : params) },
  intercept: (name, handler) => interceptors.set(name, handler),
  toast: (...args) => notifications.push(args),
};
vm.runInNewContext(fs.readFileSync("extension/cloakroom-windows-bridge/auto-send.js", "utf8"), {
  window: { codexPlus: { extension: (fn) => fn(ctx) } }, setTimeout, clearTimeout,
});
try {
  await worker.request("savePrivacy", { policy: { level: "lowest", failure: "send" } });
  const directory = path.join(process.env.CLOAKROOM_HOME, "project");
  const hideDirectory = path.join(process.env.CLOAKROOM_HOME, "hidden-project");
  fs.mkdirSync(directory, { recursive: true });
  fs.mkdirSync(hideDirectory, { recursive: true });
  await worker.request("savePrivacy", { project: directory, policy: { level: "medium", types: ["EMAIL"] } });
  await worker.request("savePrivacy", { project: hideDirectory, policy: { level: "lowest", failure: "hide" } });
  const email = "privacy-contact@quillmere.net";
  const value = crypto.randomBytes(24).toString("hex");
  const image = { type: "localImage", path: path.join(directory, "original.png") };
  const raw = [{ type: "text", text: "版本已经更新为2.8.0了 " + email + " API_KEY=" + value }, image];
  const rpc = interceptors.get("codex/request");
  const exchange = interceptors.get("codex/exchange");
  const tracked = await exchange({ method: "thread/start", params: { cwd: directory },
    send: async () => ({ thread: { id: "pending-session", cwd: directory } }) }, async item => item);
  await tracked.send();
  const pending = await rpc({ method: "turn/start", params: { threadId: "pending-session", input: raw } }, async item => item);
  assert(!JSON.stringify(pending).includes(email));
  for (const method of ["turn/start", "turn/steer"]) {
    const request = { method, params: { threadId: "node-test", cwd: directory, input: raw } };
    const masked = await rpc(request, async (item) => item);
    assert(!JSON.stringify(masked).includes(email));
    assert(!JSON.stringify(masked).includes(value));
    assert(JSON.stringify(masked).includes("2.8.0"));
    assert.equal(masked.params.input[0].type, "text");
    assert.equal(JSON.stringify(masked.params.input[0].text_elements), "[]");
    assert.deepEqual(masked.params.input[1], image);
  }
  for (const cwd of [hideDirectory, directory]) {
    await rpc({ method: "turn/start", params: { cwd, input: [{ type: "text", text: "safe text" }] } },
      async item => item);
  }
  failProject = hideDirectory;
  const hiddenFallback = await rpc({ method: "turn/start", params: { cwd: hideDirectory, input: raw } },
    async item => item);
  assert(JSON.stringify(hiddenFallback).includes("隐藏未检查内容"));
  assert(!JSON.stringify(hiddenFallback).includes(email));
  assert.deepEqual(hiddenFallback.params.input[0], image);
  const imageOnly = { method: "turn/start", params: { cwd: hideDirectory, input: [image] } };
  assert.strictEqual(await rpc(imageOnly, async item => item), imageOnly);
  failProject = directory;
  const sendFallback = await rpc({ method: "turn/start", params: { cwd: directory, input: raw } },
    async item => item);
  assert(JSON.stringify(sendFallback).includes("可能未脱敏"));
  assert(JSON.stringify(sendFallback).includes(email));

  failProject = "";
  const lowest = await rpc({ method: "turn/start", params: { input: raw } }, async item => item);
  assert(JSON.stringify(lowest).includes(email));
  assert(!JSON.stringify(lowest).includes(value));
  assert(JSON.stringify(raw).includes(value));
  const session = "session-without-cwd";
  resolvedProject = hideDirectory;
  await rpc({ method: "turn/start", params: { threadId: session, input: raw } }, async item => item);
  fail = true;
  const fallback = await rpc({ method: "turn/start", params: { input: raw } }, async item => item);
  assert(JSON.stringify(fallback).includes(email));
  assert(JSON.stringify(fallback).includes("可能未脱敏"));
  assert(!JSON.stringify(fallback).includes("private internal error"));
  const known = await rpc({ method: "turn/start", params: { threadId: session, input: raw } }, async item => item);
  assert.match(JSON.stringify(known), /隐藏未检查内容/);
  const unknown = await rpc({ method: "turn/start", params: { threadId: "unknown-session", input: raw } }, async item => item);
  assert.doesNotMatch(JSON.stringify(unknown), new RegExp(value));
  assert.deepEqual(unknown.params.input[0], image);
  assert(notifications.length > 0);
  console.log("PASS project-scoped Direct rewrite, isolated failure policies, version preservation and credential masking");
} finally {
  worker.stop();
}
