# Windows 自动脱敏开发计划

2026-11-27

用户已授权自主开发，继续使用现有 GitHub 私有仓库。

## 已确认的需求

用户提交原始信息后自动脱敏并继续发送。支持 Windows 与 Codex++ Direct，使用本地加密 Vault 保存真实值。用户无需编辑脱敏文本后重新发送。

## 源码确认的方案

Codex++ 2.8.0 的 `codex/request` 在输入框和直接 RPC 两条路径均执行，并携带新建会话的 cwd。原生 `UserPromptSubmit` 仅提供接受或拒绝，保留作独立复核。工具结果继续使用原生 `PostToolUse`，恢复继续使用 `PreToolUse`。Cloakroom 1.5.0 的检测器、加密 Vault、签名占位符、媒体解析和 Windows 适配沿用。

扩展后台启动常驻本机 Python 工作进程。文本经现有检测器处理，附件经本地文字提取与 OCR 后处理。三级保护策略统一作用于输入和工具路径。故障时依照用户选择继续发送并提醒，或隐藏受影响内容。原生 Hook 发现真实凭据遗漏时执行独立复核。

Codex++ 中间件具有五秒超时放行和熔断行为。扩展主动设置更短回退期限，原生 Hook 提供独立复核。原生工具路径之外的请求必须逐项验证，测试报告注明实际覆盖。

## 执行清单

- [x] 获取并审查两个项目当前源码，核对实际版本和已有 Windows 实现。
- [x] 增加工作进程、输入自动脱敏、附件转换及故障安全回退，并补充回归测试。
- [x] 修复 Windows Vault 并发锁，验证签名占位符和恢复行为。
- [x] 接入 Codex++ 原生界面，提供状态、开关、日志、诊断和脱敏报告。
- [x] 更新全局安装、升级、卸载与便携包，验证中文和空格路径。
- [x] 使用真实 Codex 进程与可控测试服务器检查模型请求，核验 Direct 和实际扩展运行。
- [x] 扫描提交与历史，提交并推送私有仓库，核对可见性。

## 可运行检查

`\.venv\Scripts\python.exe -m pytest cloakroom/tests/test_windows_bridge.py -q`

`node tests/test_auto_send.mjs`

`powershell -NoProfile -ExecutionPolicy Bypass -File tests/run_direct_e2e.ps1`

所有测试使用虚构数据和隔离配置目录。

本轮已完成上列实现与受控链路验证。尚未覆盖的完整退出重启、全部外部 MCP、长时间输出和服务端 Web Search 详见 TEST_REPORT.md，不能据此宣称所有场景全部验收。
