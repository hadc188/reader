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

$utils = Join-Path $repoRoot 'target\release\nsis\x64\utils.nsh'
if (-not (Test-Path -LiteralPath $utils)) {
  throw 'Generated utils.nsh not found. Run a Windows bundle build first.'
}

$hooks = Join-Path $repoRoot 'desktop\src-tauri\windows-hooks.nsh'
$tmpRoot = Join-Path $env:TEMP ("reader-windows-hooks-" + [guid]::NewGuid().ToString('N'))
$probeRoot = Join-Path $tmpRoot 'probe'
$currentInstall = Join-Path $probeRoot 'current'
$oldInstall = Join-Path $probeRoot 'old'
$startMenu = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'
$desktop = [Environment]::GetFolderPath('Desktop')
$suffix = [guid]::NewGuid().ToString('N').Substring(0, 8)
$rootCurrentLink = Join-Path $startMenu ("Reader-L-$suffix.lnk")
$nestedCurrentLink = Join-Path (Join-Path $startMenu "Reader-L-$suffix") 'Reader-L.lnk'
$oldLink = Join-Path $startMenu 'Reader.lnk'

New-Item -ItemType Directory -Force -Path $currentInstall, $oldInstall, (Split-Path $nestedCurrentLink) | Out-Null
New-Item -ItemType File -Force -Path (Join-Path $currentInstall 'reader-desktop.exe'), (Join-Path $oldInstall 'reader-desktop.exe') | Out-Null

function Invoke-HookProbe {
  param(
    [string]$StableInstall,
    [string]$RootCurrentLink,
    [string]$NestedCurrentLink,
    [string]$OldLink
  )

  $caseRoot = Join-Path $tmpRoot ([guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Force -Path $caseRoot | Out-Null
  $installer = Join-Path $caseRoot 'probe.exe'
  $testNsi = Join-Path $caseRoot 'probe.nsi'

  $source = @'
Unicode true
Name "Windows hooks regression"
OutFile "__INSTALLER__"
RequestExecutionLevel user
SilentInstall silent
InstallDir "$TEMP\reader-hooks-empty"

!define SHCTX HKCU
!include LogicLib.nsh
!include MUI2.nsh
!include "Win\COM.nsh"
!include "Win\Propkey.nsh"
!include "__HOOKS__"
!include "__UTILS__"

!define PRODUCTNAME "Reader-L"
!define MAINBINARYNAME "reader-desktop"
!define BUNDLEID "com.hadc188.reader"

Section
  StrCpy $INSTDIR "__CURRENT__"
  CreateShortcut "__ROOT_CURRENT__" "$INSTDIR\reader-desktop.exe"
  CreateShortcut "__NESTED_CURRENT__" "$INSTDIR\reader-desktop.exe"
  CreateShortcut "__OLD_LINK__" "__OLD_INSTALL__\reader-desktop.exe"

  WriteRegStr HKCU "Software\hadc188\Reader" "" "__STABLE__"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Reader" "Publisher" "hadc188"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Reader" "InstallLocation" '"__STABLE__"'

  !insertmacro NSIS_HOOK_POSTINSTALL
SectionEnd
'@

  $source = $source.
    Replace('__INSTALLER__', $installer).
    Replace('__HOOKS__', $hooks).
    Replace('__UTILS__', $utils).
    Replace('__CURRENT__', $currentInstall).
    Replace('__OLD_INSTALL__', $oldInstall).
    Replace('__STABLE__', $StableInstall).
    Replace('__ROOT_CURRENT__', $RootCurrentLink).
    Replace('__NESTED_CURRENT__', $NestedCurrentLink).
    Replace('__OLD_LINK__', $OldLink)

  Set-Content -LiteralPath $testNsi -Value $source -Encoding utf8

  & $makensis /NOCD /V1 /X"!addincludedir `"$nsisRoot\Include`"" /X"!addincludedir `"$(Split-Path $utils)`"" /X"!addplugindir `"$nsisRoot\Plugins\x86-unicode\additional`"" $testNsi
  if ($LASTEXITCODE -ne 0) {
    throw "makensis failed with exit code $LASTEXITCODE"
  }

  $process = Start-Process -FilePath $installer -ArgumentList '/S' -PassThru -Wait
  if ($process.ExitCode -ne 0) {
    throw "probe installer exited with $($process.ExitCode)"
  }
}

function Invoke-CurrentInstallProbe {
  param(
    [string]$CurrentInstall
  )

  $rootLink = Join-Path $startMenu ("Reader-L-$suffix-$([guid]::NewGuid().ToString('N').Substring(0, 4)).lnk")
  $nestedDir = Join-Path $startMenu ("Reader-L-$suffix-nested")
  $nestedLink = Join-Path $nestedDir 'Reader-L.lnk'
  New-Item -ItemType Directory -Force -Path $nestedDir | Out-Null

  Invoke-HookProbe -StableInstall $CurrentInstall -RootCurrentLink $rootLink -NestedCurrentLink $nestedLink -OldLink (Join-Path $startMenu 'Reader.lnk')
  [pscustomobject]@{
    RootLink = $rootLink
    NestedLink = $nestedLink
    NestedDir = $nestedDir
    RootExists = Test-Path -LiteralPath $rootLink
    NestedExists = Test-Path -LiteralPath $nestedLink
  }
}

$probeLinks = New-Object System.Collections.Generic.List[string]
try {
  $probeLinks.Add($nestedCurrentLink)
  Invoke-HookProbe -StableInstall $oldInstall -RootCurrentLink $rootCurrentLink -NestedCurrentLink $nestedCurrentLink -OldLink $oldLink

  $result = [pscustomobject]@{
    RootCurrentShortcutExists = Test-Path -LiteralPath $rootCurrentLink
    NestedCurrentShortcutExists = Test-Path -LiteralPath $nestedCurrentLink
    OldShortcutExists = Test-Path -LiteralPath $oldLink
  }
  $result | Format-List

  if (-not $result.RootCurrentShortcutExists) {
    throw 'Regression: POSTINSTALL removed the current Start Menu shortcut.'
  }
  if ($result.OldShortcutExists) {
    throw 'Regression: POSTINSTALL did not remove the old Start Menu shortcut.'
  }

  $sameInstall = Invoke-CurrentInstallProbe -CurrentInstall $currentInstall
  $probeLinks.Add($sameInstall.RootLink)
  $probeLinks.Add($sameInstall.NestedLink)
  $sameInstall | Format-List
  if (-not $sameInstall.RootExists) {
    throw 'Regression: POSTINSTALL removed the current root Start Menu shortcut.'
  }
  if (-not $sameInstall.NestedExists) {
    throw 'Regression: POSTINSTALL removed the current nested Start Menu shortcut.'
  }
} finally {
  Remove-Item -LiteralPath 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Reader' -Recurse -Force -ErrorAction SilentlyContinue
  Remove-Item -LiteralPath 'HKCU:\Software\hadc188\Reader' -Recurse -Force -ErrorAction SilentlyContinue
  $probeLinks.Add($rootCurrentLink)
  $probeLinks.Add($oldLink)
  foreach ($path in $probeLinks) {
    if (Test-Path -LiteralPath $path) {
      Remove-Item -LiteralPath $path -Recurse -Force
    }
  }
  foreach ($dir in @($sameInstall.NestedDir, (Split-Path $nestedCurrentLink))) {
    if (Test-Path -LiteralPath $dir) {
      [System.IO.Directory]::Delete($dir, $false)
    }
  }
  if (Test-Path -LiteralPath $tmpRoot) {
    Remove-Item -LiteralPath $tmpRoot -Recurse -Force
  }
}
