import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const EXPECTED_EVENTS = ["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse"];

const exists = (value) => {
  try {
    return Boolean(value) && fs.statSync(value).isFile();
  } catch {
    return false;
  }
};

const userHome = () => process.env.USERPROFILE || os.homedir();
const codexHome = () => process.env.CODEX_HOME || path.join(userHome(), ".codex");
const cloakroomHome = () => process.env.CLOAKROOM_HOME || path.join(userHome(), ".cloakroom");

const candidateExecutables = (configured) => [
  configured,
  process.env.CLOAKROOM_EXE,
  path.join(process.env.LOCALAPPDATA || path.join(userHome(), "AppData", "Local"), "CloakroomWindows", "venv", "Scripts", "cloakroom.exe"),
  path.join(userHome(), ".local", "bin", "cloakroom.exe"),
  path.join(cloakroomHome(), "venv", "Scripts", "cloakroom.exe"),
].filter(Boolean);

function findExecutable(configured = "") {
  for (const candidate of candidateExecutables(configured)) {
    if (exists(candidate)) return path.resolve(candidate);
  }
  if (process.platform === "win32") {
    const found = spawnSync("where.exe", ["cloakroom.exe"], { encoding: "utf8", windowsHide: true, timeout: 3000 });
    const first = String(found.stdout || "").split(/\r?\n/).map((line) => line.trim()).find(exists);
    if (first) return first;
  }
  return "";
}

function run(exe, args, timeout = 12_000) {
  const result = spawnSync(exe, args, {
    encoding: "utf8",
    windowsHide: true,
    timeout,
    env: { ...process.env, NO_COLOR: "1" },
  });
  if (result.error) throw new Error(`无法启动 Cloakroom: ${result.error.message}`);
  return {
    ok: result.status === 0,
    status: result.status,
    stdout: String(result.stdout || "").trim(),
    stderr: String(result.stderr || "").trim(),
  };
}

function readHooks() {
  const file = path.join(codexHome(), "hooks.json");
  try {
    const data = JSON.parse(fs.readFileSync(file, "utf8"));
    const groups = data?.hooks && typeof data.hooks === "object" ? data.hooks : {};
    let count = 0;
    let windows = 0;
    for (const event of EXPECTED_EVENTS) {
      const handlers = (Array.isArray(groups[event]) ? groups[event] : [])
        .flatMap((group) => Array.isArray(group?.hooks) ? group.hooks : []);
      const ours = handlers.find((handler) => {
        const commands = [handler?.command, handler?.commandWindows].map((value) => String(value || ""));
        return commands.some((value) => value.includes("--agent codex") && value.includes(" hook "));
      });
      if (ours) {
        count += 1;
        if (String(ours.commandWindows || "").includes("--agent codex")) windows += 1;
      }
    }
    return { file, count, windows, present: true };
  } catch (error) {
    return { file, count: 0, windows: 0, present: false, error: error.code === "ENOENT" ? "" : "hooks.json 无法解析" };
  }
}

function readEvents(limit = 20) {
  const dir = cloakroomHome();
  let files = [];
  try {
    files = fs.readdirSync(dir)
      .filter((name) => /^events-\d{4}-\d{2}\.jsonl$/.test(name))
      .sort()
      .reverse();
  } catch {
    return { recent: [], maskedToday: 0, blockedToday: 0, lastCheck: "" };
  }
  const today = new Date().toLocaleDateString("sv-SE");
  const recent = [];
  let maskedToday = 0;
  let blockedToday = 0;
  for (const name of files) {
    const file = path.join(dir, name);
    let text = "";
    try {
      const size = fs.statSync(file).size;
      const start = Math.max(0, size - 512 * 1024);
      const fd = fs.openSync(file, "r");
      try {
        const buffer = Buffer.alloc(size - start);
        fs.readSync(fd, buffer, 0, buffer.length, start);
        text = buffer.toString("utf8");
      } finally {
        fs.closeSync(fd);
      }
    } catch {
      continue;
    }
    const lines = text.split(/\r?\n/).filter(Boolean).reverse();
    for (const line of lines) {
      let event;
      try {
        event = JSON.parse(line);
      } catch {
        continue;
      }
      const ts = String(event.ts || "");
      const action = String(event.action || "");
      if (ts.startsWith(today)) {
        if (["masked", "withheld"].includes(action)) maskedToday += 1;
        if (["deny", "block", "held", "fail-closed"].includes(action)) blockedToday += 1;
      }
      if (recent.length < limit) {
        recent.push({
          time: ts,
          type: Object.keys(event.kinds || {}).join(", "),
          operation: String(event.tool || event.event || ""),
          result: action,
          status: event.event === "skipped" ? String(event.reason || "skipped") : "ok",
        });
      }
      if (recent.length >= limit && files.length === 1 && !ts.startsWith(today)) break;
    }
  }
  return { recent, maskedToday, blockedToday, lastCheck: recent[0]?.time || "" };
}

function statusPayload(configured = "") {
  const exe = findExecutable(configured);
  const hooks = readHooks();
  let version = "";
  let mode = "";
  let service = "未运行";
  if (exe) {
    try {
      version = run(exe, ["--version"], 4000).stdout.replace(/^cloakroom\s+/i, "");
      const status = run(exe, ["status"], 5000);
      const text = `${status.stdout}\n${status.stderr}`;
      mode = text.match(/\bmode:\s*(full|rules)\b/i)?.[1] || "";
      service = /\bservice:\s*up\b/i.test(text) ? "运行中" : "未运行";
    } catch {
      version = "无法读取";
    }
  }
  let sessions = 0;
  try {
    sessions = fs.readdirSync(path.join(cloakroomHome(), "sessions")).filter((name) => name.endsWith(".json")).length;
  } catch {}
  let codexVersion = "";
  let codex = spawnSync("codex", ["--version"], { encoding: "utf8", windowsHide: true, timeout: 4000 });
  if (!codex.error && codex.status === 0) codexVersion = String(codex.stdout || "").trim();
  return {
    executable: exe,
    version,
    codexVersion,
    codexHome: hooks.file,
    mode,
    service,
    hooksInstalled: hooks.count === EXPECTED_EVENTS.length,
    hookCount: hooks.count,
    windowsHooks: hooks.windows === EXPECTED_EVENTS.length,
    hooksError: hooks.error || "",
    vaultSessions: sessions,
    events: readEvents(),
    platform: process.platform,
    checkedAt: new Date().toISOString(),
  };
}

function diagnostics(configured = "") {
  const status = statusPayload(configured);
  const checks = [
    { name: "Windows", ok: process.platform === "win32", detail: `${os.type()} ${os.release()}` },
    { name: "Cloakroom", ok: Boolean(status.executable), detail: status.version || "未安装" },
    { name: "Codex", ok: Boolean(status.codexVersion), detail: status.codexVersion || "未找到" },
    { name: "Hooks", ok: status.hooksInstalled, detail: `${status.hookCount}/4` },
    { name: "Windows Hooks", ok: status.windowsHooks, detail: `${status.windowsHooks ? "commandWindows 已注册" : "缺少 commandWindows"}` },
    { name: "Vault", ok: exists(path.join(cloakroomHome(), "vault.key")) || fs.existsSync(path.join(cloakroomHome(), "sessions")), detail: `${status.vaultSessions} 个会话` },
    { name: "检测模式", ok: status.mode === "full" || status.mode === "rules", detail: status.mode || "未知" },
  ];
  return {
    generatedAt: new Date().toISOString(),
    checks,
    status,
    note: "报告只包含状态与计数，不包含凭据、真实 Vault 数据或文件内容。",
  };
}

function requireExe(config) {
  const exe = findExecutable(config?.cloakroomPath || "");
  if (!exe) throw new Error("未找到 cloakroom.exe；请先运行 scripts/install.ps1");
  return exe;
}

export default ({ config }) => ({
  status() {
    return statusPayload(config?.cloakroomPath || "");
  },
  diagnostics() {
    return diagnostics(config?.cloakroomPath || "");
  },
  setProtection({ enabled } = {}) {
    if (enabled !== true) {
      throw new Error("停用保护必须由你在自己的终端运行 scripts\\uninstall.ps1，避免 Agent 关闭自身防护。");
    }
    const exe = requireExe(config);
    const result = run(exe, ["install", "codex"], 15_000);
    if (!result.ok) throw new Error(result.stderr || result.stdout || "cloakroom install codex 失败");
    return statusPayload(config?.cloakroomPath || "");
  },
});
