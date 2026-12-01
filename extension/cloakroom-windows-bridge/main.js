(function () {
  "use strict";

  window.codexPlus.extension((ctx) => {
    let status = null;
    let pageHost = null;
    let slotHost = null;
    let badgeHost = null;
    let badge = null;
    let badgeLabel = null;
    let busy = false;
    let editing = false;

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
      const state = status?.hooksInstalled ? "ok" : status?.executable ? "idle" : "error";
      const label = status?.privacy?.label || statusLabel();
      if (badgeHost !== slotHost || !badge || badge.parentElement !== slotHost) {
        badge = node("span", "", "ckwb-badge");
        badge.dataset.state = state;
        badgeLabel = node("strong", label);
        badge.append(node("span", "Cloakroom"), badgeLabel);
        badge.title = "Cloakroom Windows Bridge";
        slotHost.replaceChildren();
        slotHost.append(badge);
        badgeHost = slotHost;
        return;
      }
      if (badge.dataset.state !== state) badge.dataset.state = state;
      if (badgeLabel.textContent !== label) badgeLabel.textContent = label;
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
          row("保护等级", status.privacy?.label || "读取中"),
          row("生效规则", `核心凭据 + ${(status.privacy?.types || []).join("、") || "无额外类型"} + ${status.privacy?.custom_count || 0} 条自定义`),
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
        for (const [name, label] of Object.entries({restore: "写入恢复"})) {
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
        features.append(row("核心凭据检查", "所有等级始终启用"));
        features.append(row("检查失败", status.privacy?.failure === "hide" ? "隐藏受影响内容" : "继续发送并提醒，可能未脱敏"));
        root.append(features);
        const settings = node("div");
        root.append(settings);
        renderPrivacy(settings);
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
      if (!editing) renderPage();
    };

    async function renderPrivacy(host) {
      const title = node("h3", "保护等级与自定义规则");
      const project = node("input");
      project.placeholder = "留空使用全局设置，或填写项目绝对目录";
      project.setAttribute("aria-label", "项目目录");
      const load = node("button", "加载此范围");
      const form = node("div");
      const note = node("p");
      host.append(title, project, load, form, note);
      project.addEventListener("input", () => { editing = true; });
      const call = async (method, params) => {
        try { return await ctx.backend.call(method, params); }
        catch (error) { note.textContent = String(error.message || error); throw error; }
      };
      const show = async () => {
        const policy = await call("privacySettings", { project: project.value.trim() });
        const selectedProject = project.value.trim();
        form.replaceChildren();
        note.textContent = policy.source ? `生效项目规则 ${policy.source}` : "当前继承全局规则";
        const level = node("select");
        level.setAttribute("aria-label", "保护等级");
        for (const [value, label] of Object.entries(policy.levels)) {
          const option = node("option", label);
          option.value = value;
          level.append(option);
        }
        level.value = policy.level;
        const types = node("div", "", "ckwb-grid");
        for (const kind of policy.available_types) {
          const label = node("label", kind);
          const input = node("input");
          input.type = "checkbox";
          input.value = kind;
          input.checked = policy.types.includes(kind);
          label.prepend(input);
          types.append(label);
        }
        level.onchange = () => {
          for (const input of types.querySelectorAll("input")) input.checked = level.value === "highest";
        };
        const keywords = node("textarea");
        keywords.value = policy.keywords.join("\n");
        keywords.setAttribute("aria-label", "需要保护的关键词，每行一条");
        keywords.placeholder = "需要保护的关键词，每行一条";
        const patterns = node("textarea");
        patterns.value = policy.patterns.join("\n");
        patterns.setAttribute("aria-label", "自定义正则规则，每行一条");
        patterns.placeholder = "自定义正则规则，每行一条";
        const failure = node("select");
        failure.setAttribute("aria-label", "检查失败时的处理方式");
        for (const [value, label] of [["send", "检查失败仍发送并提醒，可能未脱敏"], ["hide", "检查失败隐藏受影响内容并提醒"]]) {
          const option = node("option", label);
          option.value = value;
          failure.append(option);
        }
        failure.value = policy.failure;
        const save = node("button", "保存并立即生效");
        const inherit = node("button", "删除此项目设置，继承上级规则");
        inherit.disabled = !selectedProject;
        const values = () => ({ level: level.value, types: [...types.querySelectorAll("input:checked")].map(i => i.value),
          keywords: keywords.value.split(/\r?\n/).filter(s => s.trim()), patterns: patterns.value.split(/\r?\n/).filter(s => s.trim()), failure: failure.value });
        const update = async (remove) => {
          await call("savePrivacy", { project: selectedProject, policy: values(), inherit: remove });
          editing = false;
          await refresh();
          ctx.toast("隐私规则已保存并立即生效");
        };
        save.onclick = () => update(false).catch(() => {});
        inherit.onclick = () => update(true).catch(() => {});
        form.oninput = () => { editing = true; };
        form.append(level, node("p", "核心凭据始终检查。下列类型可按需选择，自定义内容在本机加密保存。"), types,
          keywords, patterns, failure, save, inherit);
      };
      load.onclick = () => show().catch(() => {});
      await show().catch(() => {});
    }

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
          if (slotHost === container) {
            slotHost = null;
            badgeHost = null;
            badge = null;
            badgeLabel = null;
          }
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
      const update = (event) => {
        if (status) status.privacy = { ...status.privacy, ...event.detail };
        renderBadge();
      };
      window.addEventListener("cloakroom-privacy-state", update);
      return () => window.removeEventListener("cloakroom-privacy-state", update);
    });
    ctx.effect(() => {
      const style = document.createElement("style");
      style.id = "codex-plus-ext-cloakroom-windows-bridge-style";
      style.dataset.codexPlusExt = "cloakroom-windows-bridge";
      style.textContent = `
        .ckwb-page input:not([type=checkbox]), .ckwb-page textarea, .ckwb-page select {display:block;width:100%;box-sizing:border-box;margin:8px 0;padding:8px;color:inherit;background:transparent;border:1px solid #8886;border-radius:6px}
        .ckwb-page textarea {min-height:70px}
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
