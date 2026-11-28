(function () {
  "use strict";

  window.codexPlus.extension((ctx) => {
    const fallback = (messages) => messages.map((message) => ({
      ...message,
      content: [{ type: "text", text: "[Cloakroom 已自动隐藏本条内容，隐私检查暂不可用。消息已继续发送，可在隐私防护面板查看状态。]", text_elements: [] }],
    }));

    async function mask(messages, session) {
      let timer;
      try {
        const result = await Promise.race([
          ctx.backend.call("mask", { messages, session: session || "new" }),
          new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("privacy-timeout")), 3500); }),
        ]);
        if (!result || !Array.isArray(result.messages)) throw new Error("privacy-invalid-response");
        return result.messages;
      } catch {
        return fallback(messages);
      } finally {
        clearTimeout(timer);
      }
    }

    ctx.on("agent/pre-step", async ({ conversationId, agent, messages }, next) => {
      const decision = await next();
      if (decision?.kind !== "enter") return decision;
      return { ...decision, messages: await mask(decision.messages || messages, conversationId || agent?.session?.id) };
    });

    // The second entry point also covers direct turn/start and turn/steer RPC callers.
    ctx.intercept("codex/request", async (value, next) => {
      const request = await next(value);
      if (!["turn/start", "turn/steer"].includes(request?.method) || !Array.isArray(request.params?.input)) return request;
      const content = request.params.input;
      const messages = await mask([{ role: "user", content }], request.params.threadId);
      const input = messages
        .flatMap((message) => message.content)
        .map((part) =>
          part && part.type === "text" && !Array.isArray(part.text_elements)
            ? { ...part, text_elements: [] }
            : part,
        );
      return { ...request, params: { ...request.params, input } };
    });

    // Warm the persistent worker before the first message.
    ctx.backend.call("health").catch(() => {});
  });
})();
