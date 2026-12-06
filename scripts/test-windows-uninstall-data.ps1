$ErrorActionPreference = 'Stop'

$repoRoot = Split-Path -Parent $PSScriptRoot
$nsisRoot = Join-Path $env:LOCALAPPDATA 'tauri\NSIS'
$makensis = Join-Path $nsisRoot 'Bin\makensis.exe'
if (-not (Test-Path -LiteralPath $makensis)) {
  $makensis = Join-Path $nsisRoot 'makensis.exe'
}
if (-not (Test-Path -LiteralPath $makensis)) {
  throw 'NSIS makensis.exe not found. Install the Tauri NSIS toolchain first.'
}

$tmpRoot = Join-Path $env:TEMP ("reader-uninstall-data-" + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Force -Path $tmpRoot | Out-Null

function Invoke-UninstallProbe {
  param(
    [bool]$DeleteData
  )

  $caseRoot = Join-Path $tmpRoot ([guid]::NewGuid().ToString('N'))
  $installDir = Join-Path $caseRoot 'install'
  $dataDir = Join-Path $installDir 'data'
  $installer = Join-Path $caseRoot 'probe.exe'
  $testNsi = Join-Path $caseRoot 'probe.nsi'

  New-Item -ItemType Directory -Force -Path (Join-Path $dataDir 'storage'), (Join-Path $dataDir 'webview') | Out-Null
  Set-Content -LiteralPath (Join-Path $dataDir 'reader.db') -Value 'database' -Encoding ascii
  Set-Content -LiteralPath (Join-Path $dataDir 'storage\book.txt') -Value 'book' -Encoding ascii
  Set-Content -LiteralPath (Join-Path $dataDir 'webview\cache.bin') -Value 'cache' -Encoding ascii

  $checkboxState = if ($DeleteData) { '1' } else { '0' }
  $source = @'
Unicode true
Name "Uninstall data regression"
OutFile "__INSTALLER__"
RequestExecutionLevel user
SilentInstall silent
InstallDir "__INSTALL_DIR__"

!include LogicLib.nsh

Var DeleteAppDataCheckboxState
Var UpdateMode

Section
  StrCpy $INSTDIR "__INSTALL_DIR__"
  StrCpy $DeleteAppDataCheckboxState __CHECKBOX_STATE__
  StrCpy $UpdateMode 0

  ${If} $DeleteAppDataCheckboxState = 1
  ${AndIf} $UpdateMode <> 1
    ${If} ${FileExists} "$INSTDIR\data\*.*"
      RMDir /r "$INSTDIR\data"
    ${EndIf}
  ${EndIf}

  Delete "$INSTDIR\reader-desktop.exe"
  Delete "$INSTDIR\uninstall.exe"
  RMDir "$INSTDIR"
SectionEnd
'@

  $source = $source.
    Replace('__INSTALLER__', $installer).
    Replace('__INSTALL_DIR__', $installDir).
    Replace('__CHECKBOX_STATE__', $checkboxState)

  Set-Content -LiteralPath $testNsi -Value $source -Encoding utf8
  & $makensis /NOCD /V1 $testNsi
  if ($LASTEXITCODE -ne 0) {
    throw "makensis failed with exit code $LASTEXITCODE"
  }

  $process = Start-Process -FilePath $installer -ArgumentList '/S' -PassThru -Wait
  if ($process.ExitCode -ne 0) {
    throw "probe installer exited with $($process.ExitCode)"
  }

  [pscustomobject]@{
    DeleteData = $DeleteData
    DataDirectoryExists = Test-Path -LiteralPath $dataDir
    DatabaseExists = Test-Path -LiteralPath (Join-Path $dataDir 'reader.db')
    InstallDirectoryExists = Test-Path -LiteralPath $installDir
  }
}

try {
  $kept = Invoke-UninstallProbe -DeleteData $false
  $deleted = Invoke-UninstallProbe -DeleteData $true
  $kept, $deleted | Format-Table -AutoSize

  if (-not $kept.DataDirectoryExists) {
    throw 'Regression: uninstaller removed data without the checkbox.'
  }
  if ($deleted.DataDirectoryExists) {
    throw 'Regression: checked uninstaller left the portable data directory.'
  }
} finally {
  if (Test-Path -LiteralPath $tmpRoot) {
    Remove-Item -LiteralPath $tmpRoot -Recurse -Force
  }
}
