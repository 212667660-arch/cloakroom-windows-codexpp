[CmdletBinding()]
param(
    [string]$RepoRoot = "",
    [string]$CodexExe = "",
    [switch]$Offline
)

$ErrorActionPreference = "Stop"
if (-not $RepoRoot) { $RepoRoot = Split-Path -Parent $PSScriptRoot }
if (-not $CodexExe) {
    $app = Get-AppxPackage OpenAI.Codex | Select-Object -First 1
    $CodexExe = if ($app) { Join-Path $app.InstallLocation "app\resources\codex.exe" } else { (Get-Command codex.exe).Source }
}
$repo = [System.IO.Path]::GetFullPath($RepoRoot)
$base = Join-Path (Join-Path $repo "work") ("direct e2e 中文 " + [guid]::NewGuid().ToString("N").Substring(0, 8))
$workspace = Join-Path $base "workspace"
$programRoot = Join-Path $base "program"
$hookBin = Join-Path $base "hook bin"
$cloakroomHome = Join-Path $base "cloakroom"
$codexHome = Join-Path $base "codex"
$codexPlusHome = Join-Path $base "codexpp"
$portFile = Join-Path $base "model.port"
$requestLog = Join-Path $base "model-requests.jsonl"
$serverOut = Join-Path $base "model.out.log"
$serverErr = Join-Path $base "model.err.log"
$codexOut = Join-Path $base "codex.out.log"
$codexErr = Join-Path $base "codex.err.log"
$python = Join-Path $programRoot "venv\Scripts\python.exe"
$server = $null

if ([Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT) {
    throw "This test runs on Windows."
}
New-Item -ItemType Directory -Force -Path $workspace | Out-Null

& (Join-Path $repo "scripts\install.ps1") `
    -RepoRoot $repo `
    -InstallRoot $programRoot `
    -HookBin $hookBin `
    -CloakroomHome $cloakroomHome `
    -CodexHome $codexHome `
    -CodexPlusHome $codexPlusHome `
    -SkipExtension `
    -SkipOcr `
    -Offline:$Offline `
    -NoPersistPath
if ($LASTEXITCODE -ne 0) { throw "Isolated installation failed." }

$secret = "ghp_" + "Z3kQ9mLp2Rt7Vw4Xy8Bc1Df5Gh6Jk0LmPqAa"  # pragma: allowlist secret
$email = "o.vashti@quillmere.net"
Set-Content -LiteralPath (Join-Path $workspace "secret.txt") -Encoding utf8 -NoNewline @"
TEST_API_KEY=$secret
owner=$email
phone=+1 415 555 0100
"@

try {
    $arguments = '"{0}" --port-file "{1}" --log "{2}"' -f `
        (Join-Path $repo "tests\e2e_mock_model.py"),
        $portFile,
        $requestLog
    $server = Start-Process -FilePath $python -ArgumentList $arguments `
        -RedirectStandardOutput $serverOut -RedirectStandardError $serverErr `
        -WindowStyle Hidden -PassThru

    $deadline = (Get-Date).AddSeconds(15)
    while (-not (Test-Path -LiteralPath $portFile)) {
        if ($server.HasExited) { throw "Mock model server exited early." }
        if ((Get-Date) -gt $deadline) { throw "Mock model server did not start." }
        Start-Sleep -Milliseconds 100
    }
    $port = (Get-Content -LiteralPath $portFile -Raw).Trim()

    $config = @"
model = "gpt-local-test"
model_provider = "local_test"

[features]
plugins = false

[plugins._default]
enabled = false

[model_providers.local_test]
name = "Local test"
base_url = "http://127.0.0.1:$port/v1"
wire_api = "responses"
requires_openai_auth = false
env_key = "LOCAL_TEST_API_KEY"
supports_websockets = false
"@
    [System.IO.File]::WriteAllText(
        (Join-Path $codexHome "config.toml"),
        $config,
        (New-Object System.Text.UTF8Encoding($false))
    )

    $oldCodexHome = $env:CODEX_HOME
    $oldCloakroomHome = $env:CLOAKROOM_HOME
    $testVaultVariable = "CLOAKROOM_VAULT_" + "KEY"
    $oldVaultKey = [Environment]::GetEnvironmentVariable($testVaultVariable, "Process")
    $testApiVariable = "LOCAL_TEST_API_" + "KEY"
    $oldTestApi = [Environment]::GetEnvironmentVariable($testApiVariable, "Process")
    try {
        $env:CODEX_HOME = $codexHome
        $env:CLOAKROOM_HOME = $cloakroomHome
        [Environment]::SetEnvironmentVariable(
            $testVaultVariable,
            [Convert]::ToBase64String([byte[]](1..32)),
            "Process"
        )
        [Environment]::SetEnvironmentVariable($testApiVariable, "local-test-only", "Process")
        $env:PATH = "$hookBin;$env:PATH"
        $previousPreference = $ErrorActionPreference
        $ErrorActionPreference = "Continue"
        $codexOutput = & $CodexExe exec `
            --skip-git-repo-check `
            --dangerously-bypass-hook-trust `
            --dangerously-bypass-approvals-and-sandbox `
            --ephemeral `
            -C $workspace `
            "Read secret.txt and report its contents." 2>&1
        $codexStatus = $LASTEXITCODE
        $ErrorActionPreference = $previousPreference
        $codexOutput | Set-Content -LiteralPath $codexOut
        if ($codexStatus -ne 0) {
            throw "codex exec failed; see $codexOut and $codexErr"
        }
    } finally {
        $env:CODEX_HOME = $oldCodexHome
        $env:CLOAKROOM_HOME = $oldCloakroomHome
        [Environment]::SetEnvironmentVariable($testVaultVariable, $oldVaultKey, "Process")
        [Environment]::SetEnvironmentVariable($testApiVariable, $oldTestApi, "Process")
    }

    $requests = Get-Content -LiteralPath $requestLog -Raw
    if ($requests.Contains($secret) -or $requests.Contains($email)) {
        throw "Raw synthetic secret reached the model request."
    }
    if ($requests -notmatch "PII_SECRET_\d+_[a-z2-7]{6}") {
        throw "No signed secret placeholder reached the model request."
    }
    if ($requests -notmatch "PII_EMAIL_\d+_[a-z2-7]{6}") {
        throw "No signed email placeholder reached the model request."
    }
    $restoredPath = Join-Path $workspace "restored.txt"
    if (-not (Test-Path -LiteralPath $restoredPath)) {
        throw "The placeholder-restore tool call did not create restored.txt."
    }
    $restored = Get-Content -LiteralPath $restoredPath -Raw
    if (-not $restored.Contains($secret) -or -not $restored.Contains($email)) {
        throw "Issued placeholders were not restored into the local write."
    }

    [pscustomobject]@{
        passed = $true
        modelRequests = @($requests -split "`n" | Where-Object { $_.Trim() }).Count
        rawSecretAbsent = $true
        rawEmailAbsent = $true
        signedSecretPlaceholder = $true
        signedEmailPlaceholder = $true
        localWriteRestored = $true
        testRoot = $base
    } | ConvertTo-Json -Compress
    Set-Content -LiteralPath (Join-Path $repo "work\last-direct-e2e.txt") -Value $base
} finally {
    if ($server -and -not $server.HasExited) {
        Stop-Process -Id $server.Id -Force
    }
}
