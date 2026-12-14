# Caps 1.0.0 for Windows x64

**[Download Caps 1.0.0 Setup](https://github.com/klyde1101/Caps/releases/download/v1.0.0/Caps-1.0.0-Setup-x64.exe)**

Offline Windows caption generation and editing powered by WhisperX, now with Custom Caption (Karaoke) MP4 export and a consolidated Studio UI.

## Features
- **Custom Caption Studio & MP4 Export:** Added 14 caption templates, 5 word-level animations (`karaoke-fill`, `word-highlight`, `pop-bounce`, `highlight-box`, `word-reveal`), word-timing reconciliation, ASS subtitle compilation, and bundled FFmpeg MP4 rendering with live Canvas 2D preview and virtual timeline playback for `.srt` files.
- **Typography, Color & Output Controls:** Added installed PC font enumeration and search, an HSV background color wheel picker, custom output filename suffixes, and direct `.srt` opening for editing.
- **Legal Notices Pagination:** Added paginated third-party notices in **Settings > Legal**.

## Performance
- **Background Engine Pre-warming:** Pre-warms WhisperX Python imports (0 VRAM) after window reveal, attaches job acquisition to in-flight pre-warms, extends warm worker idle TTL to 10 minutes, and reports `starting-engine` and `loading-model` progress sub-states.
- **Batched Diagnostics & Cache Eviction:** Batched runtime resolution across media jobs, added 512 MB LRU eviction and orphan `.partial.mp4` cleanup to the media preview cache, and gated `startup.log` / `[CapsTiming]` stderr logs behind `CAPS_DEBUG_TIMING=1`.

## Fixes
- **VRAM & Fallback Accuracy:** Switched GPU VRAM budgets from GiB to decimal GB, aligned the CPU fallback cache key to `default` compute type, and refreshed diagnostics on window focus.
- **Export, IPC & Shutdown Hardening:** Added strict karaoke style/cue/metrics IPC validation, output path and symlink/writability checks before FFmpeg export, `OPEN_SRT` file and size checks, deleted-cue reconciliation in `preview-store`, and unified `will-quit` shutdown awaiting active FFmpeg process-tree termination.
- **Windows Caption Saves:** Removed unused `.tmp` file creation during Windows locked caption saves.

## UI
- **Consolidated Studio Stylesheets:** Replaced legacy fragmented CSS with unified Graphite + Blurple (`#7289DA`) tokens and screen stylesheets (`base.css`, `ready.css`, `processing.css`, `review.css`, `karaoke.css`, `settings.css`).
- **Premiere-Style Inspector & Accessibility:** Added the collapsible Karaoke inspector, orientation-aware review workspace, icon button `aria-label`s, `:focus-visible` rings, improved disabled button contrast, and `prefers-reduced-motion` support.
- **Branding & Installer Refresh:** Updated the Caps app icon/SVG and aligned the Windows installer/uninstaller skin with the Studio palette.

## Update from an earlier beta
Open **Settings > Updates** and choose **Check for updates**. When 1.0.0 is ready, close Caps normally, allow the installation to finish, then reopen it. If your earlier version still reopens without applying the update, run **Caps-1.0.0-Setup-x64.exe** over your existing installation. The update keeps your speech models, settings, and caption files.

## New installations
Download and run **Caps-1.0.0-Setup-x64.exe**. Setup downloads and verifies its runtime data automatically. For an offline install, keep Setup and its numbered runtime parts together. The app and Setup are unsigned, so Windows may show an Unknown Publisher warning.
