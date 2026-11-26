# Security

## Design boundary

The security path is:

`Codex++ Direct -> Codex process -> Codex user-level hooks.json -> cloakroom.exe -> local detection/Vault`

Codex++ extension tool pipelines are management helpers, not the security
boundary. CodexPlusPlus logs an extension hook failure and continues, so this
project does not rely on that pipeline to block sensitive data.

## Data that must never enter Git

- API keys, access tokens, refresh tokens, passwords, private keys
- `.env` files with real values
- Codex `auth.json`, `config.toml` account state, or session transcripts
- Cloakroom Vault files, vault keys, handoff data, or real event logs
- Real test records containing personal data

The local installer may edit the current user's Codex hooks and Codex++
extension inventory. It backs up files before changing them. Uninstalling the
bridge removes its own hook entries and leaves Vault/user data intact.

## Current limitations

- Codex requires the user to trust new hook hashes once in `/hooks`.
- Rules mode does not identify arbitrary personal names. Full local-model
  detection requires the model extra and local model download.
- Codex's server-side web search is outside local hooks.
- Long-running Codex commands that return partial output before PostToolUse
  remain a documented Cloakroom limitation.
- Images, PDFs, MCP, failed commands, and write restoration inherit the
  upstream Cloakroom coverage and limits recorded in `docs/SOURCE_AUDIT.md`.
- Codex++ can update its UI internals. Native hooks remain independent of that
  UI, but the management extension must be retested against each Codex++ API.

This is not a compliance certification and not a substitute for Codex's
sandbox, OS permissions, or credential rotation.
