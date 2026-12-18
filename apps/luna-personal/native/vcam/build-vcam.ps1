$ErrorActionPreference = 'Stop'

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$personalDir = Split-Path -Parent (Split-Path -Parent $scriptDir)
$buildDir = Join-Path $scriptDir 'build'
$outDir = Join-Path $personalDir 'resources\vcam'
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

New-Item -ItemType Directory -Force -Path $buildDir | Out-Null
New-Item -ItemType Directory -Force -Path $outDir | Out-Null

$batchPath = Join-Path $buildDir 'compile-all.cmd'
$batchLines = @(
  '@echo off',
  ('call "' + $vcvars + '" >nul'),
  'if errorlevel 1 exit /b 1',
  ('pushd "' + $buildDir + '"'),
  ('cl /nologo /O2 /EHsc /MT /W3 /DUNICODE /D_UNICODE /LD "' + (Join-Path $scriptDir 'LunaSyncVirtualCam.cpp') + '" /Fe:"' + (Join-Path $buildDir 'LunaSyncVirtualCam.dll') + '" /link /DEF:"' + (Join-Path $scriptDir 'LunaSyncVirtualCam.def') + '" strmiids.lib ole32.lib oleaut32.lib advapi32.lib winmm.lib uuid.lib'),
  'if errorlevel 1 exit /b 1',
  ('cl /nologo /O2 /EHsc /MT /W3 /DUNICODE /D_UNICODE "' + (Join-Path $scriptDir 'LunaSyncFrameFeeder.cpp') + '" /Fe:"' + (Join-Path $buildDir 'LunaSyncFrameFeeder.exe') + '" /link advapi32.lib'),
  'if errorlevel 1 exit /b 1',
  ('cl /nologo /O2 /EHsc /MT /W3 /DUNICODE /D_UNICODE "' + (Join-Path $scriptDir 'dshow_probe.cpp') + '" /Fe:"' + (Join-Path $buildDir 'dshow_probe.exe') + '" /link strmiids.lib ole32.lib oleaut32.lib uuid.lib'),
  'if errorlevel 1 exit /b 1',
  'popd',
  'exit /b 0'
)
Set-Content -Path $batchPath -Value ($batchLines -join "`r`n") -Encoding Ascii

& cmd.exe /c "`"$batchPath`""
if ($LASTEXITCODE -ne 0) {
  throw "Native vcam build failed with exit code $LASTEXITCODE"
}

Copy-Item -Force (Join-Path $buildDir 'LunaSyncVirtualCam.dll') (Join-Path $outDir 'LunaSyncVirtualCam.dll')
Copy-Item -Force (Join-Path $buildDir 'LunaSyncFrameFeeder.exe') (Join-Path $outDir 'LunaSyncFrameFeeder.exe')

$dllInfo = Get-Item (Join-Path $outDir 'LunaSyncVirtualCam.dll')
$feederInfo = Get-Item (Join-Path $outDir 'LunaSyncFrameFeeder.exe')
$probeInfo = Get-Item (Join-Path $buildDir 'dshow_probe.exe')
Write-Output ("BUILD_OK dll=" + $dllInfo.Length + " feeder=" + $feederInfo.Length + " probe=" + $probeInfo.Length)
