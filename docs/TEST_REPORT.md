# Test report

Date: 2026-11-26

## Target environment

- Windows 11 Chinese edition
- Codex CLI 0.149.0
- Codex desktop 26.1120.6357.0
- Codex++ 1.8.0
- Python 3.12.13 through uv
- Test project path contains Chinese characters and spaces

## Passed

- Windows Codex hook registration and removal: 32 passed, 4 skipped.
- Codex hooks plus shell/PowerShell handling: 86 passed, 6 skipped.
- Injection replay suite: 443 passed, 4 skipped, 10 expected failures.
- Give/report/skipped UI regression subset: 51 passed.
- PTY uninstall: Codex hooks removed; Vault sessions preserved.
- Secret scan: tracked text files pass the reviewed `.secrets.baseline`.
- Codex++ backend status against the live install: executable found, Cloakroom
  1.5.0, four of four hooks, Windows overrides present, rules mode.

## Direct-mode model-input test

`tests/run_direct_e2e.ps1` installed into an isolated path containing Chinese
characters and spaces, started a local Responses API fixture, and ran Codex
0.149 with `--dangerously-bypass-hook-trust`.

The test made three model requests:

1. Codex read a synthetic `.env`-like file.
2. The model received only signed Secret/Email placeholders.
3. A local PowerShell write restored the issued placeholders.

Assertions:

- raw synthetic Secret absent from every model request
- raw synthetic email absent from every model request
- signed Secret placeholder present
- signed email placeholder present
- local write contains the restored synthetic values

The test uses a local fixture, not a real model account. A final live-account
smoke test is still required after the user trusts the installed hook hashes.

## Known failures

The full upstream Windows test run reached 1,534 passing after the staged-index
check was excluded, with seven remaining Git Hook/config-guard failures. Those
tests launch a generated `/bin/sh` hook from Git for Windows while the Python
environment is inside the current Chinese project path; Git Bash reports that
interpreter path as missing. The Codex native Hook path does not use this Git
Hook launcher and its Chinese/space path test passes.

This residual issue affects `cloakroom install git-hook`, not the Codex++
Direct protection path. It is not claimed as fixed.
