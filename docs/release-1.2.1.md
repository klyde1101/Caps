# Caps 1.2.1

- Added a compact **topbar update pill** and **Updates** tab badge dot whenever an update is available, ready to install, just installed, or needs attention — clicking jumps straight to **Settings > Updates**.
- Added one-click **Restart to update** when an update is ready (respecting active caption-job and unsaved-edit close guards, installing, and relaunching Caps automatically), plus a dismissible **Updated to Caps X.Y.Z** confirmation on next launch.
- Improved **Settings > Updates** with sanitized **What's new** release notes and release dates, transferred MB download progress with a **Cancel** button, a **Download update** confirmation step when automatic updates are off, a last-checked timestamp, and a direct **Open release page** / **Download full installer** button.
- Added GitHub Releases **ETag (`304 Not Modified`) caching** to avoid rate limits, quiet offline background-check handling, automatic retries for transient download drops, resilient registry updates in `apply-update.ps1`, and clean-boot pruning of old `dist/app-*` runtimes to reclaim disk space.
- Added initial **macOS** desktop support, including platform-aware runtime/FFmpeg resolution, macOS font discovery, guided macOS runtime setup, and link-only update notifications pointing to GitHub Releases.
