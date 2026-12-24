English | [Русский](README.ru.md) · [License (MIT)](LICENSE) · [Third-party notices](THIRD_PARTY_NOTICES.md) · [Releases](../../releases)

# Luna Sync by ALXGtech

Windows desktop app for the Insta360 Luna Ultra. Turn on the camera, open Luna Sync, and it connects over Wi-Fi on its own so you can pull your footage, review it, or use the camera as a webcam right from your PC.

- System-wide camera status bar on every tab: live battery, internal storage (`free / total GB`), SD card state (`no SD` or capacity), and one-click Connect / Reconnect
- One-click Wi-Fi connect and automatic sync of new clips to your PC or NAS, with unified `16:9` thumbnails, duration, and size across every list and dialog
- Fast media player and photo viewer with keyboard hotkeys, 9 video speeds in one click, full-frame photo culling (double-click `200%` / wheel up to `600%`, 2-frame prefetch, EXIF on large photos), instant streaming straight from the camera, plus video duration badges and hover scrubbing in Camera Gallery
- One-click webcam mode for Zoom, Telegram, Discord, Teams, Google Meet, or OBS with full camera-control parity (`Auto | PRO`, `Rec Format...`, Focus Peaking, `Color`, `Gimbal`, and LUTs)
- Live shooting monitor with `Auto | PRO` exposure dock (1/3-stop ISO `100..6400`), real-time GPU Focus Peaking, built-in `Recent clips` player, one-click `Resume last position`, smooth mouse gimbal control, Auto-Track, zoom, and framing guides

![Luna Sync by ALXGtech - Windows desktop app for Insta360 Luna Ultra](docs/img/banner.png)

![Luna Sync overview: Camera Gallery, Media Player, Webcam mode, and Live Shooting with 9:16 Shorts guide and Auto-Track](docs/img/clip-hero.webp)

## Quick start

1. Download `LunaSync-v1.1.1-win64-portable.zip` from [Releases](../../releases) and extract the folder anywhere on your PC.
2. Open the folder and run `LunaSync.exe`.
3. Pick your media folder in Settings (or keep the default `Videos\LunaSync`) and connect your camera Wi-Fi once.
4. That's it, start using it.

Everything works as is on Windows 10 and Windows 11, with no installer and no background services. The one thing to know about Webcam mode: because Luna Ultra streams live video over Wi-Fi, online video calls need either a wired Ethernet connection or a second USB Wi-Fi adapter so your PC stays online at the same time. File sync, media review, live camera control, and local OBS recording all work as is on a single Wi-Fi card.

## What it does

### System-wide camera bar and Wi-Fi sync

- Stays pinned across all 6 tabs with live camera battery (including USB charging status), internal storage (`free / total GB` + fill bar), SD card state (`no SD` or capacity), and one-click Connect / Reconnect / Disconnect.
- Connects to your Luna Ultra over Wi-Fi automatically when you open the app (or on one click from any tab).
- Copies only new clips to your PC or NAS using fast O(1) archive checks, skips files you already saved, and displays a clear summary in `PC/NAS Gallery` when no new files remain on the camera.
- `Inspect New` includes Photos / Videos filter toggles so you can pull only videos or only photos in one click.
- Safe camera deletion for verified clips and standalone `IMG_*.jpg` photos (with an explicit confirmation checkbox when deleting unsaved files, while keeping RAW `.dng`, `JPG + DNG` pairs, `LIV_*`, and active `Downloads` protected).
- Remembers clips you reviewed and deleted from your PC so they don't download again on the next sync.
- Restores accidentally deleted clips from your Windows Recycle Bin first (instant, zero Wi-Fi transfer) and re-downloads from the camera only if they are gone from the bin.
- Picks up interrupted transfers right where they stopped if Wi-Fi drops mid-download.
- Uses a distinct warm brown surface in Camera Gallery so you always know when you're looking at camera storage vs. your PC or NAS drive.

![One-click sync flow: Inspect New clips, start batch download, and track verified transfer progress in Downloads](docs/img/clip-sync.webp)

![Camera Gallery with system-wide battery and storage bar, video duration badges, list/timeline switch, and distinct warm surface](docs/img/screen-camera-gallery.png)

### Fast media player and Camera Gallery parity

- Opens videos, large photos, and Live Photos (`LIV_*.jpg`) straight from the camera without waiting for a full copy, with a dedicated photo viewer mode (no forced `16:9` pillarbox bars on `4:3`/portrait photos, compact photo controls, double-click `Fit <-> 200%` at cursor, wheel zoom up to `600%`, and 2-frame background prefetch).
- Shows video duration badges in both Timeline and List views inside Camera Gallery, and plays live hover scrubbing over camera videos without downloading `.lrv` files to disk.
- Puts all 9 playback speeds (`0.25x` to `4x`) on one bar so you switch speed in a single click.
- Auto-hides controls, edge arrows, and mouse cursor in fullscreen when your mouse is idle.
- Shows camera shooting settings (exposure, shutter range, ISO, white balance, EV, color profile) cleanly in the right sidebar - including EXIF metadata on `> 4 MB` camera photos - with raw tags tucked away under Technical details.

![Fast media player in action: 1-click speed strip, favorite and select toggles, zoom, and clip switching](docs/img/clip-player.webp)

![Media player dialog showing 16:9 video stage, 9-speed strip, transport controls, and Metadata sidebar](docs/img/screen-player.png)

### PC / NAS gallery, Downloads, and unified media lists

- Every list and review dialog across the app (`Recent clips`, `Downloads`, `Inspect New`, `Restore deleted`, `Review Save`, `Delete from camera`, `Cancel downloads`, `Review temporary files`, and Gallery `List` view) displays a `16:9` thumbnail, Photo/Video icon, duration, file size, and local capture time.
- Browse, filter, favorite, sort, or delete saved footage on your PC or network share in either List or Timeline grid view (`Small / Medium / Large` previews).
- Track active, queued, paused, and finished transfers in Downloads with marquee drag selection, `Start queued (N)` / `Resume all (N)` actions, live speed, time remaining, and per-file or batch Pause, Resume, and Delete buttons.
- Keeps at least 10 GB free on your cache drive automatically and caps thumbnail cache at 200 MB.

![Downloads queue with system-wide camera bar, 16:9 media thumbnails, active progress bar, and queued/paused/verified badges](docs/img/screen-downloads.png)

![PC/NAS Gallery in Timeline grid view with Download new, Inspect New, and Restore deleted actions](docs/img/screen-pc-gallery.png)

### One-click webcam mode (full camera-control parity)

Open the Webcam tab, click Install once, and pick `LunaSync Virtual Camera` directly in Telegram Desktop, Zoom, Discord, Teams, Google Meet, or OBS. It works on its own without running OBS, and also gives you a local stream URL if you'd rather pull the feed into OBS directly.

- Shares the exact same camera controls and monitor assists as Shooting: `Auto | PRO` exposure dock, `Rec Format...` popover (`Mode`, `Aspect`, `Resolution`, `FPS`), `Color` (`Standard` / `I-Log` / `Dolby`), `Gimbal` panel, framing guides, `Hist`, `Zebra`, `Peak` Focus Peaking, and custom `.cube` 3D LUTs.
- Switch between `720p` and `1080p` output and toggle `Mirror output`.
- Open `Video...` to tweak Brightness, Contrast, Saturation, and `I-Log -> Rec.709` live color correction for your calls without affecting what the camera records.
- Keep the webcam live in the background while you check Settings or PC/NAS Gallery.
- Hit `REC` right inside Webcam (neutral grey when idle, bright blinking red while recording) to record full 4K or 8K footage to the camera while streaming.
- Built-in network check spots whether your PC has Ethernet or a second Wi-Fi card and shows a simple dismissible heads-up on single-Wi-Fi laptops (never blocks starting the camera).

![Webcam tab showing live status, output resolution preset, Rec Format popover, Video adjustments, Auto/PRO camera controls, and Gimbal panel](docs/img/screen-webcam.png)

### Live shooting monitor, Auto | PRO, Focus Peaking, and Recent clips

- Switch between `Auto` (`EV`, `Auto ISO Max`, `Face Priority`) and `PRO` (`1/3`-stop manual ISO `100..6400`, extended shutter `1/5..1/8000`, Kelvin white balance `2000K..10000K`, `Sharpness`, and one-click `Reset to Auto`).
- Enable real-time GPU **Focus Peaking** (`Peak` + `Low / Med / High`, bright green overlay on the monitor only, coexists with `Zebra` and 3D `.cube` LUTs).
- Open **Recent clips** straight from the top Shooting bar to review, scrub at 9 speeds, or delete just-recorded takes without leaving Shooting or folding the gimbal.
- Click the amber **Resume last position** button to return the gimbal angle, zoom, and camera settings to your previous shooting setup in one click.
- Unmistakable **REC** button: strictly neutral grey when idle, bright blinking red with a live recording timer when active.
- Move the gimbal smoothly by holding right-click and dragging right on the video, using the on-screen joystick, or pressing `WASD` (`R` to recenter, `L` to level), save 3 angle presets (`A / B / C`), adjust zoom (`1x` to `15x`), tap to focus, and left-drag to lock `Auto-Track`.

![Live gimbal drag, Zoom inside the Gimbal panel, live Video adjustments, and Shooting monitor with Auto-Track](docs/img/clip-live-control.webp)

![Shooting tab showing system-wide storage bar, PRO exposure dock with 1/3-stop ISO, Focus Peaking, Resume last position, 9:16 SHORTS guide, Auto-Track lock, and live REC](docs/img/screen-shooting.png)

![Recent clips modal right inside Shooting: 16:9 thumbnail clip list on the left and full 9-speed media player with Delete from camera on the right](docs/img/screen-recent-clips.png)

## Hotkeys

### Media player

| key | action |
|---|---|
| `Space` | Play / pause |
| `Left` / `Right` | Seek backward / forward |
| `Up` / `Down` or `[` / `]` | Previous / next clip |
| `M` | Mute / unmute |
| `F` | Toggle fullscreen |
| `S` | Select / deselect clip |
| `H` | Toggle favorite |
| `Delete` | Delete current clip or standalone photo (with review) |
| Double-click / wheel (photo) | Toggle `Fit <-> 200%` zoom at cursor / zoom up to `600%` |
| `Esc` | Exit fullscreen or close player |

### Live monitor (Webcam & Shooting)

| input | action |
|---|---|
| Left click on video | Tap to focus |
| Left drag on video | Draw `Auto-Track` box around a subject |
| Right drag on video | Smooth gimbal pan and tilt |
| `W` / `A` / `S` / `D` | Move gimbal tilt and pan |
| `R` / `L` | Recenter gimbal / level horizon |

## Technical details and known limits

- Tested on Windows 10 and Windows 11 (64-bit / x64) with Insta360 Luna Ultra firmware `v1.2.7` over Wi-Fi (`192.168.42.1`). Other firmware versions haven't been tested.
- Sync reliability: history lives in a local SQLite receipt database (`history.sqlite`) inside the portable folder. Interrupted transfers resume by byte offset over HTTP 206, completed copies are checked with SHA-256, and Recycle Bin restore matches exact file hashes before falling back to Wi-Fi.
- Live Photo streaming: for `LIV_*.jpg` files, Luna Sync slices only the still JPEG frame over HTTP Range instead of downloading the full embedded video clip.
- Virtual webcam internals: the bundled x64 DirectShow filter (`LunaSyncVirtualCam.dll` + `LunaSyncFrameFeeder.exe`) registers per-user in `HKCU`, so it needs no admin prompt or UAC. If you move the unpacked `LunaSync` folder to a new location later, open Webcam once and click Install / Start Webcam to refresh the `HKCU` path.
- Live stream resolution: Luna Ultra sends native `1280x720` HEVC at ~30 fps over Wi-Fi. The `1080p` webcam preset scales that feed to `1920x1080`, while parallel on-camera recording saves at your full chosen 4K or 8K resolution.
- Why webcam mode uses Wi-Fi (USB-C limit on `v1.2.7`): hardware probing confirmed that Luna Ultra `v1.2.7` exposes `VID:PID 2E1A:1009` over USB-C as USB Mass Storage only, with no UVC webcam or RNDIS/network live-video interface.
- Antivirus and checksums: `LunaSync.exe`, `PersonalWifi.exe`, `LunaSyncVirtualCam.dll`, and `LunaSyncFrameFeeder.exe` are unsigned binaries built from the source in this repo, so Windows SmartScreen or some antivirus tools may warn on first run. You can check your download against `SHA256SUMS` from the release:
  ```powershell
  Get-FileHash .\LunaSync-v1.1.1-win64-portable.zip -Algorithm SHA256
  ```

## For developers

All sources live in this repository (Electron main/renderer app, sync engine, C++ DirectShow virtual camera and taskbar launcher, C# Wi-Fi helper, and portable ZIP packager):

- `apps/luna-personal/` - Electron app, UI, native C++ `vcam` and `launcher`, `PersonalWifi.cs`
- `apps/luna-import/` - download queue, HTTP 206 worker, SHA-256 receipt checker, and partial cleanup
- `tools/` - portable ZIP packager (`build-portable-release.mjs`)

See [BUILD.md](BUILD.md) for Windows build steps. Pull requests and forks are welcome.

## Credits

Full license texts are in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) and `licenses/`.

- [diamondfsd/luna-ai-cut](https://github.com/diamondfsd/luna-ai-cut) (`44e672b`, MIT) - Electron runtime base, Insta360 UCD2 TCP/BLE transport and session codec, HEVC Annex-B framing (`annexB.ts`), WebGPU live renderer, `.cube` LUT parser, and media metadata helpers.
- [CaptRauti/LunaBridge](https://github.com/CaptRauti/LunaBridge) (`e037b70`, Apache-2.0) - `LBR1` shared-memory NV12 frame ring layout and DirectShow filter architecture (re-implemented standalone without `baseclasses` for per-user `HKCU` registration on Windows 10/11 x64), plus gimbal angle (`cmd 226`) reference.
- [FFmpeg / FFprobe](https://ffmpeg.org/) - bundled as separate external executables (`ffmpeg.exe`, `ffprobe.exe`) for HTTP-Range thumbnails, metadata probing, MJPEG preview decoding, and DirectShow NV12 feeding.

### Inspiration and protocol references (no code copied)

- [erik-sutton95/OpenInstaCine](https://github.com/erik-sutton95/OpenInstaCine) (`ab5f946`, Apache-2.0) - hardware-verified notes on Luna Ultra UCD2 shooting options, `VirtualRC` gimbal control, recording format enums, and `Deep Track` (`cmd 237/238`, media subtype `0x85`).
- [Ripwords/insta360-luna-ultra-desktop](https://github.com/Ripwords/insta360-luna-ultra-desktop) (`2d318ae`) - workflow inspiration for combining a media browser with shared Webcam and Shooting controls.
- [iliakonnov/insta360-nas](https://github.com/iliakonnov/insta360-nas) (`b78dddb`) - community Insta360 protobuf field-number reference.

If your work belongs in this list and is missing, open an issue and I'll add it. If you're listed and want any line changed or removed, say so and it'll be updated right away.

## License

Luna Sync's own code is under the MIT License ([LICENSE](LICENSE)). Third-party components keep their original licenses in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) and `licenses/`.

This project isn't affiliated with, sponsored by, or endorsed by Insta360 or Arashi Vision Inc. Insta360 and Luna Ultra are trademarks of their respective owners.
