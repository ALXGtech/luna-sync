English | [Русский](README.ru.md) · [License (MIT)](LICENSE) · [Third-party notices](THIRD_PARTY_NOTICES.md) · [Releases](../../releases)

# Luna Sync by ALXGtech

Windows desktop app for the Insta360 Luna Ultra. Turn on the camera, open Luna Sync, and it connects over Wi-Fi on its own so you can pull your footage, review it, or use the camera as a webcam right from your PC.

- One-click Wi-Fi connect and automatic sync of new clips to your PC or NAS
- Fast media player with keyboard hotkeys, 9 playback speeds in one click, and instant streaming straight from the camera
- One-click webcam mode for Zoom, Telegram, Discord, Teams, Google Meet, or OBS
- Live shooting monitor with smooth mouse gimbal control, Auto-Track, zoom, framing guides, and full camera settings

![Luna Sync by ALXGtech - Windows desktop app for Insta360 Luna Ultra](docs/img/banner.png)

![Luna Sync overview: Camera Gallery, Media Player, Webcam mode, and Live Shooting with 9:16 Shorts guide and Auto-Track](docs/img/clip-hero.webp)

## Quick start

1. Download `LunaSync-v1.0.1-win64-portable.zip` from [Releases](../../releases) and extract the folder anywhere on your PC.
2. Open the folder and run `LunaSync.exe`.
3. Pick your media folder in Settings and connect your camera Wi-Fi once.
4. That's it, start using it.

Everything works as is on Windows 10 and Windows 11, with no installer and no background services. The one thing to know about Webcam mode: because Luna Ultra streams live video over Wi-Fi, online video calls need either a wired Ethernet connection or a second USB Wi-Fi adapter so your PC stays online at the same time. File sync, media review, live camera control, and local OBS recording all work as is on a single Wi-Fi card.

## What it does

### One-click Wi-Fi sync and history

- Connects to your Luna Ultra over Wi-Fi automatically when you open the app (or on one click in Camera Gallery).
- Copies only new clips to your PC or NAS and skips files you already saved.
- Remembers clips you reviewed and deleted from your PC so they don't download again on the next sync.
- Restores accidentally deleted clips from your Windows Recycle Bin first (instant, zero Wi-Fi transfer) and re-downloads from the camera only if they are gone from the bin.
- Picks up interrupted transfers right where they stopped if Wi-Fi drops mid-download.
- Uses a distinct warm brown surface in Camera Gallery so you always know when you're looking at camera storage vs. your PC or NAS drive.

![One-click sync flow: Inspect New clips, start batch download, and track verified transfer progress in Downloads](docs/img/clip-sync.webp)

![Camera Gallery with live camera and remote battery meters, camera clock, list/timeline switch, and distinct warm surface](docs/img/screen-camera-gallery.png)

### Fast media player

- Opens videos, large photos, and Live Photos (`LIV_*.jpg`) straight from the camera without waiting for a full copy.
- Puts all 9 playback speeds (`0.25x` to `4x`) on one bar so you switch speed in a single click.
- Auto-hides controls, edge arrows, and mouse cursor in fullscreen when your mouse is idle.
- Shows camera shooting settings (exposure, shutter range, ISO, white balance, EV, color profile) cleanly in the right sidebar, with raw tags tucked away under Technical details.

![Fast media player in action: 1-click speed strip, favorite and select toggles, zoom, and clip switching](docs/img/clip-player.webp)

![Media player dialog showing 16:9 video stage, 9-speed strip, transport controls, and Metadata sidebar](docs/img/screen-player.png)

### PC / NAS gallery and Downloads

- Browse, filter, favorite, sort, or delete saved footage on your PC or network share in either List or Timeline grid view (`Small / Medium / Large` previews).
- Track active, queued, paused, and finished transfers in Downloads with live speed, time remaining, and per-file or batch Pause, Resume, and Delete buttons.
- Keeps at least 10 GB free on your cache drive automatically and caps thumbnail cache at 200 MB.

![Downloads queue with active transfer progress bar, queued/paused/verified badges, and temporary file review](docs/img/screen-downloads.png)

![PC/NAS Gallery in Timeline grid view with Download new, Inspect New, and Restore deleted actions](docs/img/screen-pc-gallery.png)

### One-click webcam mode

Open the Webcam tab, click Install once, and pick `LunaSync Virtual Camera` directly in Telegram Desktop, Zoom, Discord, Teams, Google Meet, or OBS. It works on its own without running OBS, and also gives you a local stream URL if you'd rather pull the feed into OBS directly.

- Switch between `720p` and `1080p` output and toggle `Mirror output`.
- Open `Video...` to tweak Brightness, Contrast, Saturation, and `I-Log -> Rec.709` live color correction for your calls without affecting what the camera records.
- Keep the webcam live in the background while you check Settings or PC/NAS Gallery.
- Hit `REC` right inside Webcam to record full 4K or 8K footage to the camera while streaming.
- Built-in network check spots whether your PC has Ethernet or a second Wi-Fi card and shows a simple dismissible heads-up on single-Wi-Fi laptops (never blocks starting the camera).

![Webcam tab showing live status, output resolution preset, Video adjustments, Gimbal panel, and Camera Controls](docs/img/screen-webcam.png)

### Live shooting monitor and gimbal control

- Move the gimbal smoothly by holding right-click and dragging right on the video, using the on-screen joystick, or pressing `WASD` (`R` to recenter, `L` to level).
- Save and recall 3 gimbal angle presets (`A / B / C`) and adjust zoom (`1x` to `15x`) right inside the Gimbal panel.
- Left-click anywhere on the image to tap-focus, or left-drag a box around a subject to lock `Auto-Track` on the camera.
- Toggle `9:16 SHORTS`, Rule of Thirds, and Crosshair framing guides, live Histogram, Zebra highlights, and custom `.cube` 3D LUT previews.
- Change shooting mode (`Video`, `PureVideo`, `Slow Motion`, `Photo`), aspect ratio (`16:9`, `9:16`, `2.35:1`, `1:1`), resolution (`8K` / `4K` / `2.7K` / `1080p`), frame rate (`24` to `240 fps`), color profile (`Standard` / `I-Log` / `Dolby Vision`), Exposure, EV, ISO, ISO Max, Shutter, White Balance, Focus, Filter, Filter Strength, Sharpness, and Face Priority.

![Live gimbal drag, Zoom inside the Gimbal panel, live Video adjustments, and Shooting monitor with Auto-Track](docs/img/clip-live-control.webp)

![Shooting tab showing 4K 30 fps live monitor, REC timer, 9:16 SHORTS safe zone, Auto-Track lock box, live Histogram, and Gimbal controls](docs/img/screen-shooting.png)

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
| `Delete` | Delete current clip (with review) |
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
  Get-FileHash .\LunaSync-v1.0.1-win64-portable.zip -Algorithm SHA256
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
