[CmdletBinding()]
param(
    [string]$RepoRoot = "",
    [string]$InstallRoot = (Join-Path $env:LOCALAPPDATA "CloakroomWindows"),
    [string]$HookBin = (Join-Path $env:USERPROFILE ".local\bin"),
    [string]$CloakroomHome = $(if ($env:CLOAKROOM_HOME) { $env:CLOAKROOM_HOME } else { Join-Path $env:USERPROFILE ".cloakroom" }),
    [string]$CodexHome = $(if ($env:CODEX_HOME) { $env:CODEX_HOME } else { Join-Path $env:USERPROFILE ".codex" }),
    [string]$CodexPlusHome = (Join-Path $env:APPDATA "Codex++"),
    [switch]$WithModel,
    [string]$ModelDirectory = "",
    [switch]$SkipOcr,
    [string]$CodexExe = "",
    [string]$CodexPlusExe = "E:\Codex++\codex-plus-plus.exe",
    [switch]$SkipHooks,
    [switch]$SkipExtension,
    [switch]$Offline,
    [switch]$NoPersistPath
)

$ErrorActionPreference = "Stop"
if (-not $RepoRoot) { $RepoRoot = Split-Path -Parent $PSScriptRoot }
$repo = [System.IO.Path]::GetFullPath($RepoRoot)
$install = [System.IO.Path]::GetFullPath($InstallRoot)
$extensionSource = Join-Path $repo "extension\cloakroom-windows-bridge"
$cloakroomSource = Join-Path $repo "cloakroom"
$venv = Join-Path $install "venv"
$cloakroomExe = Join-Path $venv "Scripts\cloakroom.exe"
$uv = Get-Command uv.exe -ErrorAction SilentlyContinue

if ([Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT) {
    throw "This installer is for Windows."
}
if (-not $uv) {
    $uvPath = Join-Path $env:USERPROFILE ".local\bin\uv.exe"
    if (-not (Test-Path -LiteralPath $uvPath)) {
        if ($Offline) { throw "Offline installation requires uv to be installed first." }
        New-Item -ItemType Directory -Force -Path $install | Out-Null
        $archive = Join-Path $install "uv.zip"
        $release = "https://github.com/astral-sh/uv/releases/download/0.11.12/uv-x86_64-pc-windows-msvc.zip"
        Invoke-WebRequest -UseBasicParsing -Uri $release -OutFile $archive
        $checksum = (Invoke-WebRequest -UseBasicParsing -Uri "$release.sha256").Content
        if ($checksum -is [byte[]]) { $checksum = [Text.Encoding]::UTF8.GetString($checksum) }
        if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash -ne ($checksum.Trim() -split '\s+')[0]) {
            throw "uv archive checksum mismatch."
        }
        Expand-Archive -LiteralPath $archive -DestinationPath (Join-Path $install "uv") -Force
        $uvPath = Join-Path $install "uv\uv.exe"
    }
    $uv = Get-Item -LiteralPath $uvPath
}
$uvExe = if ($uv.Source) { $uv.Source } else { $uv.FullName }
if (-not (Test-Path -LiteralPath (Join-Path $cloakroomSource "pyproject.toml"))) {
    throw "Cloakroom source was not found under $cloakroomSource"
}

New-Item -ItemType Directory -Force -Path $install | Out-Null
if (-not (Test-Path -LiteralPath (Join-Path $venv "Scripts\python.exe"))) {
    $venvArgs = @("venv", "--python", "3.12", $venv)
    if ($Offline) { $venvArgs += "--offline" }
    & $uvExe @venvArgs
    if ($LASTEXITCODE -ne 0) { throw "Creating the Python environment failed." }
}

$extras = @()
if ($WithModel) { $extras += "model" }
if (-not $SkipOcr) { $extras += "ocr" }
$packageSpec = if ($extras.Count) { "$cloakroomSource[$($extras -join ',')]" } else { $cloakroomSource }
$python = Join-Path $venv "Scripts\python.exe"
$installArgs = @("pip", "install", "--python", $python, "--link-mode=copy", "--reinstall-package", "cloakroom")
if ($Offline) { $installArgs += "--offline" }
& $uvExe @installArgs $packageSpec
if ($LASTEXITCODE -ne 0) { throw "Installing Cloakroom failed." }

$cloakroomHome = [System.IO.Path]::GetFullPath($CloakroomHome)
New-Item -ItemType Directory -Force -Path $cloakroomHome | Out-Null
$configPath = Join-Path $cloakroomHome "config.json"
$config = if (Test-Path -LiteralPath $configPath) {
    $backupDir = Join-Path $install "backups"
    New-Item -ItemType Directory -Force -Path $backupDir | Out-Null
    Copy-Item -LiteralPath $configPath -Destination (Join-Path $backupDir ("config-" + (Get-Date -Format yyyyMMdd-HHmmssfff) + ".json"))
    Get-Content -LiteralPath $configPath -Raw | ConvertFrom-Json
} else {
    [pscustomobject]@{}
}
if (-not $config.PSObject.Properties["strict_detection"]) {
    $config | Add-Member -NotePropertyName "strict_detection" -NotePropertyValue $false
}
if (-not $SkipHooks) {
    if (-not $config.PSObject.Properties["protections"]) {
        $config | Add-Member -NotePropertyName "protections" -NotePropertyValue ([pscustomobject]@{})
    }
    $config.protections | Add-Member -NotePropertyName "enabled" -NotePropertyValue $true -Force
}
if ($WithModel -or -not $config.PSObject.Properties["mode"]) {
    $mode = if ($WithModel) { "full" } else { "rules" }
    if ($config.PSObject.Properties["mode"]) {
        $config.mode = $mode
    } else {
        $config | Add-Member -NotePropertyName "mode" -NotePropertyValue $mode
    }
}
$configTemp = "$configPath.installer-tmp"
[System.IO.File]::WriteAllText(
    $configTemp,
    ($config | ConvertTo-Json -Depth 20),
    (New-Object System.Text.UTF8Encoding($false))
)
Move-Item -LiteralPath $configTemp -Destination $configPath -Force

$previousHome = $env:CLOAKROOM_HOME
try {
    $env:CLOAKROOM_HOME = $cloakroomHome
    $env:PYTHONUTF8 = "1"
    & $python -c "from cloakroom import client; client.stop_background()"
    if ($LASTEXITCODE -ne 0) { throw "Stopping the previous Cloakroom service failed." }
    if ($WithModel) {
        $modelTarget = Join-Path $cloakroomHome "onnx\d25c16f2e57e"
        if ($ModelDirectory) {
            foreach ($file in @("model-fp32.onnx", "model-fp32.onnx.data", "tokenizer.json", "decoder.json")) {
                if (-not (Test-Path -LiteralPath (Join-Path $ModelDirectory $file))) { throw "Incomplete model directory." }
            }
            New-Item -ItemType Directory -Force -Path $modelTarget | Out-Null
            foreach ($file in @("model-fp32.onnx", "model-fp32.onnx.data", "tokenizer.json", "decoder.json")) {
                $source = [IO.Path]::GetFullPath((Join-Path $ModelDirectory $file))
                $target = [IO.Path]::GetFullPath((Join-Path $modelTarget $file))
                $same = (Test-Path -LiteralPath $target) -and ((Get-FileHash -LiteralPath $source).Hash -eq (Get-FileHash -LiteralPath $target).Hash)
                if ($source -ne $target -and -not $same) { Copy-Item -LiteralPath $source -Destination $target -Force }
            }
        } elseif (-not (Test-Path -LiteralPath (Join-Path $modelTarget "model-fp32.onnx.data"))) {
            if ($Offline) { throw "Offline model installation requires -ModelDirectory with exported model files." }
            $exportArgs = @("pip", "install", "--python", $python, "--link-mode=copy")
            if ($Offline) { $exportArgs += "--offline" }
            & $uvExe @exportArgs "$cloakroomSource[torch]"
            if ($LASTEXITCODE -ne 0) { throw "Installing model export dependencies failed." }
            & $cloakroomExe export-onnx
            if ($LASTEXITCODE -ne 0) { throw "Local model export failed." }
        }
    }
    & $python -c "from cloakroom import crypto; assert crypto.decrypt(crypto.encrypt(b'installation-self-check')) == b'installation-self-check'; print('Vault self-check OK (' + crypto.KEY_SOURCE + ')')"
    if ($LASTEXITCODE -ne 0) { throw "Vault initialization failed." }
    if ($config.mode -eq "full") {
        & $python -c "from cloakroom import client; client.start_background()"
        # The first call starts the detached service. Wait for a real model response.
        & $python -c "from cloakroom import client; r=client.mask('Contact install-check@quillmere.net', 'installation'); assert 'install-check@quillmere.net' not in r['text']; print('Local model self-check OK')"
        if ($LASTEXITCODE -ne 0) { throw "Local model self-check failed." }
    }
} finally { $env:CLOAKROOM_HOME = $previousHome }

if (-not $CodexExe) {
    $app = Get-AppxPackage OpenAI.Codex | Select-Object -First 1
    if ($app) { $CodexExe = Join-Path $app.InstallLocation "app\resources\codex.exe" }
    if (-not $CodexExe -or -not (Test-Path -LiteralPath $CodexExe)) {
        $command = Get-Command codex.exe -ErrorAction SilentlyContinue
        if ($command) { $CodexExe = $command.Source }
    }
}
$codexVersion = if ($CodexExe -and (Test-Path -LiteralPath $CodexExe)) { (& $CodexExe --version | Out-String).Trim() } else { "unknown" }
$codexppVersion = if (Test-Path -LiteralPath $CodexPlusExe) { (Get-Item -LiteralPath $CodexPlusExe).VersionInfo.ProductVersion } else { "unknown" }

if (-not $SkipHooks) {
    $hookBinFull = [System.IO.Path]::GetFullPath($HookBin)
    $oldCloakroomHome = $env:CLOAKROOM_HOME
    $oldCodexHome = $env:CODEX_HOME
    $oldHookBin = $env:CLOAKROOM_HOOK_BIN
    try {
        $env:CLOAKROOM_HOME = $cloakroomHome
        $env:CODEX_HOME = [System.IO.Path]::GetFullPath($CodexHome)
        $env:CLOAKROOM_HOOK_BIN = $hookBinFull
        $env:PATH = "$($env:CLOAKROOM_HOOK_BIN);$env:PATH"
        & $cloakroomExe install codex
        if ($LASTEXITCODE -ne 0) { throw "Registering Codex hooks failed." }
    } finally {
        $env:CLOAKROOM_HOME = $oldCloakroomHome
        $env:CODEX_HOME = $oldCodexHome
        $env:CLOAKROOM_HOOK_BIN = $oldHookBin
    }

    if (-not $NoPersistPath) {
        $userPath = [Environment]::GetEnvironmentVariable("Path", "User")
        $pathParts = @($userPath -split ";" | Where-Object { $_ })
        if ($pathParts -notcontains $hookBinFull) {
            $joined = (@($hookBinFull) + $pathParts) -join ";"
            [Environment]::SetEnvironmentVariable("Path", $joined, "User")
        }
    }
}

if (-not $SkipExtension) {
    $userScripts = Join-Path $CodexPlusHome "user_scripts"
    $extensionTarget = Join-Path $userScripts "cloakroom-windows-bridge"
    New-Item -ItemType Directory -Force -Path $userScripts | Out-Null
    if (Test-Path -LiteralPath $extensionTarget) {
        $backupRoot = Join-Path $CodexPlusHome "cloakroom-backups"
        New-Item -ItemType Directory -Force -Path $backupRoot | Out-Null
        $backup = Join-Path $backupRoot ("extension-" + (Get-Date -Format yyyyMMdd-HHmmssfff))
        Move-Item -LiteralPath $extensionTarget -Destination $backup
    }
    Copy-Item -LiteralPath $extensionSource -Destination $extensionTarget -Recurse
    $metadata = [ordered]@{
        python = $python; executable = $cloakroomExe; cloakroomHome = $cloakroomHome
        codexHome = [IO.Path]::GetFullPath($CodexHome); hookBin = [IO.Path]::GetFullPath($HookBin)
        codexVersion = $codexVersion; codexppVersion = $codexppVersion; version = "1.5.0"
    }
    [IO.File]::WriteAllText((Join-Path $extensionTarget "installation.json"), ($metadata | ConvertTo-Json), (New-Object Text.UTF8Encoding($false)))

    $inventoryPath = Join-Path $CodexPlusHome "user_scripts.json"
    if (Test-Path -LiteralPath $inventoryPath) {
        $inventoryBackup = "$inventoryPath.cloakroom-backup"
        if (-not (Test-Path -LiteralPath $inventoryBackup)) {
            Copy-Item -LiteralPath $inventoryPath -Destination $inventoryBackup
        }
        $inventory = Get-Content -LiteralPath $inventoryPath -Raw | ConvertFrom-Json
    } else {
        $inventory = [pscustomobject]@{ enabled = $true; scripts = [pscustomobject]@{}; market = [pscustomobject]@{} }
    }
    if (-not $inventory.PSObject.Properties["scripts"]) {
        $inventory | Add-Member -NotePropertyName "scripts" -NotePropertyValue ([pscustomobject]@{})
    }
    $key = "user:cloakroom-windows-bridge"
    if ($inventory.scripts.PSObject.Properties[$key]) {
        $inventory.scripts.PSObject.Properties[$key].Value = $true
    } else {
        $inventory.scripts | Add-Member -NotePropertyName $key -NotePropertyValue $true
    }
    $inventoryTemp = "$inventoryPath.installer-tmp"
    [System.IO.File]::WriteAllText(
        $inventoryTemp,
        ($inventory | ConvertTo-Json -Depth 30),
        (New-Object System.Text.UTF8Encoding($false))
    )
    Move-Item -LiteralPath $inventoryTemp -Destination $inventoryPath -Force
}

Write-Host ""
Write-Host "Cloakroom Windows Bridge installed." -ForegroundColor Green
Write-Host "  Cloakroom: $cloakroomExe"
Write-Host "  Codex home: $CodexHome"
Write-Host "  Detection: $($config.mode)"
Write-Host ""
Write-Host "If Codex++ is already running, fully exit and reopen it once."
Write-Host "Restart Codex once, then open /hooks and trust all four Cloakroom entries."
Write-Host "Open Codex++ -> Extensions -> Cloakroom Windows Bridge for status and diagnostics."
