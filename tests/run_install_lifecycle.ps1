[CmdletBinding()]
param([switch]$Offline)
$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$base = Join-Path $repo ('work\安装升级 中文 ' + [guid]::NewGuid().ToString('N').Substring(0, 8))
$install = Join-Path $base 'program'
$homePath = Join-Path $base 'vault'
$codex = Join-Path $base 'codex'
$plus = Join-Path $base 'codexpp'
foreach ($directory in @($homePath, $codex, $plus)) { New-Item -ItemType Directory -Path $directory -Force | Out-Null }
$encoding = New-Object Text.UTF8Encoding($false)
[IO.File]::WriteAllText((Join-Path $homePath 'config.json'), '{"mode":"rules","strict_detection":true,"fixtureSetting":"keep"}', $encoding)
[IO.File]::WriteAllText((Join-Path $codex 'hooks.json'), '{"hooks":{"SessionStart":[{"hooks":[{"type":"command","command":"echo unrelated-hook"}]}]}}', $encoding)
[IO.File]::WriteAllText((Join-Path $plus 'user_scripts.json'), '{"enabled":true,"scripts":{"user:unrelated":true},"market":{}}', $encoding)
$vaultMarker = Join-Path $homePath 'synthetic-vault-marker'
[IO.File]::WriteAllText($vaultMarker, 'synthetic preservation marker', $encoding)
$markerHash = (Get-FileHash -LiteralPath $vaultMarker).Hash
$parameters = @{
    RepoRoot = $repo; InstallRoot = $install; HookBin = (Join-Path $base 'hook bin')
    CloakroomHome = $homePath; CodexHome = $codex; CodexPlusHome = $plus
    SkipOcr = $true; NoPersistPath = $true; Offline = $Offline
}
foreach ($attempt in 1..2) {
    & (Join-Path $repo 'scripts\install.ps1') @parameters
    if ($LASTEXITCODE -ne 0) { throw 'Install failed.' }
    $config = Get-Content -LiteralPath (Join-Path $homePath 'config.json') -Raw | ConvertFrom-Json
    if (-not $config.strict_detection -or $config.fixtureSetting -ne 'keep' -or -not $config.protections.enabled) { throw 'Config preservation failed.' }
    $hooks = Get-Content -LiteralPath (Join-Path $codex 'hooks.json') -Raw | ConvertFrom-Json
    $ours = @($hooks.hooks.PSObject.Properties.Value | ForEach-Object { $_ } | ForEach-Object { $_.hooks } | Where-Object { $_.command -match '--agent codex' })
    if ($ours.Count -ne 4) { throw 'Hook registration was duplicated or incomplete.' }
    $inventory = Get-Content -LiteralPath (Join-Path $plus 'user_scripts.json') -Raw | ConvertFrom-Json
    if (-not $inventory.scripts.'user:unrelated' -or -not $inventory.scripts.'user:cloakroom-windows-bridge') { throw 'Extension inventory failed.' }
}
& (Join-Path $repo 'scripts\uninstall.ps1') -InstallRoot $install -CloakroomHome $homePath -CodexHome $codex -CodexPlusHome $plus -RemoveExtension -RemoveProgram
$hooksText = Get-Content -LiteralPath (Join-Path $codex 'hooks.json') -Raw
$config = Get-Content -LiteralPath (Join-Path $homePath 'config.json') -Raw | ConvertFrom-Json
$inventory = Get-Content -LiteralPath (Join-Path $plus 'user_scripts.json') -Raw | ConvertFrom-Json
if ($hooksText -match '--agent codex' -or $hooksText -notmatch 'unrelated-hook') { throw 'Uninstall changed unrelated hooks.' }
if ($config.protections.enabled -ne $false -or $config.fixtureSetting -ne 'keep') { throw 'Uninstall did not disable the active worker.' }
if ($inventory.scripts.'user:cloakroom-windows-bridge' -ne $false -or -not $inventory.scripts.'user:unrelated') { throw 'Uninstall inventory failed.' }
if ((Get-FileHash -LiteralPath $vaultMarker).Hash -ne $markerHash) { throw 'Vault preservation failed.' }
if (Test-Path -LiteralPath $install) { throw 'Program removal did not finish.' }
[pscustomobject]@{ passed = $true; installs = 2; unrelatedHooksPreserved = $true; settingsPreserved = $true; vaultPreserved = $true; uninstallDisabled = $true } | ConvertTo-Json -Compress
