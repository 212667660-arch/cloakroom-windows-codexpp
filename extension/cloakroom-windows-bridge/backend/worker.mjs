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
  let active;
  let nextId = 0;
  const pending = new Map();
  const queue = [];
  const installed = installation();
  const home = process.env.CLOAKROOM_HOME || installed.cloakroomHome || path.join(os.homedir(), ".cloakroom");
  const python = process.env.CLOAKROOM_PYTHON || installed.python || path.join(
    process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"),
    "CloakroomWindows", "venv", "Scripts", "python.exe",
  );

  function stop() {
    const previous = child;
    child = undefined;
    active = undefined;
    previous?.kill();
    for (const entry of [...pending.values(), ...queue]) {
      clearTimeout(entry.timer);
      entry.reject(new Error("privacy-worker-unavailable"));
    }
    pending.clear();
    queue.length = 0;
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
      if (!entry || entry !== active) return;
      pending.delete(reply.id);
      clearTimeout(entry.timer);
      active = undefined;
      if (reply.error) entry.reject(new Error(reply.error));
      else entry.resolve(reply.result);
      dispatch();
    });
    current.on("error", () => { if (child === current) stop(); });
    current.on("exit", () => { if (child === current) stop(); });
    current.stdin.on("error", () => { if (child === current) stop(); });
  }

  function dispatch() {
    if (active || !queue.length) return;
    // ponytail: Python is single-threaded; coalesce status calls if FIFO wait becomes visible.
    const entry = queue.shift();
    active = entry;
    pending.set(entry.id, entry);
    try {
      start();
      entry.timer = setTimeout(() => {
        if (active === entry) stop();
      }, entry.timeout);
      child.stdin.write(entry.payload);
    } catch {
      stop();
    }
  }

  return {
    home,
    python,
    stop,
    request(method, params = {}, timeout = 3800) {
      return new Promise((resolve, reject) => {
        const id = ++nextId;
        const payload = JSON.stringify({ ...params, id, method }) + "\n";
        queue.push({ id, payload, timeout, resolve, reject, timer: undefined });
        dispatch();
      });
    },
  };
}
