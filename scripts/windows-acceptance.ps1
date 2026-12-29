# Run only on a disposable Windows runner with no Joymind installation.
param([Parameter(Mandatory)][string]$PreviousInstaller, [switch]$RequireSigned)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
if (-not $IsWindows) { throw 'Requires PowerShell 7 on Windows' }
$version = (Get-Content packages/desktop/package.json -Raw | ConvertFrom-Json).version
$candidate = (Resolve-Path "packages/desktop/release/Joymind-$version-win-x64.exe").Path
$previous = (Resolve-Path $PreviousInstaller).Path
$install = Join-Path $env:LOCALAPPDATA 'Programs\Joymind'
if (Test-Path $install) { throw 'Use a clean VM with no prior installation' }
$env:JOYMIND_EXECUTABLE = Join-Path $install 'Joymind.exe'
$env:JOYMIND_UPGRADE_VERSION = $version
$env:JOYMIND_UPGRADE_DIR = Join-Path $env:TEMP ("joymind-upgrade-" + [guid]::NewGuid())
. "$PSScriptRoot/windows-signature.ps1"
function Test-JoymindSignature([string]$file, [bool]$required) {
  $signature = Get-AuthenticodeSignature -FilePath $file
  $signature | Select-Object Path,Status,@{Name='Thumbprint'; Expression={$_.SignerCertificate.Thumbprint}}
  if ($required) { Assert-JoymindSignature $signature $env:EXPECTED_SIGNER }
}
function Invoke-JoymindInstaller([string]$file) {
  Get-FileHash -Path $file -Algorithm SHA256
  $required = $RequireSigned -and $file -eq $candidate
  Test-JoymindSignature $file $required
  $proc = Start-Process -FilePath $file -ArgumentList "/S /D=$install" -Wait -PassThru
  if ($proc.ExitCode -ne 0 -or !(Test-Path $env:JOYMIND_EXECUTABLE)) { throw 'Installation failed' }
  Get-FileHash -Path $env:JOYMIND_EXECUTABLE
  Test-JoymindSignature $env:JOYMIND_EXECUTABLE $required
}
function Uninstall-JoymindCandidate {
  $uninstaller = Join-Path $install 'Uninstall Joymind.exe'
  $proc = Start-Process -FilePath $uninstaller -ArgumentList '/S' -Wait -PassThru
  if ($proc.ExitCode -ne 0 -or (Test-Path $env:JOYMIND_EXECUTABLE)) { throw 'Uninstall failed' }
  Write-Output "Removed $install"
}
function Test-JoymindHistory([string]$phase) {
  $env:JOYMIND_UPGRADE_PHASE = $phase
  # Native stdout bypasses Start-Transcript unless PowerShell writes it to the host.
  pnpm --filter @joymind/e2e exec playwright test shared-store.spec.ts -g 'installed application' | ForEach-Object { Write-Host $_ }
  if ($LASTEXITCODE -ne 0) { throw "History verification failed during $phase" }
}
$history = $env:JOYMIND_UPGRADE_DIR
Remove-Item Env:JOYMIND_UPGRADE_DIR
Invoke-JoymindInstaller $candidate
pnpm test:packaged | ForEach-Object { Write-Host $_ }
if ($LASTEXITCODE -ne 0) { throw 'Packaged E2E failed' }
Uninstall-JoymindCandidate
$env:JOYMIND_UPGRADE_DIR = $history
Invoke-JoymindInstaller $previous
Test-JoymindHistory seed
Invoke-JoymindInstaller $candidate
Test-JoymindHistory upgrade
Uninstall-JoymindCandidate
if (!(Test-Path (Join-Path $history 'db'))) { throw 'History removed during uninstall' }
Write-Output 'Clean install, CLI, restart, upgrade and uninstall passed'
