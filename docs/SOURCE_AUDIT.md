# 源码审计

2026-11-28 复核本机获取的 Cloakroom 1.5.0 和 Codex++ 2.8.0，固定提交见 UPSTREAM.md。

## Cloakroom

| 功能 | 文件与入口 |
| --- | --- |
| Hook 与工具结果 | `cloakroom/src/cloakroom/hook.py` 的 handle()、_encoded_check() |
| 检测器 | engine.py 的 detect()、mask()，rules.py 的 SECRET_RULES/PII_RULES |
| 本地模型 | engine.py、onnx_backend.py |
| Vault 与签名 | vault.py 的 Vault、lookup()、restore()，crypto.py |
| 本地服务 | client.py 的 mask()，daemon.py 的 Handler |
| Codex 适配和安装 | agents.py 的 request()、codex_answer()、install_codex() |
| 异常回复 | hookentry.py 的 closed()、run() |
| Windows 锁与写入 | store.py 的 locked()、write_atomic() |
| 媒体 | media.py 的 pdf_text()，ocr.py 的 _engine()、image_text() |
| 新输入 worker | bridge.py 的 main()、mask_messages() |

上游已有 Windows Vault、PowerShell 启动器与 DLL 目录支持。此前已适配 Windows Codex 注册和 commandWindows。本次修复 Windows 文件锁无锁放行、测试启动器污染、片段尾缀泄漏、占位符名称冲突和输入元数据。

## Codex++ 2.8.0

| 功能 | 上游源码位置 |
| --- | --- |
| 扩展清单与接口 | EXTENSIONS.md |
| 用户目录与生命周期 | crates/codex-plus-core/src/user_scripts.rs 的 UserScriptManager、default_user_scripts_config_dir() |
| RPC 改写 | assets/inject/renderer-inject/91-extension-rpc.js 的 codexPlusRpcProcessTurn()、codexPlusRpcPlanSendRequest() |
| 桌面会话操作 | 91-extension-runtime.js 的 codexPlusSessionsCall() |
| Provider 路由 | 30-service-tier.js 的 applyCodexRemoteSessionProviderOverride() |
| 原生启动与请求 | crates/codex-plus-core/src/launcher.rs |
| Direct 配置 | relay_config.rs 与 settings 中的 RelayMode |
| Gateway 工具流水线 | extension_gateway.rs、extension_hooks.rs |

输入链路为 renderer 的 codex/request，经 backend 的 mask 调用本机 cloakroom.bridge，再由原 app-server 发送改写请求。该入口使用 cwd 或会话目录选择等级。agent/pre-step 缺少项目目录，因此不再在该入口提前改写。原生 UserPromptSubmit 只能接受或拒绝，扩展负责输入自动改写。

RPC 中间件默认五秒超时，熔断时会放行。renderer 在 3500 ms 按用户选择返回原内容加提醒或隐藏文字，backend 在 3000 ms 清理超时 worker。本地规则预检先完成，后续模型检查预算为两秒，超时尽量保留预检结果。仍依赖扩展正常加载。

privacy.py 以加密文件保存三个等级和项目规则，按最长父目录继承。backend 缓存显式会话目录，查询结果必须与请求的会话 ID 一致。原生 Hook 另写入加密会话目录记录。上游文档提供 codex/exchange，但本机 Direct 路径未观察到该回调，不能只依赖它获取新会话目录。

文件与命令结果走原生 PostToolUse，恢复走 PreToolUse。Direct 保留。真实桌面 fixture 已核验 turn/start 文本、localImage、三个等级的首次和后续发送，适配器测试覆盖 turn/steer。升级 Codex 或 Codex++ 后应重新验证。
