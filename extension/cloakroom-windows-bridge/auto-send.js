(function () {
  "use strict";

  window.codexPlus.extension((ctx) => {
    let failure = "send";
    const scopeFailures = new Map();
    const projects = new Map();
    const messageStarts = new Map();
    const isImage = (part) => ["image", "image_url", "input_image", "localImage"].includes(part?.type);
    const warning = "[Cloakroom 隐私检查未完整完成，本条内容可能未脱敏，已按你的设置继续发送。]";
    const hidden = "[Cloakroom 已按你的设置隐藏未检查内容。]";
    const fallback = (messages, policy) => messages.map((message) => ({
      ...message,
      content: policy === "hide"
        ? [...message.content.filter(isImage), { type: "text", text: hidden, text_elements: [] }]
        : [...message.content, { type: "text", text: warning, text_elements: [] }],
    }));

    async function mask(messages, session, project, started) {
      const scope = project ? `project:${project}` : session ? `session:${session}` : "";
      const hasAttachment = messages.some((message) => Array.isArray(message?.content)
        && message.content.some((part) => !isImage(part) && part?.type !== "text" && part?.type !== "input_text"));
      // Codex++ sends the original frame if its middleware exceeds five seconds.
      const deadline = started + (hasAttachment ? 4_500 : 3_500);
      let timer;
      try {
        const remaining = deadline - Date.now();
        if (remaining <= 0) throw new Error("privacy-timeout");
        const result = await Promise.race([
          new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("privacy-timeout")), remaining); }),
          ctx.backend.call("mask", { messages, session: session || "new", project, deadline: deadline - 500 }),
        ]);
        if (!result || !Array.isArray(result.messages)) throw new Error("privacy-invalid-response");
        if (result.privacy) {
          if (scope) {
            if (!scopeFailures.has(scope) && scopeFailures.size >= 200) {
              scopeFailures.delete(scopeFailures.keys().next().value);
            }
            scopeFailures.set(scope, result.privacy.failure);
          } else {
            failure = result.privacy.failure;
          }
          window.dispatchEvent?.(new CustomEvent("cloakroom-privacy-state", { detail: result.privacy }));
        }
        if (result.degraded) ctx.toast(result.privacy?.failure === "hide" ? hidden : warning, { type: "warning" });
        return result.messages;
      } catch {
        const policy = scope ? scopeFailures.get(scope) || "hide" : failure;
        ctx.toast(policy === "hide" ? hidden : warning, { type: "warning" });
        return fallback(messages, policy);
      } finally {
        clearTimeout(timer);
      }
    }

    // Codex++ runs this chain for both composer input and direct turn RPCs. It carries cwd for new threads.
    ctx.intercept("codex/request", async (value, next) => {
      const started = Date.now();
      const request = await next(value);
      if (!["turn/start", "turn/steer"].includes(request?.method) || !Array.isArray(request.params?.input)) return request;
      const content = request.params.input;
      if (content.length && content.every(isImage)) return request;
      // A composer frame may run both start and steer for the same message.
      const id = request.params.clientUserMessageId;
      const first = messageStarts.get(id);
      let batchStarted = started;
      if (typeof id === "string" && id) {
        if (first !== undefined && started - first < 5_000) {
          batchStarted = first;
        } else {
          if (messageStarts.size >= 200) messageStarts.delete(messageStarts.keys().next().value);
          messageStarts.set(id, started);
        }
      }
      const messages = await mask([{ role: "user", content }], request.params.threadId,
        request.params.cwd || projects.get(request.params.threadId), batchStarted);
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
