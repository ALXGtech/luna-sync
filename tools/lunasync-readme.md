# Luna Sync v1.0.0 by ALXGtech (Windows 10/11 x64 Portable)

Portable Windows desktop companion for **Insta360 Luna Ultra** (`v1.2.7`):
- 1-click Wi-Fi sync with history tracking (skips already copied and previously removed clips, resumes HTTP 206, verifies SHA-256)
- Fast media viewer/player with hotkeys, 9 speeds in 1 click, fullscreen auto-HUD, and zero-limit streaming for large videos & Live Photos (`LIV_*.jpg`)
- PC / NAS folder sync & downloads queue with 10 GB disk guard and 200 MB thumbnail cache
- Native Windows 10/11 x64 DirectShow Virtual Webcam (`LunaSync Virtual Camera`, no OBS needed, 1-click per-user registration without admin/UAC)
- Live `Shooting` monitor with smooth gimbal control, Auto-Track, Zoom, `9:16 Shorts` guide, WebGL2 `.cube` 3D LUTs, Histogram & Zebra

## Quick Start

1. Extract this entire `LunaSync` folder anywhere on your PC (do not run from inside the `.zip`).
2. Double-click **`LunaSync.exe`** (or `Launch LunaSync.cmd`). You can pin `LunaSync.exe` to your Windows taskbar.
3. Open **Settings** to pick your **PC/NAS media folder** (defaults to `Videos\LunaSync`) and bind your camera Wi-Fi network.
4. For the virtual webcam, open **Webcam** and click **Install driver** once (registers `LunaSyncVirtualCam.dll` per-user in `HKCU`, no admin rights needed). If you move the `LunaSync` folder later, click **Update driver** once.

## Portable Data

All settings, sync history (`history.sqlite`), and thumbnail cache stay inside `apps\luna-personal\.personal\` next to the app. To uninstall completely, unregister the virtual camera driver from **Webcam** (if installed) and delete the `LunaSync` folder.

## License & Notices

- **MIT License** - see `LICENSE`.
- Third-party components and protocol references - see `THIRD_PARTY_NOTICES.md`.
- Not affiliated with or endorsed by Insta360 / Arashi Vision Inc.
