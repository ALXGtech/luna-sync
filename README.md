English | [Русский](README.ru.md) · [License (MIT)](LICENSE) · [Third-party notices](THIRD_PARTY_NOTICES.md) · [Releases](../../releases)

# Luna Sync by ALXGtech

**Power on your Insta360 Luna Ultra, open Luna Sync, and it connects automatically over Wi-Fi - one click downloads all your new footage.** No USB cable, no manual Wi-Fi switching, and no guessing which clips you already saved or deleted.

Everything you do with the camera lives in one portable Windows app:

* **automatic Wi-Fi connect + 1-click sync** to your PC or NAS with durable sync history (skips already saved and previously deleted clips, resumes interrupted transfers over HTTP 206, verifies SHA-256)
* fast media player with keyboard hotkeys, 9 playback speeds in 1 click, fullscreen auto-HUD, and streaming for large videos and Live Photos (`LIV_*.jpg`) without disk ceilings
* native Windows 10/11 x64 DirectShow virtual webcam (`LunaSync Virtual Camera`, no OBS required, per-user registration without admin rights)
* live Wi-Fi `Shooting` monitor with smooth right-click gimbal control, `Auto-Track`, `Zoom`, `9:16 Shorts` guide, WebGL2 `.cube` 3D LUTs, live Histogram and Zebra

![Luna Sync by ALXGtech - Windows desktop companion for Insta360 Luna Ultra](docs/img/banner.png)

![Luna Sync overview: Camera Gallery, Fast Media Player, Native DirectShow Webcam, and Live Shooting with 9:16 Shorts guide and Auto-Track](docs/img/clip-hero.webp)

## Quick start

> **Built and tested on Windows 10/11 x64 with Insta360 Luna Ultra firmware `v1.2.7`.** The app is 100% portable: no installer, no background services, and all settings/history stay inside the extracted folder.

Four steps from download to working:

1. Download `LunaSync-v1.0.0-win64-portable.zip` from **[Releases](../../releases)** and unpack the `LunaSync` folder anywhere on disk (do not run from inside the `.zip`).
2. Run **`LunaSync.exe`** (or `Launch LunaSync.cmd`). You can pin `LunaSync.exe` to your Windows taskbar.
3. Open **Settings** to pick your **PC/NAS media folder** (defaults to `Videos\LunaSync`) and bind your camera Wi-Fi network once.
4. Connect the camera in **Camera Gallery**, or open **Webcam** / **Shooting** for live video.

| feature | status in v1.0 |
|---|---|
| **Wi-Fi sync & history tracking** (HTTP 206 resume, SHA-256 verification, Recycle Bin restore) | ✅ ready |
| **Fast media player & hotkey review** (9 speeds in 1 click, zoom, fullscreen auto-HUD, metadata) | ✅ ready |
| **PC / NAS gallery & downloads queue** (10 GB disk guard, 200 MB thumbnail cache) | ✅ ready |
| **Native Windows virtual webcam** (`LunaSync Virtual Camera` DirectShow, no OBS needed) | ✅ ready |
| **Live `Shooting` monitor, gimbal & Auto-Track** (`9:16 Shorts`, `.cube` 3D LUT, Histogram, Zebra) | ✅ ready |

## What it does

### One-click Wi-Fi sync and history tracking

Connect to Luna Ultra over Wi-Fi (including automatic adapter selection and optional Windows Wi-Fi join on startup) and browse everything on the camera in **Camera Gallery**. The warm amber-brown background distinguishes camera storage from your local **PC/NAS Gallery** so you never delete footage from the camera by mistake.

Luna Sync keeps a local SQLite receipt database (`history.sqlite`) keyed by file and destination. **Download new** copies only clips you have not saved before and skips clips you already reviewed and deleted from your PC or NAS. If you change your mind later, **Restore deleted** checks the Windows Recycle Bin first by exact SHA-256 hash (instant restore, zero Wi-Fi transfer) and falls back to re-downloading from the camera only when needed.

![One-click sync flow: Inspect New clips, start batch download, and track verified transfer progress in Downloads](docs/img/clip-sync.webp)

![Camera Gallery with live camera/remote battery meters, camera clock, list/timeline switch, and distinct warm amber surface](docs/img/screen-camera-gallery.png)

### Fast media player and hotkey review

Open any clip from the camera or your PC/NAS folder to review it immediately without waiting for full copies. Camera videos stream over HTTP Range (both Proxy and Original), and large photos or Live Photos (`LIV_*.jpg`) stream cleanly with smart JPEG frame slicing so you never download a 40 MB embedded motion clip just to look at a still.

All 9 playback speeds (`0.25x` to `4x`) sit on a single 1-click strip with no dropdown menu. Fullscreen hides the HUD, mouse cursor, and edge arrows automatically when idle for an unobstructed frame. The right-hand **Metadata** sidebar merges camera trailer tags (exposure mode, shutter range, ISO, white balance, EV, I-Log/Dolby Vision) with container video/audio details and keeps raw technical tags collapsed under **Technical details**.

![Fast media player in action: 1-click speed strip, favorite/select toggles, zoom, and clip switching](docs/img/clip-player.webp)

![Media player dialog showing 16:9 video stage, 9-speed strip, transport controls, and deduplicated Metadata pane](docs/img/screen-player.png)

### PC / NAS gallery and Downloads queue

Switch to **PC/NAS Gallery** to browse, filter, favorite, sort, or delete saved footage on your drive or network share (both `List` and `Timeline` grid views are supported, with `Small / Medium / Large` thumbnail sizing).

The **Downloads** tab shows every active, queued, paused, and verified transfer with live throughput, remaining time, colored status pills, and per-row or batch `Pause / Resume / Delete` controls. Interrupted Wi-Fi transfers park safely as `Transfer paused` and resume from the verified byte offset over HTTP 206 instead of starting over. A built-in disk guard keeps at least **10 GB** free on the cache drive and caps thumbnails at **200 MB** LRU without storing duplicate `.lrv` files on disk.

![Downloads queue with active transfer progress bar, queued/paused/verified badges, and temporary file review](docs/img/screen-downloads.png)

![PC/NAS Gallery in Timeline grid view with Download new, Inspect New, and Restore deleted actions](docs/img/screen-pc-gallery.png)

### Native Windows virtual webcam (no OBS required)

Open the **Webcam** tab and click **Install DirectShow** once. It registers the bundled x64 DirectShow filter (`LunaSyncVirtualCam.dll`) per-user in `HKCU` - no administrator prompt and no OBS needed. Select **`LunaSync Virtual Camera`** directly in Telegram Desktop, Zoom, Discord, Teams, Google Meet, or OBS.

- Choose `720p (Native 16:9)` or `1080p (Scaled 16:9)` and optional `Mirror output`.
- Open **`Video...`** to adjust live **Brightness**, **Contrast**, **Saturation**, and **`I-Log -> Rec.709`** conversion on both the preview and virtual camera output without altering in-camera recordings.
- Keep `Webcam` streaming live (`LIVE` badge in the sidebar) while browsing `Settings` or `PC/NAS Gallery`, or hit `REC` right inside `Webcam` to record full `4K`/`8K` video to the camera at the same time.
- **Desktop vs. laptop networking:** live video from Luna Ultra streams over Wi-Fi only (USB-C on `v1.2.7` exposes file transfer / Mass Storage only, not UVC or RNDIS). Desktop PCs connected to the internet via Ethernet work out of the box; laptops with a single Wi-Fi adapter need Ethernet or a second USB Wi-Fi adapter to stay online during video calls. The **Webcam** tab automatically checks your Windows network adapters and shows a non-blocking hint if only one Wi-Fi adapter is available.
- An optional local MPEG-TS URL is also exposed if you prefer adding the feed as an OBS Media Source.

![Webcam tab showing Streaming status, DirectShow Ready badge, 720p/1080p preset, Video adjustments, Gimbal panel, and Camera Controls](docs/img/screen-webcam.png)

### Live `Shooting` monitor, gimbal and Auto-Track

The **Shooting** tab shares the same 3-zone workspace as **Webcam** and adds camera-monitor framing and exposure tools over Wi-Fi:

- **Smooth gimbal control:** drag with the right mouse button directly on the live video, use the 2D joystick, or press `WASD` (`R` to recenter, `L` to level). Save and recall 3 gimbal presets (`A / B / C`) and adjust camera **Zoom** (`1x` to `15x`) right inside the **Gimbal** panel.
- **Auto-Track (Deep Track):** left-click on the live video to tap-focus, or drag a rectangle around any subject with the left mouse button to lock tracking on the camera.
- **Monitoring assists:** `9:16 SHORTS`, Rule of Thirds, and Crosshair framing guides, live WebGL2 **Histogram**, **Zebra** clipping overlay, and custom **`.cube` 3D LUT** preview.
- **Full exposure & shooting controls:** mode (`Video`, `PureVideo`, `Slow Motion`, `Photo`), aspect (`16:9`, `9:16`, `2.35:1`, `1:1`), resolution (`8K`/`4K`/`2.7K`/`1080p`), frame rate (`24` to `240 fps`), `Standard / I-Log / Dolby Vision`, Exposure, EV, ISO, ISO Max, Shutter, White Balance, Focus, Filter / Look, Filter Strength, Sharpness, and Face Priority.

![Live gimbal drag, Zoom inside the Gimbal panel, Video... live I-Log/Brightness adjustments, and Shooting monitor with Auto-Track](docs/img/clip-live-control.webp)

![Shooting tab showing 4K 30 fps live monitor, REC timer, 9:16 SHORTS safe zone, green Auto-Track lock box, live Histogram, and Gimbal controls](docs/img/screen-shooting.png)

## Hotkeys

### Media player

| key | action |
|---|---|
| `Space` | Play / pause |
| `Left` / `Right` | Seek backward / forward |
| `Up` / `Down` or `[` / `]` | Previous / next clip |
| `M` | Mute / unmute |
| `F` | Toggle fullscreen (auto-hides HUD & cursor when idle) |
| `S` | Select / deselect clip |
| `H` | Toggle favorite |
| `Delete` | Review delete for current clip |
| `Esc` | Exit fullscreen or close player |

### Live monitor (`Webcam` & `Shooting`)

| input | action |
|---|---|
| **Left click** on video | Tap to focus |
| **Left drag** on video | Draw `Auto-Track` box around a subject |
| **Right drag** on video | Smooth proportional gimbal pan & tilt |
| `W` / `A` / `S` / `D` | Jog gimbal tilt / pan |
| `R` / `L` | Recenter gimbal / level horizon |

## Requirements, antivirus and known limits

- **OS:** Windows 10 or Windows 11 (64-bit / x64).
- **Camera:** tested directly on **Insta360 Luna Ultra** firmware `v1.2.7` over Wi-Fi (`192.168.42.1`). Other firmware versions are untested.
- **Antivirus & SHA-256:** `LunaSync.exe`, `PersonalWifi.exe`, `LunaSyncVirtualCam.dll`, and `LunaSyncFrameFeeder.exe` are unsigned binaries built from the source in this repository. Windows SmartScreen or some antivirus engines may show a warning on first run. Verify your download against the `SHA256SUMS` file published with every release:
  ```powershell
  Get-FileHash .\LunaSync-v1.0.0-win64-portable.zip -Algorithm SHA256
  ```
- **Live stream resolution:** the Luna Ultra Wi-Fi live stream outputs native `1280x720` HEVC at ~30 fps; the `1080p` virtual webcam preset scales that live feed to `1920x1080` while on-camera recording saves at your full selected `4K`/`8K` resolution.
- **USB-C & laptop webcam networking:** hardware testing on Insta360 Luna Ultra `v1.2.7` confirmed that USB-C exposes `VID:PID 2E1A:1009` as USB Mass Storage only (no UVC webcam or RNDIS/network live-video interface). Live webcam streaming therefore uses Wi-Fi exclusively: desktop PCs on Ethernet keep internet online automatically, while single-Wi-Fi laptops need Ethernet or a second USB Wi-Fi adapter for online calls (local OBS/offline recording still works with one Wi-Fi adapter).
- **Moving the portable folder:** if you move the `LunaSync` folder after registering the virtual webcam, open **Webcam** once and click **Install DirectShow** / **Start Webcam** so the `HKCU` DLL path updates automatically.

## For developers

All application sources (Electron runtime, renderer UI, sync/importer engine, C++ DirectShow virtual camera, C++ taskbar launcher, C# Wi-Fi helper, and portable packager) live in this repository:

- `apps/luna-personal/` - Electron main process, renderer UI, native C++ `vcam` & `launcher`, and `PersonalWifi.cs`
- `apps/luna-import/` - durable download queue, HTTP 206 worker, SHA-256 receipt verifier, and safe partial cleanup
- `tools/` - deterministic portable ZIP packager (`build-portable-release.mjs`)

See **[BUILD.md](BUILD.md)** for full step-by-step build instructions on Windows. Pull requests and forks are welcome.

## Credits

See **[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)** and the `licenses/` directory for full license texts.

- **[diamondfsd/luna-ai-cut](https://github.com/diamondfsd/luna-ai-cut)** (`44e672b`, MIT) - core Electron runtime, Insta360 UCD2 TCP/BLE transport and session codec, HEVC Annex-B framing (`annexB.ts`), WebGPU live renderer, `.cube` LUT parser, and media metadata utilities.
- **[CaptRauti/LunaBridge](https://github.com/CaptRauti/LunaBridge)** (`e037b70`, Apache-2.0) - architecture and wire layout for the Windows DirectShow virtual camera (`LBR1` shared-memory NV12 frame ring + DirectShow source filter pattern, re-implemented standalone without `baseclasses` for per-user `HKCU` registration on Windows 10/11 x64), plus gimbal angle (`cmd 226`) protocol reference.
- **[FFmpeg / FFprobe](https://ffmpeg.org/)** - bundled as separate external executables (`ffmpeg.exe`, `ffprobe.exe`) for HTTP-Range thumbnails, metadata probing, MJPEG preview decoding, and DirectShow NV12 feeding.

### Inspiration - looked at, learned from, not used

These community projects documented protocol details or showed workflow ideas that helped shape Luna Sync. **No code or UI assets were copied from them:**

- **[erik-sutton95/OpenInstaCine](https://github.com/erik-sutton95/OpenInstaCine)** (`ab5f946`, Apache-2.0) - hardware-verified documentation of Luna Ultra UCD2 photography options, `VirtualRC` gimbal control, recording format enums, and `Deep Track` (`cmd 237/238`, media subtype `0x85`).
- **[Ripwords/insta360-luna-ultra-desktop](https://github.com/Ripwords/insta360-luna-ultra-desktop)** (`2d318ae`) - workflow inspiration for combining a desktop media browser with shared `Webcam` / `Shooting` live-monitor controls.
- **[iliakonnov/insta360-nas](https://github.com/iliakonnov/insta360-nas)** (`b78dddb`) - community Insta360 protobuf field-number reference.

### If you are not named here and you should be

This list is almost certainly incomplete. Work gets read, learned from, and remembered later while the author never hears about it. If something of yours belongs on this page and is missing, open an issue and it goes on.

The same applies the other way around: if you are already listed and want a credit line, description, link, or mention changed or removed, say so and it will be done without argument.

## License and legal

Luna Sync's own code is licensed under the **MIT License** - see **[LICENSE](LICENSE)**. Third-party components retain their original licenses in **[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)** and `licenses/`.

This project is not affiliated with, sponsored by, or endorsed by Insta360 or Arashi Vision Inc. Insta360 and Luna Ultra are trademarks of their respective owners.
