# Building Luna Sync from Source (Windows 10/11 x64)

## Prerequisites

- **Windows 10 or Windows 11 (x64)**
- **Node.js 22+** (portable build bundles Node 24/26 with built-in `node:sqlite`) and **pnpm**
- **Visual Studio 2022 Build Tools** (Desktop development with C++ + Windows 10/11 SDK) - required only if rebuilding the native C++ binaries (`LunaSyncVirtualCam.dll`, `LunaSyncFrameFeeder.exe`, `LunaSync.exe`, `personal-local-delete.exe`)
- **.NET Framework 4.x `csc.exe`** (ships with Windows in `C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe`) - for `PersonalWifi.exe`
- **FFmpeg / FFprobe** Windows x64 binaries (`ffmpeg.exe`, `ffprobe.exe`) placed under `apps/luna-personal/resources/ffmpeg/`

## 1. Install JS Dependencies & Build Electron App

```powershell
cd apps\luna-personal
pnpm install
npm run build:app
```

This compiles:
- Renderer bundle -> `apps/luna-personal/dist/`
- Electron main process & preload -> `apps/luna-personal/dist-electron/`

## 2. Build Native Windows Binaries (Optional if unchanged)

### DirectShow Virtual Camera (`LunaSyncVirtualCam.dll` + `LunaSyncFrameFeeder.exe`)

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File apps\luna-personal\native\vcam\build-vcam.ps1
```

Auto-detects Visual Studio 2022 Build Tools (`vswhere.exe` or standard `Program Files` / `E:\Tools\VS2022BuildTools` paths) and outputs to `apps/luna-personal/resources/vcam/`.

### Native Taskbar Launcher (`LunaSync.exe`)

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File apps\luna-personal\native\launcher\build-launcher.ps1
```

Compiles `native/launcher/LunaSyncLauncher.cpp` with `build/icon.ico` embedded and outputs `apps/luna-personal/resources/LunaSync.exe`.

### Wi-Fi Helper (`PersonalWifi.exe`)

```powershell
& "C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe" `
  /nologo /optimize+ /platform:x64 /r:System.Web.Extensions.dll `
  /out:apps\luna-personal\scripts\PersonalWifi.exe `
  apps\luna-personal\scripts\PersonalWifi.cs `
  apps\luna-personal\scripts\CameraNetwork.cs
```

## 3. Run Locally

Ensure Electron 44 runtime is cached in `apps/luna-personal/.npm-cache/electron44/` and `ffmpeg.exe` + `ffprobe.exe` are in `apps/luna-personal/resources/ffmpeg/`, then run:

```powershell
node apps\luna-personal\scripts\personal-launch.mjs
```

## 4. Build Portable Release ZIP

See `tools/build-portable-release.mjs` for the deterministic allowlist packager that produces `LunaSync-v<version>-win64-portable.zip` and `SHA256SUMS`.
