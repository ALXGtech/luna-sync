$ErrorActionPreference = 'Stop'

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$personalDir = Split-Path -Parent (Split-Path -Parent $scriptDir)
$buildDir = Join-Path $scriptDir 'build'
$outDir = Join-Path $personalDir 'resources'
$vcvarsCandidates = @(
  $env:VCVARS64,
  'C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\VC\Auxiliary\Build\vcvars64.bat',
  'C:\Program Files\Microsoft Visual Studio\2022\Community\VC\Auxiliary\Build\vcvars64.bat',
  'C:\Program Files\Microsoft Visual Studio\2022\Professional\VC\Auxiliary\Build\vcvars64.bat',
  'C:\Program Files\Microsoft Visual Studio\2022\Enterprise\VC\Auxiliary\Build\vcvars64.bat',
  'E:\Tools\VS2022BuildTools\VC\Auxiliary\Build\vcvars64.bat'
) | Where-Object { $_ -and (Test-Path $_) }
$vcvars = @($vcvarsCandidates)[0]

if (-not $vcvars) {
  throw 'MSVC vcvars64.bat not found. Install Visual Studio 2022 Build Tools or set $env:VCVARS64.'
}

$tmpDir = if ($env:TEMP) { Join-Path $env:TEMP 'lunasync-launcher-build' } else { Join-Path $buildDir 'tmp' }
New-Item -ItemType Directory -Force -Path $tmpDir | Out-Null
New-Item -ItemType Directory -Force -Path $buildDir | Out-Null
New-Item -ItemType Directory -Force -Path $outDir | Out-Null
$env:TEMP = $tmpDir
$env:TMP = $tmpDir

$batchPath = Join-Path $buildDir 'compile-launcher.cmd'
$rcPath = Join-Path $scriptDir 'LunaSyncLauncher.rc'
$resPath = Join-Path $buildDir 'LunaSyncLauncher.res'
$cppPath = Join-Path $scriptDir 'LunaSyncLauncher.cpp'
$exeOut = Join-Path $buildDir 'LunaSync.exe'

$batchLines = @(
  '@echo off',
  ('set "TEMP=' + $tmpDir + '"'),
  ('set "TMP=' + $tmpDir + '"'),
  ('call "' + $vcvars + '" >nul'),
  'if errorlevel 1 exit /b 1',
  ('pushd "' + $scriptDir + '"'),
  ('rc /nologo /fo "' + $resPath + '" "' + $rcPath + '"'),
  'if errorlevel 1 exit /b 1',
  ('cl /nologo /O2 /EHsc /MT /W3 /DUNICODE /D_UNICODE "' + $cppPath + '" "' + $resPath + '" /Fo:"' + (Join-Path $buildDir 'LunaSyncLauncher.obj') + '" /Fe:"' + $exeOut + '" /link /SUBSYSTEM:WINDOWS user32.lib shell32.lib'),
  'if errorlevel 1 exit /b 1',
  'popd',
  'exit /b 0'
)
Set-Content -Path $batchPath -Value ($batchLines -join "`r`n") -Encoding Ascii

& cmd.exe /c "`"$batchPath`""
if ($LASTEXITCODE -ne 0) {
  throw "Native launcher build failed with exit code $LASTEXITCODE"
}

$destExe = Join-Path $outDir 'LunaSync.exe'
Copy-Item -Force $exeOut $destExe
$info = Get-Item $destExe
Write-Output ("LAUNCHER_BUILD_OK bytes=" + $info.Length + " path=" + $destExe)
