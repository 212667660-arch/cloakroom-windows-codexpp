$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$base = Join-Path $repo ('work\scan-regression-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path (Join-Path $base 'scripts') -Force | Out-Null
Copy-Item -LiteralPath (Join-Path $repo 'scripts\check-sensitive.ps1') -Destination (Join-Path $base 'scripts\check-sensitive.ps1')
Copy-Item -LiteralPath (Join-Path $repo '.secrets.baseline') -Destination (Join-Path $base '.secrets.baseline')
git -C $base init --quiet
$fixture = Join-Path $base 'fixture.py'
$synthetic = 'ghp_' + [guid]::NewGuid().ToString('N') + 'AB12' # pragma: allowlist secret
[IO.File]::WriteAllText($fixture, ('TOKEN = "' + $synthetic + '"'))
git -C $base add fixture.py .secrets.baseline
[IO.File]::WriteAllText($fixture, 'print("ordinary")')
$logPath = Join-Path $base 'scan.log'
$previousPreference = $ErrorActionPreference
try {
    $ErrorActionPreference = 'Continue'
    & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $base 'scripts\check-sensitive.ps1') -Staged *> $logPath
    $status = $LASTEXITCODE
} finally { $ErrorActionPreference = $previousPreference }
$log = Get-Content -LiteralPath $logPath -Raw
if ($status -eq 0 -or $log -notmatch 'Potential secrets' -or $log.Contains($synthetic)) {
    throw 'Staged scan failed to detect a staged synthetic credential safely.'
}
Write-Output 'PASS staged credential rejected despite a clean working copy.'
