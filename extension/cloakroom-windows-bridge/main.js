(function () {
  "use strict";

  window.codexPlus.extension((ctx) => {
    let status = null;
    let pageHost = null;
    let slotHost = null;
    let busy = false;

    const node = (tag, text, className) => {
      const item = document.createElement(tag);
      if (text !== undefined) item.textContent = text;
      if (className) item.className = className;
      return item;
    };

    const statusLabel = () => {
      if (!status) return "读取中";
      if (!status.executable) return "未安装";
      if (!status.protections?.enabled) return "已暂停";
      if (!status.ready) return "安全降级";
      return status.hooksInstalled ? "自动脱敏就绪" : "Hooks 待修复";
    };

    const renderBadge = () => {
      if (!slotHost || !slotHost.isConnected) return;
      slotHost.replaceChildren();
      const badge = node("span", "", "ckwb-badge");
      badge.dataset.state = status?.hooksInstalled ? "ok" : status?.executable ? "idle" : "error";
      badge.append(node("span", "Cloakroom"), node("strong", statusLabel()));
      badge.title = "Cloakroom Windows Bridge";
      slotHost.append(badge);
    };

    const row = (label, value) => {
      const line = node("div", "", "ckwb-kv");
      line.append(node("span", label), node("strong", String(value)));
      return line;
    };

    const renderPage = () => {
      if (!pageHost || !pageHost.isConnected) return;
      pageHost.replaceChildren();
      const root = node("section", "", "ckwb-page");
      root.append(node("h2", "Cloakroom Windows Bridge"));

      const banner = node("div", "", "ckwb-state");
      banner.dataset.state = status?.hooksInstalled ? "ok" : "idle";
      banner.append(
        node("strong", statusLabel()),
        node("span", status?.hooksInstalled
          ? status.hookTrust
          : "原生 Hooks 尚未启用"),
      );
      root.append(banner);

      if (!status) {
        root.append(node("p", "正在读取本机状态...", "ckwb-muted"));
      } else if (!status.executable) {
        root.append(node("p", "未找到 Cloakroom 可执行文件。请先运行仓库中的 scripts/install.ps1。", "ckwb-error"));
      } else {
        const grid = node("div", "", "ckwb-grid");
        grid.append(
          row("Cloakroom", status.version || "未知"),
          row("Codex", status.codexVersion || "未知"),
          row("检测模式", status.mode || "未知"),
          row("连接模式", status.connectionMode || "未知"),
          row("Vault", status.vault || "未知"),
          row("服务", status.service || "未运行"),
          row("附件 OCR", status.ocr || "未知"),
          row("Hooks", `${status.hookCount}/4`),
          row("Windows 覆盖", status.windowsHooks ? "已启用" : "缺失"),
          row("今日脱敏", status.events?.maskedToday ?? 0),
          row("今日阻断", status.events?.blockedToday ?? 0),
        );
        root.append(grid);
      }

      const actions = node("div", "", "ckwb-actions");
      const toggle = node("button", status?.hooksInstalled ? "修复 Hooks" : "启用保护", "ckwb-button");
      toggle.type = "button";
      toggle.dataset.primary = "true";
      toggle.disabled = busy || !status?.executable;
      toggle.addEventListener("click", async () => {
        busy = true;
        try {
          await ctx.backend.call("setProtection", { enabled: true });
          await refresh();
          ctx.toast("Cloakroom Hooks 已注册", { type: "success" });
        } catch (error) {
          ctx.toast(String(error?.message || error), { type: "error" });
        } finally {
          busy = false;
          renderPage();
        }
      });
      const diagnose = node("button", "重新诊断", "ckwb-button");
      diagnose.type = "button";
      diagnose.disabled = busy;
      diagnose.addEventListener("click", async () => {
        busy = true;
        renderPage();
        try {
          await ctx.backend.call("diagnostics");
          await refresh();
        } catch (error) {
          ctx.toast(String(error?.message || error), { type: "error" });
        } finally {
          busy = false;
          renderPage();
        }
      });
      actions.append(toggle, diagnose);
      root.append(actions);
      if (status?.executable) {
        const features = node("div", "", "ckwb-grid");
        for (const [name, label] of Object.entries({enabled: "全局自动保护", secret: "Secret 检测", pii: "PII 检测", file: "文件读取", command: "命令输出", mcp: "MCP 输出", restore: "写入恢复"})) { // pragma: allowlist secret
          const line = node("label", "", "ckwb-kv");
          const input = node("input");
          input.type = "checkbox";
          input.checked = status.protections?.[name] !== false;
          input.disabled = busy;
          input.addEventListener("change", async () => {
            busy = true;
            try {
              await ctx.backend.call(name === "enabled" ? "setProtection" : "setFeature", { name, enabled: input.checked });
              await refresh();
            } catch { ctx.toast("设置更新失败，请重新诊断。", { type: "error" }); }
            finally { busy = false; renderPage(); }
          });
          line.append(node("span", label), input);
          features.append(line);
        }
        features.append(row("Fail Closed", "固定启用"));
        root.append(features);
        const exportButton = node("button", "导出脱敏诊断", "ckwb-button");
        exportButton.addEventListener("click", async () => {
          try { const result = await ctx.backend.call("exportDiagnostics"); ctx.toast(`诊断已保存到 ${result.file}`); }
          catch { ctx.toast("诊断导出失败。", { type: "error" }); }
        });
        root.append(exportButton);
        const logs = node("pre", (status.events?.recent || []).slice(0, 10)
          .map((event) => `${event.time} ${event.type || "-"} ${event.operation} ${event.result}`).join("\n") || "暂无检查记录", "ckwb-path");
        root.append(logs);
      }
      root.append(node("p", status?.codexHome || "", "ckwb-path"));
      pageHost.append(root);
    };

    const refresh = async () => {
      try {
        status = await ctx.backend.call("status");
      } catch (error) {
        status = {
          executable: "",
          hooksInstalled: false,
          mode: "",
          service: "unknown",
          events: { maskedToday: 0, blockedToday: 0 },
          error: String(error?.message || error),
        };
      }
      renderBadge();
      renderPage();
    };

    ctx.registerPage(
      {
        title: "Cloakroom 隐私防护",
        render: ({ container }) => {
          pageHost = container;
          renderPage();
          refresh();
          return () => {
            if (pageHost === container) pageHost = null;
          };
        },
      },
      { navLabel: "Cloakroom", icon: "S", order: 10 },
    );

    ctx.registerSlot({
      slot: "composer.below",
      render: ({ container }) => {
        slotHost = container;
        renderBadge();
        refresh();
        return () => {
          if (slotHost === container) slotHost = null;
        };
      },
    });

    ctx.registerMenuItem({
      label: "修复 Cloakroom Hooks",
      description: "重新注册用户级 Codex Hooks",
      buttonLabel: "修复",
      onActivate: async () => {
        try {
          await ctx.backend.call("setProtection", { enabled: true });
          await refresh();
          ctx.toast("Cloakroom Hooks 已注册", { type: "success" });
        } catch (error) {
          ctx.toast(String(error?.message || error), { type: "error" });
        }
      },
    });

    ctx.setInterval(refresh, 30_000);
    ctx.effect(() => {
      const style = document.createElement("style");
      style.id = "codex-plus-ext-cloakroom-windows-bridge-style";
      style.dataset.codexPlusExt = "cloakroom-windows-bridge";
      style.textContent = `
        .ckwb-badge{display:inline-flex;align-items:center;gap:8px;padding:3px 8px;border:1px solid var(--codex-plus-border,#5558);border-radius:6px;font-size:11px;color:var(--codex-plus-text,#ddd);background:var(--codex-plus-bg-elevated,#2224)}
        .ckwb-badge strong{font-weight:600;color:var(--codex-plus-text-secondary,#aaa)}
        .ckwb-badge[data-state="ok"] strong{color:#2f9e74}
        .ckwb-badge[data-state="error"] strong{color:#d25c4f}
        .ckwb-page{max-width:880px;padding:22px 24px 36px;color:var(--codex-plus-text,#ddd);font:13px/1.5 system-ui,"Segoe UI",sans-serif}
        .ckwb-page h2{font-size:20px;margin:0 0 18px}
        .ckwb-state{display:flex;gap:12px;align-items:baseline;padding:12px 0;border-top:1px solid var(--codex-plus-border,#5554);border-bottom:1px solid var(--codex-plus-border,#5554)}
        .ckwb-state[data-state="ok"] strong{color:#2f9e74}
        .ckwb-state span{color:var(--codex-plus-text-secondary,#aaa)}
        .ckwb-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:12px 24px;padding:18px 0}
        .ckwb-kv{display:flex;justify-content:space-between;gap:12px;border-bottom:1px dashed var(--codex-plus-border,#5554);padding:6px 0}
        .ckwb-kv span{color:var(--codex-plus-text-secondary,#aaa)}
        .ckwb-kv strong{font-weight:600;text-align:right;overflow-wrap:anywhere}
        .ckwb-actions{display:flex;gap:8px;padding:10px 0}
        .ckwb-button{appearance:none;border:1px solid var(--codex-plus-border,#666);border-radius:6px;background:var(--codex-plus-bg-elevated,#222);color:inherit;padding:7px 12px;cursor:pointer;font:inherit}
        .ckwb-button[data-primary="true"]{border-color:#2f9e74;color:#2f9e74}
        .ckwb-button:disabled{opacity:.45;cursor:default}
        .ckwb-muted,.ckwb-path{color:var(--codex-plus-text-secondary,#999)}
        .ckwb-path{font:11px/1.4 ui-monospace,Consolas,monospace;overflow-wrap:anywhere}
        .ckwb-error{color:#d25c4f}
      `;
      document.head.append(style);
      return () => style.remove();
    });
  });
})();
