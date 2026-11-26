[CmdletBinding()]
param(
    [string]$InstallRoot = (Join-Path $env:LOCALAPPDATA "CloakroomWindows"),
    [string]$CloakroomHome = $(if ($env:CLOAKROOM_HOME) { $env:CLOAKROOM_HOME } else { Join-Path $env:USERPROFILE ".cloakroom" }),
    [string]$CodexHome = $(if ($env:CODEX_HOME) { $env:CODEX_HOME } else { Join-Path $env:USERPROFILE ".codex" }),
    [string]$CodexPlusHome = (Join-Path $env:APPDATA "Codex++"),
    [switch]$RemoveExtension,
    [switch]$RemoveProgram
)

$ErrorActionPreference = "Stop"
$install = [System.IO.Path]::GetFullPath($InstallRoot)
$cloakroomExe = Join-Path $install "venv\Scripts\cloakroom.exe"

if (Test-Path -LiteralPath $cloakroomExe) {
    $oldCloakroomHome = $env:CLOAKROOM_HOME
    $oldCodexHome = $env:CODEX_HOME
    try {
        $env:CLOAKROOM_HOME = [System.IO.Path]::GetFullPath($CloakroomHome)
        $env:CODEX_HOME = [System.IO.Path]::GetFullPath($CodexHome)
        & $cloakroomExe uninstall codex
        if ($LASTEXITCODE -ne 0) { throw "Removing Codex hooks failed." }
    } finally {
        $env:CLOAKROOM_HOME = $oldCloakroomHome
        $env:CODEX_HOME = $oldCodexHome
    }
}

$inventoryPath = Join-Path $CodexPlusHome "user_scripts.json"
if (Test-Path -LiteralPath $inventoryPath) {
    $inventory = Get-Content -LiteralPath $inventoryPath -Raw | ConvertFrom-Json
    $key = "user:cloakroom-windows-bridge"
    if ($inventory.PSObject.Properties["scripts"] -and $inventory.scripts.PSObject.Properties[$key]) {
        $inventory.scripts.PSObject.Properties[$key].Value = $false
        $temp = "$inventoryPath.uninstaller-tmp"
        [System.IO.File]::WriteAllText(
            $temp,
            ($inventory | ConvertTo-Json -Depth 30),
            (New-Object System.Text.UTF8Encoding($false))
        )
        Move-Item -LiteralPath $temp -Destination $inventoryPath -Force
    }
}

$extensionTarget = Join-Path (Join-Path $CodexPlusHome "user_scripts") "cloakroom-windows-bridge"
if ($RemoveExtension -and (Test-Path -LiteralPath $extensionTarget)) {
    $removed = "$extensionTarget.removed-$(Get-Date -Format yyyyMMdd-HHmmss)"
    Move-Item -LiteralPath $extensionTarget -Destination $removed
    Write-Host "Extension moved to $removed"
}
if ($RemoveProgram -and (Test-Path -LiteralPath $install)) {
    $removed = "$install.removed-$(Get-Date -Format yyyyMMdd-HHmmss)"
    Move-Item -LiteralPath $install -Destination $removed
    Write-Host "Program environment moved to $removed"
}

Write-Host "Cloakroom hooks disabled. Vault and user data were not deleted." -ForegroundColor Yellow
