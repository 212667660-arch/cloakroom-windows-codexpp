(function () {
  "use strict";

  window.codexPlus.extension((ctx) => {
    let failure = "send";
    const projectFailures = new Map();
    const projects = new Map();
    const warning = "[Cloakroom 隐私检查未完整完成，本条内容可能未脱敏，已按你的设置继续发送。]";
    const fallback = (messages, project) => messages.map((message) => ({
      ...message,
      content: (projectFailures.get(project) || failure) === "hide"
        ? [{ type: "text", text: "[Cloakroom 已按你的设置隐藏未检查内容。]", text_elements: [] }]
        : [...message.content, { type: "text", text: warning, text_elements: [] }],
    }));

    async function mask(messages, session, project) {
      const hasAttachment = messages.some((message) => Array.isArray(message?.content)
        && message.content.some((part) => part?.type !== "text" && part?.type !== "input_text"));
      const timeout = hasAttachment ? 38_000 : 3_500;
      let timer;
      try {
        const result = await Promise.race([
          ctx.backend.call("mask", { messages, session: session || "new", project }),
          new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("privacy-timeout")), timeout); }),
        ]);
        if (!result || !Array.isArray(result.messages)) throw new Error("privacy-invalid-response");
        if (result.privacy) {
          if (project) {
            if (!projectFailures.has(project) && projectFailures.size >= 200) {
              projectFailures.delete(projectFailures.keys().next().value);
            }
            projectFailures.set(project, result.privacy.failure);
          } else {
            failure = result.privacy.failure;
          }
          window.dispatchEvent?.(new CustomEvent("cloakroom-privacy-state", { detail: result.privacy }));
        }
        if (result.degraded) ctx.toast(warning, { type: "warning" });
        return result.messages;
      } catch {
        ctx.toast(warning, { type: "warning" });
        return fallback(messages, project);
      } finally {
        clearTimeout(timer);
      }
    }

    // Codex++ runs this chain for both composer input and direct turn RPCs. It carries cwd for new threads.
    ctx.intercept("codex/request", async (value, next) => {
      const request = await next(value);
      if (!["turn/start", "turn/steer"].includes(request?.method) || !Array.isArray(request.params?.input)) return request;
      const content = request.params.input;
      const messages = await mask([{ role: "user", content }], request.params.threadId,
        request.params.cwd || projects.get(request.params.threadId));
      const input = messages
        .flatMap((message) => message.content)
        .map((part) =>
          part && part.type === "text" && !Array.isArray(part.text_elements)
            ? { ...part, text_elements: [] }
            : part,
        );
      return { ...request, params: { ...request.params, input } };
    });

    ctx.intercept("codex/exchange", (exchange, next) => next({
      ...exchange,
      send: async () => {
        const result = await exchange.send();
        if (["thread/start", "thread/resume", "thread/fork"].includes(exchange.method)) {
          const thread = result?.thread;
          const cwd = thread?.cwd || exchange.params?.cwd;
          if (thread?.id && cwd) {
            if (projects.size >= 200) projects.delete(projects.keys().next().value);
            projects.set(thread.id, cwd);
          }
        }
        return result;
      },
    }));

    // Warm the persistent worker before the first message.
    ctx.backend.call("health").then((value) => { failure = value?.privacy?.failure || "send"; }).catch(() => {});
  });
})();
