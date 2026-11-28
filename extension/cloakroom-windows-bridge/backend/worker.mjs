import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";

export function installation() {
  try {
    return JSON.parse(fs.readFileSync(new URL("../installation.json", import.meta.url), "utf8"));
  } catch {
    return {};
  }
}

export function createWorker() {
  let child;
  let nextId = 0;
  const pending = new Map();
  const installed = installation();
  const home = process.env.CLOAKROOM_HOME || installed.cloakroomHome || path.join(os.homedir(), ".cloakroom");
  const python = process.env.CLOAKROOM_PYTHON || installed.python || path.join(
    process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"),
    "CloakroomWindows", "venv", "Scripts", "python.exe",
  );

  function stop() {
    const previous = child;
    child = undefined;
    previous?.kill();
    for (const entry of pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(new Error("privacy-worker-unavailable"));
    }
    pending.clear();
  }

  function start() {
    if (child) return;
    child = spawn(python, ["-u", "-m", "cloakroom.bridge"], {
      windowsHide: true,
      stdio: ["pipe", "pipe", "ignore"],
      env: { ...process.env, CLOAKROOM_HOME: home, PYTHONUTF8: "1" },
    });
    const current = child;
    const lines = readline.createInterface({ input: current.stdout });
    lines.on("line", (line) => {
      if (child !== current) return;
      let reply;
      try { reply = JSON.parse(line); } catch { stop(); return; }
      if (!reply || typeof reply !== "object" || Array.isArray(reply)
        || !Number.isSafeInteger(reply.id)
        || Object.hasOwn(reply, "result") === Object.hasOwn(reply, "error")
        || (Object.hasOwn(reply, "error") && (typeof reply.error !== "string" || !reply.error))) {
        stop();
        return;
      }
      const entry = pending.get(reply.id);
      if (!entry) return;
      pending.delete(reply.id);
      clearTimeout(entry.timer);
      if (reply.error) entry.reject(new Error("privacy-check-failed"));
      else entry.resolve(reply.result);
    });
    current.on("error", () => { if (child === current) stop(); });
    current.on("exit", () => { if (child === current) stop(); });
    current.stdin.on("error", () => { if (child === current) stop(); });
  }

  return {
    home,
    python,
    stop,
    request(method, params = {}, timeout = 3800) {
      return new Promise((resolve, reject) => {
        const id = ++nextId;
        const payload = JSON.stringify({ ...params, id, method }) + "\n";
        start();
        const timer = setTimeout(stop, timeout);
        pending.set(id, { resolve, reject, timer });
        child.stdin.write(payload);
      });
    },
  };
}
