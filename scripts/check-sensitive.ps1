[CmdletBinding()]
param([switch]$Staged)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$baseline = Join-Path $root ".secrets.baseline"
$scanBaseline = $baseline
$uv = Get-Command uv.exe -ErrorAction SilentlyContinue
if (-not $uv) { throw "uv is required." }
if (-not (Test-Path -LiteralPath $baseline)) { throw "Missing .secrets.baseline" }

Push-Location $root
$snapshot = $null
try {
    $paths = if ($Staged) { git ls-files --cached } else { git ls-files --cached --others --exclude-standard }
    $files = @($paths | Sort-Object -Unique | Where-Object {
        $_ -ne ".secrets.baseline" -and
        $_ -notmatch '^(cloakroom/(bench|docs|assets|demo|tests)/)' -and
        $_ -notmatch '^cloakroom/(CHANGELOG\.md|docs-LIMITS\.md)$' -and
        $_ -notmatch '^cloakroom/src/cloakroom/(engine|learn|safe|rules)\.py$' -and
        ($_ -match '\.(py|ps1|js|mjs|json|jsonl|md|toml|ya?ml|txt|csv|html|css|sh|cmd|yml)$' -or $_ -eq '.env.example') -and
        ($Staged -or (Test-Path -LiteralPath $_))
    })
    if (-not $files) { throw "No source files to scan." }
    if ($Staged) {
        $snapshot = Join-Path ([IO.Path]::GetTempPath()) ("cloakroom-index-" + [guid]::NewGuid().ToString("N"))
        New-Item -ItemType Directory -Path $snapshot | Out-Null
        git checkout-index "--prefix=$($snapshot.Replace('\', '/'))/" -- .secrets.baseline @files
        if ($LASTEXITCODE -ne 0) { throw "Exporting staged source failed." }
        Set-Location -LiteralPath $snapshot
        git init --quiet
        git add .secrets.baseline
        $scanBaseline = Join-Path $snapshot '.secrets.baseline'
    }
    & $uv.Source tool run --from detect-secrets detect-secrets-hook --baseline $scanBaseline @files
    if ($LASTEXITCODE -ne 0) {
        throw "Sensitive-data scan found a value not reviewed in .secrets.baseline."
    }
} finally {
    Pop-Location
    if ($snapshot) {
        $resolved = [IO.Path]::GetFullPath($snapshot)
        $tempRoot = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\') + '\'
        if (-not $resolved.StartsWith($tempRoot, [StringComparison]::OrdinalIgnoreCase)) { throw "Invalid scan snapshot path." }
        Remove-Item -LiteralPath $resolved -Recurse -Force
    }
}
