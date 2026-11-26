# Source audit

## Cloakroom

The retrieved source is Cloakroom 1.5.0 at
`21c1631d4ff7fb4d38938e0b447bbf26c2b3d50c`.

| Concern | Source |
| --- | --- |
| Detection entry | `cloakroom/src/cloakroom/hook.py`, `handle()` |
| Secret and PII rules | `cloakroom/src/cloakroom/rules.py`, `engine.py` |
| Local model | `cloakroom/src/cloakroom/engine.py`, `onnx_backend.py` |
| Encrypted vault | `cloakroom/src/cloakroom/vault.py`, `crypto.py` |
| Signed placeholders | `cloakroom/src/cloakroom/vault.py`, `PLACEHOLDER`, `_tag()`, `lookup()` |
| Codex hook adapter | `cloakroom/src/cloakroom/agents.py`, `request()`, `codex_answer()` |
| Hook installer | `cloakroom/src/cloakroom/agents.py`, `install_codex()`, `_strip()` |
| Fail closed on hook failure | `cloakroom/src/cloakroom/hookentry.py`, `closed()`, `run()` |
| Windows launcher | `cloakroom/plugin/scripts/hook.ps1` |
| Known Codex limits | `cloakroom/docs-LIMITS.md`, section `Codex` |

Upstream already includes Windows-specific vault, file locking, BOM handling,
and PowerShell launcher work. The observed blockers were the explicit refusal
in `agents.install()` and Codex registration using a POSIX fallback. The port
adds `commandWindows` to every registered handler, keeps a pre-install backup,
and allows the Codex installer on Windows. Gemini and Cursor remain blocked.

## CodexPlusPlus

The researched source is `7b413c0ecdbc12fbec25459495d3ccf6e9ea8878`.
The installed test host is Codex++ 1.8.0.

| Concern | Source |
| --- | --- |
| Extension manifest and API | `EXTENSIONS.md` |
| Windows extension directory | `crates/codex-plus-core/src/user_scripts.rs`, `default_user_scripts_config_dir()` |
| Extension manager lifecycle | `crates/codex-plus-core/src/user_scripts.rs`, `UserScriptManager` |
| Tool pipeline | `crates/codex-plus-core/src/extension_gateway.rs` and `extension_hooks.rs` |
| Direct mode profile | `crates/codex-plus-core/src/relay_config.rs`, `RelayMode` |
| Codex launch | `crates/codex-plus-core/src/launcher.rs` |
| Persistent extension backend | `EXTENSIONS.md`, section `常驻后台` |

`preExecute` and `execute` are dispatched through Codex `PreToolUse` hooks.
`postExecute` and executed-result substitution run on the gateway request side.
The dispatch path logs extension-hook errors and continues. Consequently the
bridge uses native Codex hooks for enforcement and the extension backend only
for status, diagnostics, and fixed install/uninstall commands.

## Runtime evidence

Observed on the target machine before installation:

- Windows 11 Chinese edition
- Codex CLI 0.149.0
- Codex desktop 26.1120.6357.0
- Codex++ 1.8.0 at `E:\Codex++\codex-plus-plus.exe`
- uv 0.11.12
- existing Codex++ user scripts were present and must be preserved
- no existing `~/.codex/hooks.json` was found

The current OpenAI Hooks documentation supports `commandWindows`, a Windows-only
command override. The source now emits that field for all four Codex events.
