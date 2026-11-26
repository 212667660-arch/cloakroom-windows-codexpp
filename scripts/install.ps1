[CmdletBinding()]
param(
    [string]$RepoRoot = (Split-Path -Parent $PSScriptRoot),
    [string]$InstallRoot = (Join-Path $env:LOCALAPPDATA "CloakroomWindows"),
    [string]$HookBin = (Join-Path $env:USERPROFILE ".local\bin"),
    [string]$CloakroomHome = $(if ($env:CLOAKROOM_HOME) { $env:CLOAKROOM_HOME } else { Join-Path $env:USERPROFILE ".cloakroom" }),
    [string]$CodexHome = $(if ($env:CODEX_HOME) { $env:CODEX_HOME } else { Join-Path $env:USERPROFILE ".codex" }),
    [string]$CodexPlusHome = (Join-Path $env:APPDATA "Codex++"),
    [switch]$WithModel,
    [switch]$SkipHooks,
    [switch]$SkipExtension,
    [switch]$NoPersistPath
)

$ErrorActionPreference = "Stop"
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
    throw "uv is required. Install it with: winget install --id astral-sh.uv -e"
}
if (-not (Test-Path -LiteralPath (Join-Path $cloakroomSource "pyproject.toml"))) {
    throw "Cloakroom source was not found under $cloakroomSource"
}

New-Item -ItemType Directory -Force -Path $install | Out-Null
if (-not (Test-Path -LiteralPath (Join-Path $venv "Scripts\python.exe"))) {
    & $uv.Source venv --python 3.12 $venv
    if ($LASTEXITCODE -ne 0) { throw "Creating the Python environment failed." }
}

$packageSpec = if ($WithModel) { "$cloakroomSource[model]" } else { $cloakroomSource }
& $uv.Source pip install --python (Join-Path $venv "Scripts\python.exe") --link-mode=copy $packageSpec
if ($LASTEXITCODE -ne 0) { throw "Installing Cloakroom failed." }

$cloakroomHome = [System.IO.Path]::GetFullPath($CloakroomHome)
New-Item -ItemType Directory -Force -Path $cloakroomHome | Out-Null
$configPath = Join-Path $cloakroomHome "config.json"
$config = if (Test-Path -LiteralPath $configPath) {
    Get-Content -LiteralPath $configPath -Raw | ConvertFrom-Json
} else {
    [pscustomobject]@{}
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
        $backup = "$extensionTarget.backup-$(Get-Date -Format yyyyMMdd-HHmmss)"
        Move-Item -LiteralPath $extensionTarget -Destination $backup
    }
    Copy-Item -LiteralPath $extensionSource -Destination $extensionTarget -Recurse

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
Write-Host "  Detection: $(if ($WithModel) { 'full' } else { 'rules' })"
Write-Host ""
Write-Host "If Codex++ is already running, fully exit and reopen it once."
Write-Host "Restart Codex once, then open /hooks and trust all four Cloakroom entries."
Write-Host "Open Codex++ -> Extensions -> Cloakroom Windows Bridge for status and diagnostics."
