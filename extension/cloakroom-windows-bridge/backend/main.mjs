import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createWorker, installation } from "./worker.mjs";

const EXPECTED_EVENTS = ["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse"];
const exec = promisify(execFile);
const installed = installation();

const exists = (value) => {
  try {
    return Boolean(value) && fs.statSync(value).isFile();
  } catch {
    return false;
  }
};

const userHome = () => process.env.USERPROFILE || os.homedir();
const codexHome = () => process.env.CODEX_HOME || installed.codexHome || path.join(userHome(), ".codex");
const cloakroomHome = () => process.env.CLOAKROOM_HOME || installation().cloakroomHome || path.join(userHome(), ".cloakroom");

const candidateExecutables = (configured) => [
  configured,
  installed.executable,
  process.env.CLOAKROOM_EXE,
  path.join(process.env.LOCALAPPDATA || path.join(userHome(), "AppData", "Local"), "CloakroomWindows", "venv", "Scripts", "cloakroom.exe"),
  path.join(userHome(), ".local", "bin", "cloakroom.exe"),
  path.join(cloakroomHome(), "venv", "Scripts", "cloakroom.exe"),
].filter(Boolean);

function findExecutable(configured = "") {
  for (const candidate of candidateExecutables(configured)) {
    if (exists(candidate)) return path.resolve(candidate);
  }
  return "";
}

function readJson(file, fallback = {}) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return fallback; }
}

function connectionMode() {
  let file = path.join(process.env.CODEX_PLUS_STATE_DIR || path.join(userHome(), ".codex-session-delete"), "settings.json");
  if (!process.env.CODEX_PLUS_STATE_DIR) {
    try {
      const pointer = fs.readFileSync(path.join(userHome(), "settings.path"), "utf8").trim();
      if (path.isAbsolute(pointer)) file = pointer;
    } catch {}
  }
  const settings = readJson(file);
  return settings.activeRelayId ? settings.activeRelayId === "codex-plus-gateway" ? "Aggregate" : "Direct" : "未知";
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
          hookEvent: String(event.event || ""),
          result: action,
          status: event.event === "prompt-auto" && ["warning", "withheld"].includes(action)
            ? "partial-check"
            : event.event === "skipped" ? String(event.reason || "skipped") : "ok",
        });
      }
      if (recent.length >= limit && files.length === 1 && !ts.startsWith(today)) break;
    }
  }
  return { recent, maskedToday, blockedToday, lastCheck: recent[0]?.time || "" };
}

async function statusPayload(worker, configured = "") {
  const exe = findExecutable(configured);
  const hooks = readHooks();
  let health = {};
  try { health = await worker.request("status"); } catch {}
  const cfg = readJson(path.join(cloakroomHome(), "config.json"));
  let sessions = 0;
  try {
    sessions = fs.readdirSync(path.join(cloakroomHome(), "sessions")).filter((name) => name.endsWith(".json")).length;
  } catch {}
  const eventState = readEvents();
  const executed = eventState.recent.some((event) => ["pre", "post"].includes(event.hookEvent));
  return {
    executable: exe,
    version: installed.version || "1.5.0",
    codexVersion: installed.codexVersion || "未知",
    codexppVersion: installed.codexppVersion || "未知",
    pythonVersion: health.python || "未知",
    ocr: health.ocr || "未知",
    codexHome: hooks.file,
    mode: health.mode || cfg.mode || "未知",
    service: health.ready ? "就绪" : "检查不可用",
    ready: Boolean(health.ready),
    vault: health.vault || "不可用",
    connectionMode: connectionMode(),
    protections: health.protections || {enabled: true, secret: true},
    privacy: health.privacy || null,
    hooksInstalled: hooks.count === EXPECTED_EVENTS.length,
    hookCount: hooks.count,
    windowsHooks: hooks.windows === EXPECTED_EVENTS.length,
    hooksError: hooks.error || "",
    vaultSessions: sessions,
    hooksExecuted: executed,
    hookTrust: executed ? "近期执行记录已观察到" : "执行及信任状态待验证",
    events: eventState,
    platform: process.platform,
    checkedAt: new Date().toISOString(),
  };
}

async function diagnostics(worker, configured = "") {
  const status = await statusPayload(worker, configured);
  const exportedStatus = { ...status, executable: Boolean(status.executable), codexHome: "用户级 Hooks" };
  const checks = [
    { name: "Windows", ok: process.platform === "win32", detail: `${os.type()} ${os.release()}` },
    { name: "Cloakroom", ok: Boolean(status.executable), detail: status.version || "未安装" },
    { name: "Codex", ok: Boolean(status.codexVersion), detail: status.codexVersion || "未找到" },
    { name: "Codex++", ok: ["2.8.0", "2.9.1"].includes(status.codexppVersion), detail: status.codexppVersion },
    { name: "Direct", ok: status.connectionMode === "Direct", detail: status.connectionMode },
    { name: "Python", ok: status.pythonVersion !== "未知", detail: status.pythonVersion },
    { name: "工作进程/模型", ok: status.ready, detail: `${status.mode} / ${status.service}` },
    { name: "Hooks", ok: status.hooksInstalled, detail: `${status.hookCount}/4` },
    { name: "Windows Hooks", ok: status.windowsHooks, detail: `${status.windowsHooks ? "commandWindows 已注册" : "缺少 commandWindows"}` },
    { name: "Hook 执行", ok: status.hooksExecuted, detail: status.hookTrust },
    { name: "Vault", ok: status.vault !== "不可用", detail: status.vault },
    { name: "检测模式", ok: status.mode === "full" || status.mode === "rules", detail: status.mode || "未知" },
  ];
  return {
    generatedAt: new Date().toISOString(),
    checks,
    status: exportedStatus,
    note: "报告只包含状态与计数，不包含凭据、真实 Vault 数据或文件内容。",
  };
}

function requireExe(config) {
  const exe = findExecutable(config?.cloakroomPath || "");
  if (!exe) throw new Error("未找到 cloakroom.exe；请先运行 scripts/install.ps1");
  return exe;
}

function writeFeature(name, enabled) {
  if (name !== "restore" || typeof enabled !== "boolean") {
    throw new Error("invalid-setting");
  }
  const file = path.join(cloakroomHome(), "config.json");
  const cfg = readJson(file);
  cfg.protections = { ...cfg.protections, [name]: enabled };
  fs.mkdirSync(cloakroomHome(), { recursive: true });
  fs.writeFileSync(file + ".bridge-tmp", JSON.stringify(cfg, null, 2), { mode: 0o600 });
  fs.renameSync(file + ".bridge-tmp", file);
}

function failurePolicy(project) {
  const choices = readJson(path.join(cloakroomHome(), "privacy.bin")).failurePolicies || {};
  let directory = project ? path.resolve(project) : "";
  try { if (directory) directory = fs.realpathSync(directory); } catch {}
  while (directory) {
    const normalized = process.platform === "win32" ? directory.toLowerCase() : directory;
    const hash = createHash("sha256").update(normalized).digest("hex");
    if (choices[hash]) return choices[hash];
    const parent = path.dirname(directory);
    directory = parent === directory ? "" : parent;
  }
  return choices.global === "hide" ? "hide" : "send";
}

export default ({ config, sessionQuery }) => {
  const worker = createWorker();
  const projects = new Map();
  async function projectFor(project, session) {
    if (project) {
      if (session && session !== "new") {
        if (projects.size >= 200) projects.delete(projects.keys().next().value);
        projects.set(session, project);
      }
      return project;
    }
    if (!session || session === "new") return "";
    if (projects.has(session)) return projects.get(session);
    let rows;
    try { rows = await sessionQuery?.filterSessions({ id: session, limit: 1 }); } catch {}
    const cwd = rows?.find(row => row.id === session)?.cwd || "";
    if (cwd) {
      if (projects.size >= 200) projects.delete(projects.keys().next().value);
      projects.set(session, cwd);
    }
    return cwd;
  }
  process.once("exit", worker.stop);
  return {
  async mask({ messages, session, project, deadline } = {}) {
    const isImage = (part) => ["image", "image_url", "input_image", "localImage"].includes(part?.type);
    const hasAttachment = Array.isArray(messages) && messages.some((message) => Array.isArray(message?.content)
      && message.content.some((part) => !isImage(part) && part?.type !== "text" && part?.type !== "input_text"));
    const budget = hasAttachment ? 4_000 : 3_000;
    const limit = performance.now() + (Number.isFinite(deadline) ? Math.min(budget, deadline - Date.now()) : budget);
    const needsProject = Boolean(session && session !== "new");
    let timer;
    try {
      if (limit <= performance.now()) throw new Error("privacy-timeout");
      project = await Promise.race([
        projectFor(project, session),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error("privacy-project-timeout")), Math.max(0, limit - performance.now()));
        }),
      ]);
      const remaining = limit - performance.now();
      if (remaining <= 0) throw new Error("privacy-timeout");
      return await worker.request("mask", { messages, session, project }, remaining);
    } catch {
      const failure = needsProject && !project ? "hide" : failurePolicy(project);
      const text = failure === "hide" ? "[Cloakroom 已按你的设置隐藏未检查内容。]"
        : "[Cloakroom 隐私检查未完整完成，本条内容可能未脱敏，已按你的设置继续发送。]";
      return { messages: messages.map(message => ({ ...message, content: [
        ...(failure === "send" ? message.content : message.content.filter(isImage)), { type: "text", text, text_elements: [] },
      ] })), degraded: true, count: 0, kinds: [], privacy: { failure } };
    } finally {
      clearTimeout(timer);
    }
  },
  async privacySettings({ project = "" } = {}) {
    return worker.request("privacySettings", { project });
  },
  async savePrivacy({ policy, project = "", inherit = false } = {}) {
    return worker.request("savePrivacy", { policy, project, inherit });
  },
  async health() {
    return worker.request("status");
  },
  status() {
    return statusPayload(worker, config?.cloakroomPath || "");
  },
  diagnostics() {
    return diagnostics(worker, config?.cloakroomPath || "");
  },
  async setProtection({ enabled } = {}) {
    if (enabled !== true) throw new Error("核心凭据防护必须保持启用，请选择保护等级");
    const exe = requireExe(config);
    const args = enabled ? ["install", "codex"] : ["-c", "from cloakroom.agents import uninstall_codex; uninstall_codex()"];
    try {
      await exec(enabled ? exe : worker.python, args, { windowsHide: true, timeout: 15000,
        env: { ...process.env, CLOAKROOM_HOME: cloakroomHome(), CODEX_HOME: codexHome(),
          CLOAKROOM_HOOK_BIN: installed.hookBin || path.join(userHome(), ".local", "bin"), PYTHONUTF8: "1" } });
    } catch { throw new Error("Hook 配置更新失败，请运行安装程序修复。"); }
    return statusPayload(worker, config?.cloakroomPath || "");
  },
  async setFeature({ name, enabled } = {}) {
    writeFeature(name, enabled);
    return statusPayload(worker, config?.cloakroomPath || "");
  },
  async exportDiagnostics() {
    const report = await diagnostics(worker, config?.cloakroomPath || "");
    // Export only the allowlisted state above, never configuration values or Vault contents.
    const file = path.join(cloakroomHome(), "diagnostics.json");
    fs.writeFileSync(file, JSON.stringify(report, null, 2), { mode: 0o600 });
    return { file, report };
  },
  };
};
