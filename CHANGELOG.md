# Changelog

## v1.0.1 (2026-12-21) - First-Run Sync Hotfix

- **Fix batch Save on fresh installs and new folders:** selecting multiple clips in `Camera Gallery` and clicking `Save to PC/NAS` no longer fails with `Save failed: PC/NAS destination folder is unavailable` before a folder has been bound for the first time.
- **Fix `Download new files` on fresh folders:** `PC/NAS Gallery` now enables `Download new`, `Inspect New`, and automatic new-clip downloads on any clean destination folder on the first run (while still refusing folders that have a `.luna-archive-id` marker or corrupted history).
- **Auto-create default `Videos\LunaSync` folder:** first launch now creates the default media folder automatically so `PC/NAS Gallery` opens ready to use.
- **Clearer folder errors:** missing destination folders and unsupported symlink/junction paths now show specific messages instead of a generic unavailable error.

## v1.0.0 (2026-12-18) - Initial Public Release

- **Portable Windows 10/11 x64 package:** self-contained `LunaSync-v1.0.0-win64-portable.zip` with native `LunaSync.exe` taskbar launcher, neutral default folder (`Videos\LunaSync`), portable `.personal/` profile storage, single deduplicated `ffmpeg.exe`/`ffprobe.exe`, MIT `LICENSE`, and `THIRD_PARTY_NOTICES.md`.
- **Wi-Fi sync & durable history:** 1-click `Download new`, `Inspect New`, `Restore deleted` (Windows Recycle Bin SHA-256 instant recovery with camera fallback), HTTP 206 resume on Wi-Fi drop, SHA-256 receipt verification, and safe protected camera deletion.
- **Fast media player:** zero-limit streaming for large camera MP4s, photos, and Live Photos (`LIV_*.jpg` smart JPEG frame slicing), 9 playback speeds in 1 click (`0.25x` to `4x`), fullscreen auto-HUD & cursor hide, zoom/pan with click reset, and deduplicated `Metadata` sidebar.
- **PC/NAS gallery & cache guard:** distinct warm amber `Camera Gallery` vs cool slate `PC/NAS Gallery`, `List` and `Timeline` grid views, `200 MB` LRU thumbnail cache, and `10 GB` free-space guard.
- **Native DirectShow virtual webcam:** standalone x64 `LunaSyncVirtualCam.dll` + `LunaSyncFrameFeeder.exe` (`NV12`/`YUY2`/`RGB32`, `720p`/`1080p`, `Mirror output`, per-user `HKCU` registration without admin rights), live `Video...` adjustments (`Brightness`, `Contrast`, `Saturation`, `I-Log -> Rec.709`), parallel `REC` while streaming, optional OBS MPEG-TS feed, and built-in **Webcam Network Advisor** (non-blocking Windows adapter check showing `Wi-Fi OK` on Ethernet/dual-Wi-Fi setups or a dismissible notice for single-Wi-Fi laptops).
- **Live `Shooting` monitor & gimbal:** shared 3-zone live workspace, smooth proportional RMB gimbal drag (`VirtualRC` 55 ms loop), 2D joystick + `WASD` + `A/B/C` presets, `Zoom` (`1x` to `15x`) in the Gimbal panel, `Auto-Track` drag selection, `9:16 SHORTS` framing guide, WebGL2 `.cube` 3D LUTs, live Histogram and Zebra, and full UCD2 exposure/color/resolution/fps controls verified on Insta360 Luna Ultra `v1.2.7`.
