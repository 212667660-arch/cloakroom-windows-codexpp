import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createWorker } from "../extension/cloakroom-windows-bridge/backend/worker.mjs";

const directory = fs.mkdtempSync(path.join(os.tmpdir(), "cloakroom-worker-"));
const module = path.join(directory, "cloakroom");
fs.mkdirSync(module);
fs.writeFileSync(path.join(module, "__init__.py"), "");
fs.writeFileSync(path.join(module, "bridge.py"), `
import json, os, sys, time
for line in sys.stdin:
    request = json.loads(line)
    if request["method"] == "hang":
        time.sleep(30)
    elif request["method"] == "slow":
        time.sleep(0.25)
    if request["method"] == "invalid":
        print("invalid-json", flush=True)
    elif request["method"] == "null":
        print("null", flush=True)
    elif request["method"] in ("array", "primitive", "missing", "bad-error", "ambiguous"):
        replies = {
            "array": [], "primitive": 1, "missing": {"id": request["id"]},
            "bad-error": {"id": request["id"], "error": {}},
            "ambiguous": {"id": request["id"], "result": False, "error": "failed"},
        }
        print(json.dumps(replies[request["method"]]), flush=True)
    elif request["method"] == "falsy":
        print(json.dumps({"id": request["id"], "result": False}), flush=True)
    else:
        print(json.dumps({"id": request["id"], "result": {"pid": os.getpid()}}), flush=True)
`);
process.env.PYTHONPATH = directory;
process.env.CLOAKROOM_HOME = path.join(directory, "home");
process.env.CLOAKROOM_PYTHON ||= path.resolve(".venv/Scripts/python.exe");
const worker = createWorker();
const pids = new Set();
const running = (pid) => {
  try { process.kill(pid, 0); return true; } catch { return false; }
};
try {
  const first = await worker.request("status");
  pids.add(first.pid);
  const slowRequest = worker.request("slow", {}, 1000);
  const queuedRequest = worker.request("status", {}, 80);
  await assert.rejects(queuedRequest, /privacy-worker-timeout/);
  const slow = await slowRequest;
  pids.add(slow.pid);
  assert.equal(slow.pid, first.pid, "a queued timeout killed the active Python worker");
  assert.equal((await worker.request("status")).pid, first.pid);
  await assert.rejects(worker.request("hang", {}, 80), /privacy-worker-unavailable/);
  for (let i = 0; i < 40 && running(first.pid); i++) await delay(50);
  assert(!running(first.pid), "timeout left the Python interpreter running");
  const restarted = await worker.request("status");
  pids.add(restarted.pid);
  assert.notEqual(restarted.pid, first.pid);
  for (const method of ["invalid", "null", "array", "primitive", "missing", "bad-error", "ambiguous"]) {
    await assert.rejects(worker.request(method), /privacy-worker-unavailable/);
  }
  assert.equal(await worker.request("falsy"), false);
  const final = await worker.request("status", { id: "caller", method: "hang" });
  pids.add(final.pid);
  worker.stop();
  for (let i = 0; i < 40 && running(final.pid); i++) await delay(50);
  assert(!running(final.pid), "stop left the Python interpreter running");
  console.log("PASS worker queue deadline, active timeout, interpreter cleanup, restart, malformed replies, request identity");
} finally {
  worker.stop();
  for (const pid of pids) {
    if (!running(pid)) continue;
    if (process.platform === "win32") {
      try { execFileSync("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" }); } catch {}
    } else {
      process.kill(pid);
    }
  }
  fs.rmSync(directory, { recursive: true, force: true });
}
