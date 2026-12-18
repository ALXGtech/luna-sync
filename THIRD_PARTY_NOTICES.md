# Credits & Third-Party Notices - Luna Sync by ALXGtech

This document lists all open-source code reused in **Luna Sync** as well as community projects that informed the protocol or UI approach without copying code.

## Reused Code (with Upstream Licenses)

| Project | Revision | License | What is reused |
|---|---|---|---|
| [diamondfsd/luna-ai-cut](https://github.com/diamondfsd/luna-ai-cut) | `44e672b` | MIT | Core Electron desktop runtime, Insta360 UCD2 TCP/BLE transport and session codec, HEVC Annex-B framing (`annexB.ts`), WebGPU live renderer (`LiveVideoWebGpuRenderer.ts`), `.cube` 3D LUT parser (`webgpuPreviewMath.ts`), and media/EXIF metadata utilities. Full MIT license text is preserved in `LICENSE`. |
| [CaptRauti/LunaBridge](https://github.com/CaptRauti/LunaBridge) | `e037b70` | Apache-2.0 | Architecture and wire layout for the Windows DirectShow virtual camera (`LBR1` shared-memory NV12 frame ring + COM DirectShow source filter pattern, re-implemented standalone without `baseclasses` for per-user HKCU registration on Windows 10/11 x64), plus gimbal angle (`cmd 226`) protocol reference. |
| [FFmpeg / FFprobe](https://ffmpeg.org/) | Bundled runtime | GPL / LGPL (separate external binaries) | Invoked as external executables (`ffmpeg.exe`, `ffprobe.exe`) for HTTP-Range thumbnails, metadata probing, MJPEG preview decoding, and DirectShow NV12 feeding. |

## Protocol Reference & Inspiration (No Code Copied)

These projects were studied for protocol documentation, hardware behavior, or UX workflow ideas. **No source code or assets were copied from them:**

- **[erik-sutton95/OpenInstaCine](https://github.com/erik-sutton95/OpenInstaCine)** (`ab5f946`, Apache-2.0) - Hardware-verified documentation of Insta360 Luna Ultra UCD2 photography options, `VirtualRC` gimbal control, recording resolution/aspect enums, and `Deep Track` (`cmd 237/238`, media subtype `0x85`). All TypeScript encoders/parsers in Luna Sync were written independently from the protocol notes and verified directly on Luna Ultra `v1.2.7`.
- **[Ripwords/insta360-luna-ultra-desktop](https://github.com/Ripwords/insta360-luna-ultra-desktop)** (`2d318ae`) - Inspiring approach for combining a desktop media browser, shared live-session lifecycle (`Webcam` + `Shooting`), and live camera monitor controls. **Zero code or UI assets were taken from this repository.**
- **[iliakonnov/insta360-nas](https://github.com/iliakonnov/insta360-nas)** (`b78dddb`) - Community Insta360 protobuf field-number reference (consulted as a schema reference only; not vendored).
