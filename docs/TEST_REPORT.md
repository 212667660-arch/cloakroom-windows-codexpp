# 测试报告

测试日期为 2026-11-28，本报告记录当前可复核的结果。

## 环境

Windows 11 中文环境，Python 3.12.13，uv 0.11.12，Cloakroom 1.5.0，Codex++ 2.8.0，Codex CLI 0.171.0-alpha.13.2。隔离目录包含中文与空格。数据全部合成，请求记录保存在 Git 忽略的 `work/`。

## 结果

| 检查 | 结果 |
| --- | --- |
| 完整 Python suite | 1556 passed，132 skipped，10 xfailed，127.96 秒 |
| renderer 自动发送 | 通过，覆盖改写、Direct RPC、元数据、输入副本与故障继续 |
| worker 协议 | 通过，覆盖超时清理、进程重启、非法回复和请求身份 |
| 原生 Direct Hooks | 通过，三个实际模型请求，原 Secret/email 均未出现，签名占位符存在，本地写回恢复 |
| 真实 Codex++ 桌面发送 | 通过，两次本地模型请求，文本与 localImage，原 Secret/email 未出现，普通句子保留 |
| 常驻 worker 媒体 | 通过，预热后文本 28 ms，PDF 145 ms，图片 OCR 1463 ms |
| 安装、升级、卸载 | 通过，两次离线安装，中文空格路径，四 Hooks 无重复，其他 Hooks、设置和 Vault 标记保留，卸载关闭保护 |
| 暂存区扫描 | 通过，工作副本已清除的合成凭据仍在暂存区被检测并拒绝 |
| Git 工具链 od 检查 | 54 passed，2 skipped，实际解码后 Secret 脱敏通过 |

Python skip 包括未安装的可选依赖和平台限定项，10 个 xfail 为上游既有预期失败。媒体检查另用安装了 OCR 的 Python 实际运行。

运行命令和前提见 README。Direct 测试使用真实 Codex 进程和受控 Responses API 服务端，桌面检查使用真实运行中的 Codex++ app-server。断言针对服务端实际请求体。外部商业模型账号及其服务端行为未包含在 fixture 检查中。

## 修复验证

- text part 补全 `text_elements`，保留输入副本与必要元数据，防止 renderer 读取 `.length` 崩溃。
- 已知片段按源区间合并，覆盖十字符至完整值、重复、重叠与空白分隔，保留其他字段与普通文字。
- 多段 Base64 局部解码脱敏，其余编码沿用上游后备检查。
- Windows Vault 锁超时抛错，回归测试启用。
- pytest 隔离 CODEX_HOME 和 HookBin，避免测试启动器覆盖本机文件。
- OCR 初始化加锁并预热，预热后的图片检查低于 3500 ms。
- 卸载先关闭 worker 读取的保护设置，再移除 Hooks。
- 升级和卸载通过本机 Token 认证停止已有服务，错误 Token 返回 403。旧版服务缺少此接口时仍需单独重启。
- 修复完整模式将邮箱占位符、API_KEY 标签和 Secret 占位符合并误报的问题。模型复核前以等长空白遮蔽占位符，仍检测相邻原始值。恢复四个原生 Hooks 后，真实桌面文本与图片请求复测通过。

## 待验收项

完整 Codex++ 退出重启、全部项目切换、外部 MCP、桌面 PDF、长时间流式输出、服务端 Web Search 尚未全部完成端到端验收。无 Python 首次联网安装未在干净 Windows 运行。当前提供源码 ZIP 与脚本安装入口，无签名 MSI。

用户报告的 Windows“此应用无法在你的电脑上运行”未能稳定复现。检查过的 uv、Python 和 Cloakroom 文件为 x64 PE。测试曾存在覆盖真实 HookBin 的风险，已隔离，但尚无证据证明它就是弹窗原因。

## 私有仓库

2026-11-28 确认登录账号为 `212667660-arch`，目标 `cloakroom-windows-codexpp` 为 Private，权限 ADMIN。开启 Secret Scanning/Push Protection 的请求返回 Secret Scanning 不可用。提交扫描与 Actions 继续使用仓库内脚本。

## 本机交付状态

四个原生 Hooks 已恢复，Windows 覆盖正常，保护启用，连接模式 Direct，检测模式 full，模型与 OCR 就绪，Vault 使用系统安全存储。该状态下重新运行桌面测试，两次实际模型请求均通过。普通文本检查约 64 ms，合成 Secret/email 检查约 149 ms，无降级。

原生 Git 检查和暂存区扫描已统一支持显式合成样本注释。回归确认未标注值继续拦截，放在字符串内部的伪造注释不能绕过。
