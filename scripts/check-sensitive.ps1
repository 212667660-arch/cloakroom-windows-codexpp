[CmdletBinding()]
param()

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$baseline = Join-Path $root ".secrets.baseline"
$uv = Get-Command uv.exe -ErrorAction SilentlyContinue
if (-not $uv) { throw "uv is required." }
if (-not (Test-Path -LiteralPath $baseline)) { throw "Missing .secrets.baseline" }

Push-Location $root
try {
    $files = git ls-files | Where-Object {
        $_ -ne ".secrets.baseline" -and
        $_ -notmatch '^(cloakroom/(bench|docs|assets|demo|tests)/)' -and
        $_ -notmatch '^cloakroom/(CHANGELOG\.md|docs-LIMITS\.md)$' -and
        $_ -notmatch '^cloakroom/src/cloakroom/(engine|learn|safe|rules)\.py$' -and
        $_ -match '\.(py|ps1|js|mjs|json|jsonl|md|toml|ya?ml|txt|csv|html|css|sh|yml)$' -and
        (Test-Path -LiteralPath $_)
    }
    if (-not $files) { throw "No tracked files to scan." }
    & $uv.Source tool run --from detect-secrets detect-secrets-hook --baseline $baseline @files
    if ($LASTEXITCODE -ne 0) {
        throw "Sensitive-data scan found a value not reviewed in .secrets.baseline."
    }
} finally {
    Pop-Location
}
