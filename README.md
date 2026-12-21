# Caps

Offline Windows and macOS (Apple Silicon) caption editing and generation using WhisperX. Supported models: Large v3 Turbo and Small. Retired Canary code and Smart Mode tools/instructions are archived under docs/archive, outside the active application path.

Download and run the Windows **Setup-x64.exe** or macOS **Caps-\<version\>-arm64.dmg** from [GitHub Releases](https://github.com/klyde1101/Caps/releases). Setup downloads and verifies its runtime data automatically and adds Caps to the Start menu. On macOS, drag **Caps.app** to `/Applications`; on first launch, Caps downloads and SHA-256 verifies the Apple Silicon WhisperX runtime and FFmpeg into `~/Library/Application Support/Caps/`. Because macOS builds are ad-hoc signed (not Apple-notarized), macOS Gatekeeper may report that `"Caps" is damaged and can't be opened` after downloading via a browser — clear the quarantine flag once in Terminal with `xattr -cr /Applications/Caps.app` (or allow it in **System Settings > Privacy & Security** if prompted). On first use, download a speech model in Settings; Caps also installs the shared speech resources before generation. No separate portable distribution is offered.

## Distribution layout

Keep Caps.exe, dist/, models/, and whisperx/ together in a writable folder. Caps.exe is a Windows GUI launcher, not a batch file. It starts its exact versioned runtime under dist/app-<build-id>. Never remove ICU, snapshots, DLLs, locales or resources from a runtime.

Settings and logs live under data/. Outputs are saved beside source media. Models are installed into models/ through Settings, with resumable downloads, retry and cancellation. Keep English alignment data, NLTK resources, CPU/CUDA runtimes and shared FFmpeg installed.

## Processing

Automatic prioritizes the selected NVIDIA GPU when available VRAM and RAM meet the model budget. Otherwise it selects CPU when system RAM allows. Recognized CUDA initialization or out-of-memory failures retry the queue on CPU once. Explicit CUDA selection reports failure instead of silently switching devices. Memory estimates are admission checks, not guarantees.

The desktop queue reuses one recognition process for compatible files, transcribes the waiting files, releases recognition weights, then aligns and exports. Recognition batch size is 1 in the queue. CLI transcription uses its separate batching path.

## Caption exports

SRT filenames reflect the selected orientation (`clip_9X16.srt`, `clip_4X5.srt`, or `clip_16X9.srt`). The desktop uses Proxima Nova Semibold at 60px to calculate caption layout. In the review screen, select a caption to edit its text, start time, or end time, then choose **Save changes** to update the SRT.

## Caption editing

Open generated captions beside local video/audio playback. Save corrections preserves timestamps and drafts on failure. Windows saves acquire an exclusive file handle, validate the expected bytes under the lock, and deny external writes and replacement until completion. A flushed .caps-recovery copy protects the original during writing. On an abrupt system/process failure, preserve that recovery copy before retrying; it can restore the original if the SRT was interrupted. Busy or changed files reject the save and preserve editor drafts.

## Development

Use Node.js 20 or newer, npm ci, npm test, and npm run desktop. npm start runs the CLI. The standalone model installer accepts small and large-v3-turbo. Source assets, scripts, tests and runtime overlays belong in Git; models, runtimes, builds, logs and personal media do not.

Fresh runtime assembly: run scripts/bootstrap-whisperx-runtime.ps1 with uv installed. Pinned environments and the vendored WhisperX Python overlay preserve the current progress and offline-alignment APIs. Building requires network access and has not yet been verified on a clean machine. English alignment/NLTK model data must also be provisioned.

Build the folder application with `npm run package:win`. The package is checked against source before publication. Calling `scripts/package-win.ps1` directly without `-Folder` creates a portable EXE instead.

To assemble the full release, run `scripts/build-speech-resources.py` with the bundled Python first, rebuild the folder application so it includes the generated speech-resource manifest, then run `scripts/build-release.py --seven <path-to-7za.exe>`. This produces Setup, its runtime data, shared speech resources, and checksums in `dist/release/`. Use `--prepared-parts` to rebuild Setup from existing numbered Runtime ZIP parts without recompressing them. After testing, commit and push the matching sources to main, then run `scripts/publish-release.ps1` with an authenticated GitHub CLI. Publishing verifies every local and uploaded checksum before making the release available; rerun the publisher to resume an interrupted draft.

Every successful EXE rebuild runs guarded project cleanup after package verification. It keeps only the current release (plus any older build still in use), removes the legacy rollback launcher and unused recognized build folders, and clears only `data/runtime-verification`, `data/uv-cache`, and `data/electron-probe-runtime`. Settings, media, models, working Python runtimes, test evidence, source code, and development dependencies are retained. Failed builds do not trigger this cleanup. Preview cleanup with `node scripts/clean-project.mjs`; apply it with `--apply`. The latest cleanup report is saved to `data/logs/project-cleanup.json`.

## Troubleshooting

Startup stages and failures are recorded in data/startup.log and data/launch.log (when `CAPS_DEBUG_TIMING=1` is set for `startup.log`). The launcher waits up to 30 seconds for the application window readiness signal. A failure before main-entry can originate in native Electron initialization; preserve logs and crash dumps before changing the runtime. The 1.0.0 release has passed installer extraction, launcher/window startup, CPU/CUDA runtime import, and speech-resource integrity checks on the build machine.

If a model cannot fit, choose a smaller model or CPU. If playback is unavailable, caption text can still be edited; use H.264/AAC MP4 for broad playback compatibility. Subtitle-only inputs do not require transcription models.

## Security

Renderer sandboxing and context isolation remain enabled, with validated IPC and a restrictive CSP. Model downloads use allowlisted repositories and staged verification. No media upload is required. This repository audit does not replace a dependency vulnerability review.

## Release checklist

Run unit/regression tests, verify packaged files, launch the EXE outside the managed runner, test real CPU/CUDA media transcription, cancel/retry a model download, and edit/save captions. Keep the current build; successful rebuilds replace the launcher without creating a rollback copy. Do not remove runtime data as temporary build output.

Installer identity is configured in `build/publisher.json`. The installer displays a GitHub mark and klyde1101 and uses that username in file properties and the Windows installed-app entry. This metadata is separate from Authenticode signing: the release remains unsigned, so Windows security prompts still say “Unknown publisher.” See [Windows signing](docs/windows-signing.md). Preview the installer without installing with `Setup-x64.exe --preview welcome` (also `download`, `verify`, `extract`, `complete`, or `error`).

## Updates and legal notices

Windows Settings > Apps > Caps > Uninstall opens the graphical uninstaller, styled to match Setup. It removes installed app/runtime files, including files tracked by later app updates, and keeps settings, downloaded models, and personal files. Close Caps before uninstalling; locked files show an error with a retry action. Run the new Setup once on an older installation to replace its PowerShell uninstall entry. Uninstaller previews accept `Uninstall-Caps.exe --preview welcome`, `remove`, `complete`, or `error` without deleting files.

Updater-enabled folder builds check GitHub Releases automatically and apply compatible app-only updates after normal exit. Settings > Updates includes a manual check and an immediate automatic-update opt-out. Users of an older release must install an updater-enabled build once. See [update release instructions](docs/app-updates.md).

Original Caps code is licensed under [MIT](LICENSE). Privacy Policy, Terms of Use, supplemental EULA, Disclaimer and dependency notices are available offline under Settings > Legal. Private privacy requests can be sent to klyde.penus1101@gmail.com. See [legal maintenance and outstanding release review](docs/legal-maintenance.md) for third-party redistribution requirements.

## Version history

- **1.0.0**: Official 1.0.0 release with Custom Caption (Karaoke) Studio and MP4 export, Premiere-style inspector, consolidated Studio UI, background WhisperX worker pre-warming, LRU preview cache eviction, and hardened IPC, export, and shutdown safeguards.
- **1.0.0-beta.3**: Waits for the update installer to finish after closing the window (fixing a shutdown timing issue that could leave downloaded updates pending) and reports update installation failures with details in Settings > Updates. See [beta.3 notes](docs/release-1.0.0-beta.3.md).
- **1.0.0-beta.2**: Added millisecond-precision start/end timing edits in the caption review screen with live playback updates, and simplified exports to SRT-only (leaving any previous TTML files untouched). See [beta.2 notes](docs/release-1.0.0-beta.2.md).
- **1.0.0-beta.1** (first beta candidate): WhisperX Turbo/Small, live queues, caption editor, Settings, Automatic fallback, startup diagnostics, app updates, offline legal documents, graphical uninstall and the pre-testing fixes. See [release checks](docs/release-checks.md) for remaining publication work.
