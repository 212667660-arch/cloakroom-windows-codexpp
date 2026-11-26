# Cloakroom Windows Bridge

Private Windows integration for Cloakroom and Codex++ Direct.

The working security path is:

`Codex++ Direct -> Codex user-level hooks -> Cloakroom -> local mask/Vault/restore`

The Codex++ extension manages status and fixed install/uninstall actions. It
does not sit in the sensitive-data path and is not treated as a security
boundary.

## Install

Prerequisites: Windows 10/11, uv, Codex desktop, and Codex++ 1.8.0 or a
compatible extension API.

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\install.ps1
```

This installs a Python 3.12 environment under
`%LOCALAPPDATA%\CloakroomWindows`, registers four user-level Codex hooks, and
installs the extension under `%APPDATA%\Codex++\user_scripts`.

Rules mode is the default MVP because it starts immediately and does not
download a model. To install the local-model dependencies:

```powershell
.\scripts\install.ps1 -WithModel
```

Restart Codex once, run `/hooks`, and trust all four Cloakroom entries. Codex
skips untrusted hooks.

## Uninstall

```powershell
.\scripts\uninstall.ps1
```

This removes only the bridge's hook entries and disables the extension. Vault
and user data stay intact. Use `-RemoveExtension` or `-RemoveProgram` to move
those pieces to timestamped recovery folders.

## Project status

- Implemented: Windows `commandWindows` registration, backup, idempotent install,
  uninstall, rules/full mode selection, Codex++ management UI.
- Verified locally: Windows command generation, fail-closed exit code, merge
  with existing hooks, idempotent reinstall, backup and surgical uninstall.
- Not yet verified: a real Direct-mode model round trip after trusting hooks.
- Not yet complete for release: full model packaging, signed installer, complete
  end-to-end leakage suite, and every upstream Cloakroom edge case.

See `docs/SOURCE_AUDIT.md`, `SECURITY.md`, and `cloakroom/docs-LIMITS.md`.
