# Cloakroom Windows Bridge

在 Windows + Codex++ Direct 中自动脱敏用户输入、附件文字和受支持的工具结果。用户提交原始信息后，扩展在本机改写并继续发送。签名占位符的原值保存在本地加密 Vault。

验证版本为 Cloakroom 1.5.0、Codex++ 2.8.0、Codex CLI 0.171.0-alpha.13.2、Python 3.12.13。证据见 [测试报告](docs/TEST_REPORT.md)。

## 安装与升级

解压后双击 `install.cmd`，或运行以下命令。安装器会在缺少 uv 时下载固定版本，创建 Python 3.12 环境，安装 OCR，备份配置并注册用户级 Hooks 与扩展。

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\install.ps1
```

保护等级默认“最高严格”。基础安装使用规则检测，启用本地 PII 模型使用以下命令，首次需要下载和导出模型。

```powershell
.\scripts\install.ps1 -WithModel
```

已有导出模型可用 `-ModelDirectory` 指定。`-Offline` 使用 uv 缓存和现有 Python，离线模型安装须同时提供模型目录。`-SkipOcr` 跳过 OCR 依赖。重复运行安装器即可升级。

程序位于 `%LOCALAPPDATA%\CloakroomWindows`，扩展位于 `%APPDATA%\Codex++\user_scripts\cloakroom-windows-bridge`，Vault 位于 `%USERPROFILE%\.cloakroom`。

安装后完全退出并重新打开 Codex++。在 Codex 的 `/hooks` 中信任四个 Cloakroom 条目，Hook 内容变化后需要重新确认。Cloakroom 面板显示当前保护等级、生效类型、自定义规则数量、模型、OCR、Vault 和 Hooks 状态。

## 使用行为

- 最高严格保护个人信息、凭据、财务信息、服务器 IP、域名和路径。中等保护检测凭据和用户勾选的信息类型。最低严格默认只检测凭据，保留版本号、源码、SSH 配置、变量引用和正常运维信息。
- 所有等级持续检测核心凭据。可随时切换等级，添加关键词或正则规则。设置中填写项目绝对目录即可单独配置，子目录继承最近一级项目规则。留空编辑全局设置。保存后下次检查立即生效。
- 自定义规则在本机 `privacy.bin` 加密保存。正则支持普通字符、字符组、分支和有限重复，拒绝空匹配、断言、引用及嵌套重复。每类最多 128 条，每条最多 1024 字符。
- 图片和 PDF 在本机提取文字并脱敏，发送转换后的文字。视觉布局和无文字信息会丢失。
- 检查异常时默认按用户选择继续发送并明确提醒可能未脱敏。已完成的核心检查结果会保留。用户也可选择隐藏受影响内容。大型附件和刚启动的 OCR 可能超过检查时限。
- 原生 Hooks 负责工具结果、合法占位符恢复和独立复核，遗漏或安全恢复失败时仍可能拒绝操作。
- 规则模式无法识别任意未标注的人名和地址，本地模型也可能漏检。覆盖范围见 [安全说明](SECURITY.md)。

## 卸载

双击 `uninstall.cmd`，或运行以下命令，随后完全退出并重新打开 Codex++。

```powershell
.\scripts\uninstall.ps1 -RemoveExtension
```

卸载关闭保护、移除本项目 Hooks 并禁用扩展。`-RemoveProgram` 把程序环境移至恢复目录。Vault 保留在本机。

## 检查与故障处理

```powershell
.\.venv\Scripts\python.exe -m pytest cloakroom\tests -q
node tests\test_auto_send.mjs
node tests\test_worker.mjs
node tests\check_desktop_levels.mjs
powershell -NoProfile -ExecutionPolicy Bypass -File tests\run_direct_e2e.ps1 -Offline
powershell -NoProfile -ExecutionPolicy Bypass -File tests\run_install_lifecycle.ps1 -Offline
```

`tests/check_media.py` 使用安装了 OCR 的 Python。`tests/check_desktop_direct.mjs` 需要支持全局 WebSocket 的 Node、运行中的 Codex++ CDP 端口 9229，以及当前扩展已启用。它在本地服务端检查实际模型请求。

消息仅剩隐私检查提示时，在面板查看工作进程、模型和 OCR，等待预热或重跑安装器。未受信任的原生 Hooks 会被 Codex 跳过。

Windows 自动弹出的“此应用无法在你的电脑上运行”尚未定位根因，不能据本次测试认定已经消除。

## 源码与隐私

继续使用用户指定的独立 GitHub 私有仓库。上游来源与许可证见 [UPSTREAM.md](UPSTREAM.md) 和 [源码审计](docs/SOURCE_AUDIT.md)。Cloakroom 的 LICENSE、NOTICE 和版权声明保留。

`.gitignore` 排除本机配置、Vault、凭据、日志、工作目录和安装包。`.env.example` 仅含虚构路径。提交前运行 `scripts/check-sensitive.ps1`，Actions 也执行扫描。开发此仓库时运行 `git config core.hooksPath .githooks` 可启用暂存区提交检查。本账号的仓库 API 返回 Secret Scanning 不可用。
