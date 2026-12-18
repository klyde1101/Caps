// Renders captions-only karaoke MP4 videos on a solid/chroma-key background
// using Caps's bundled FFmpeg (lavfi color source + libass + h264_nvenc/libx264).

import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { access, lstat, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, extname, isAbsolute, join, resolve } from 'node:path';
import { ffmpegExecutable, terminateProcessTree } from '../whisperx-runner.js';
import { mediaDuration } from '../media-duration.js';
import { CaptionJobError, ERROR_CODES, cancelledError } from '../errors.js';
import { generateKaraokeAss } from './ass-generator.js';
import { karaokeResolution, normalizeKaraokeStyle } from './templates.js';

const NVENC_FAILURE_PATTERNS = [
  /^(?:Cannot|Could not|Failed to) load (?:nvcuda\.dll|libcuda\.so|nvencodeapi(?:64)?\.dll|libnvidia-encode\.so)\b/i,
  /^Could not dynamically load CUDA\b/i,
  /^Unknown encoder ['"]h264_nvenc['"]/i,
  /^(?:Driver does not support the required NVENC API version|The minimum required NVIDIA driver for NVENC is|CUDA driver version is insufficient)\b/i,
  /^No (?:CUDA |NVENC )?capable devices found\b/i,
  /^Requested GPU \d+, but only \d+ GPUs are available\b/i,
  /^Provided device doesn't support required NVENC features\b/i,
  /^(?:OpenEncodeSessionEx|(?:NvEnc)?InitializeEncoder) failed\b/i,
  /^(?:cu\w+\([^)]*\) failed\s*(?:->|:)\s*)?CUDA_ERROR_[A-Z0-9_]+\b/i
];

const VIDEOTOOLBOX_FAILURE_PATTERNS = [
  /^Unknown encoder ['"]h264_videotoolbox['"]/i,
  /Error: cannot create compression session/i,
  /Error initializing output stream.*h264_videotoolbox/i,
  /VTCompressionSession/i
];

function findHardwareEncoderFailure(encoder, stderr) {
  const patterns = encoder === 'h264_videotoolbox' ? VIDEOTOOLBOX_FAILURE_PATTERNS : NVENC_FAILURE_PATTERNS;
  return stderr.split(/\r?\n/).find(line => {
    // Match the diagnostic itself. Encoder names can also appear in unrelated error context.
    const diagnostic = line.trimStart().replace(/^(?:\[[^\]]+\][ \t]*)+/, '');
    return patterns.some(pattern => pattern.test(diagnostic));
  });
}

export function escapeFfmpegFilterPath(filePath) {
  // FFmpeg parses the option value and the surrounding filtergraph separately.
  const optionValue = String(filePath).replace(/[\\':]/g, '\\$&');
  return optionValue.replace(/[\\'[\],;]/g, '\\$&');
}

export async function exportKaraokeMp4({
  cues,
  style: rawStyle = {},
  orientation = '9:16',
  outputPath,
  inputPath,
  durationSeconds,
  wordMetrics,
  device = 'auto',
  deviceIndex = 0,
  signal,
  onProgress = () => {},
  onLog = () => {}
}, dependencies = {}) {
  if (!Array.isArray(cues) || !cues.length) {
    throw new CaptionJobError(ERROR_CODES.INVALID_INPUT, 'At least one caption cue is required to export a karaoke video.');
  }
  if (!outputPath || typeof outputPath !== 'string' || !isAbsolute(outputPath) || extname(outputPath).toLowerCase() !== '.mp4') {
    throw new CaptionJobError(ERROR_CODES.INVALID_INPUT, 'Karaoke video output path must be an absolute .mp4 path.');
  }
  if (inputPath && typeof inputPath === 'string') {
    const left = resolve(inputPath);
    const right = resolve(outputPath);
    const same = process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right;
    if (same) {
      throw new CaptionJobError(ERROR_CODES.INVALID_INPUT, 'Karaoke output path must be different from the input media file.');
    }
  }
  if (signal?.aborted) throw cancelledError(signal.reason);

  const outputDir = dirname(outputPath);
  const checkLstat = dependencies.lstat ?? lstat;
  const checkAccess = dependencies.access ?? access;
  const dirInfo = await checkLstat(outputDir).catch(() => null);
  if (!dirInfo || dirInfo.isSymbolicLink() || !dirInfo.isDirectory()) {
    throw new CaptionJobError(ERROR_CODES.OUTPUT_UNWRITABLE, 'The karaoke output folder does not exist or is not a safe directory.');
  }
  try {
    await checkAccess(outputDir, constants.W_OK);
  } catch (error) {
    throw new CaptionJobError(ERROR_CODES.OUTPUT_UNWRITABLE, `The karaoke output folder is not writable: ${error.message}`, { cause: error });
  }
  const existingTarget = await checkLstat(outputPath).catch(() => null);
  if (existingTarget && (existingTarget.isSymbolicLink() || !existingTarget.isFile())) {
    throw new CaptionJobError(ERROR_CODES.OUTPUT_UNWRITABLE, 'The karaoke output path cannot overwrite a directory or symbolic link.');
  }

  const style = normalizeKaraokeStyle(rawStyle);
  const { width, height } = karaokeResolution(orientation);
  const isSrtInput = !inputPath || extname(inputPath).toLowerCase() === '.srt';

  const lastCueEndSec = cues.reduce((max, cue) => Math.max(max, (cue.end ?? 0) / 1000), 0);
  let resolvedDuration = Number.isFinite(durationSeconds) && durationSeconds > 0 ? durationSeconds : undefined;
  if (!resolvedDuration && !isSrtInput) {
    const inspectDuration = dependencies.mediaDuration ?? mediaDuration;
    resolvedDuration = await inspectDuration(inputPath, signal).catch(() => undefined);
  }
  const totalDuration = Math.max(1, resolvedDuration ?? 0, lastCueEndSec + 0.5);

  const assContent = generateKaraokeAss(cues, style, { orientation, width, height, wordMetrics });
  const tempDir = await mkdtemp(join(tmpdir(), 'caps-karaoke-'));
  const assPath = join(tempDir, 'karaoke.ass');
  const tempOutputPath = join(dirname(outputPath), `.${basename(outputPath)}.${process.pid}-${randomUUID()}.tmp.mp4`);

  const platform = dependencies.platform ?? process.platform;
  const ffmpeg = dependencies.ffmpeg ?? ffmpegExecutable({ platform });
  const startProcess = dependencies.spawn ?? spawn;
  const terminate = dependencies.terminate ?? terminateProcessTree;

  try {
    await writeFile(assPath, assContent, 'utf8');
    if (signal?.aborted) throw cancelledError(signal.reason);

    const bgHex = style.backgroundColor.replace(/^#/, '');
    const attachAudio = style.includeAudio && !isSrtInput;
    const buildArgs = (encoder) => {
      const args = [
        '-nostdin', '-hide_banner', '-y',
        '-f', 'lavfi',
        '-i', `color=c=0x${bgHex}:s=${width}x${height}:r=${style.fps}:d=${totalDuration.toFixed(3)}`
      ];
      if (attachAudio) {
        args.push('-i', inputPath, '-map', '0:v:0', '-map', '1:a:0?');
      } else {
        args.push('-map', '0:v:0', '-an');
      }
      args.push('-vf', `ass=filename=${escapeFfmpegFilterPath(assPath)}`);
      if (encoder === 'h264_nvenc') {
        args.push('-c:v', 'h264_nvenc', '-preset', 'p4', '-rc', 'vbr', '-cq', '18', '-b:v', '0', '-pix_fmt', 'yuv420p');
        if (Number.isInteger(deviceIndex) && deviceIndex >= 0) args.push('-gpu', String(deviceIndex));
      } else if (encoder === 'h264_videotoolbox') {
        args.push('-c:v', 'h264_videotoolbox', '-q:v', '65', '-pix_fmt', 'yuv420p');
      } else {
        args.push('-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p');
      }
      if (attachAudio) {
        args.push('-c:a', 'aac', '-b:a', '192k', '-shortest');
      }
      args.push('-movflags', '+faststart', '-progress', 'pipe:1', '-nostats', tempOutputPath);
      return args;
    };

    const runFfmpeg = (encoder) => new Promise((resolvePromise, reject) => {
      const child = startProcess(ffmpeg, buildArgs(encoder), { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      let stderrTail = '';
      let stdoutBuffer = '';
      let settled = false;

      let resolveChildClosed;
      const childClosed = new Promise((done) => { resolveChildClosed = done; });
      const markChildClosed = () => { resolveChildClosed?.(); resolveChildClosed = undefined; };

      const finish = (err) => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener('abort', onAbort);
        if (err) reject(err);
        else resolvePromise();
      };

      const onAbort = () => {
        Promise.resolve(terminate(child))
          .catch(() => {})
          .then(() => new Promise((done) => {
            const timer = setTimeout(() => { try { child.kill?.('SIGKILL'); } catch {} done(); }, 3000);
            timer.unref?.();
            childClosed.then(() => { clearTimeout(timer); done(); });
          }))
          .finally(() => finish(cancelledError(signal?.reason)));
      };
      if (signal) {
        if (signal.aborted) { onAbort(); return; }
        signal.addEventListener('abort', onAbort, { once: true });
      }

      child.stderr?.on('data', (chunk) => {
        const text = String(chunk);
        stderrTail = (stderrTail + text).slice(-4000);
        onLog({ message: text, stream: 'stderr' });
      });

      child.stdout?.on('data', (chunk) => {
        stdoutBuffer += String(chunk);
        const lines = stdoutBuffer.split(/\r?\n/);
        stdoutBuffer = lines.pop() ?? '';
        for (const line of lines) {
          const match = /^out_time_us=(\d+)$/.exec(line);
          if (match) {
            const seconds = Number(match[1]) / 1e6;
            const percent = Math.min(99, Math.max(0, (seconds / totalDuration) * 100));
            onProgress({ percent, seconds, durationSeconds: totalDuration });
          }
        }
      });

      child.once('error', (error) => {
        markChildClosed();
        finish(new CaptionJobError(ERROR_CODES.OUTPUT_UNWRITABLE, `Could not start FFmpeg for karaoke export: ${error.message}`, { cause: error }));
      });

      child.once('close', (code) => {
        markChildClosed();
        if (signal?.aborted) {
          finish(cancelledError(signal.reason));
          return;
        }
        if (code === 0) {
          finish();
          return;
        }
        const hwFailure = (encoder === 'h264_nvenc' || encoder === 'h264_videotoolbox')
          ? findHardwareEncoderFailure(encoder, stderrTail)
          : undefined;
        const errorCode = hwFailure ? ERROR_CODES.CUDA_UNAVAILABLE : ERROR_CODES.OUTPUT_UNWRITABLE;
        finish(new CaptionJobError(errorCode, `Karaoke video export failed (FFmpeg exit ${code}). ${hwFailure ?? stderrTail.slice(-600)}`));
      });
    });

    onProgress({ percent: 0, seconds: 0, durationSeconds: totalDuration });

    const useGpu = device === 'cuda' || device === 'auto';
    let encoder = useGpu ? (platform === 'darwin' ? 'h264_videotoolbox' : 'h264_nvenc') : 'libx264';
    try {
      await runFfmpeg(encoder);
    } catch (error) {
      if (signal?.aborted || (error?.code !== ERROR_CODES.CUDA_UNAVAILABLE && encoder !== 'h264_videotoolbox')) throw error;
      if (device === 'cuda' && platform !== 'darwin') {
        throw new CaptionJobError(ERROR_CODES.CUDA_UNAVAILABLE, 'GPU video encoding (NVENC) failed. Switch to Automatic or CPU in Settings, or update your NVIDIA driver.', { cause: error });
      }
      const hwLabel = encoder === 'h264_videotoolbox' ? 'VideoToolbox' : 'NVENC';
      onLog({ message: `Hardware video encoding (${hwLabel}) unavailable; falling back to CPU (libx264).\n`, stream: 'stderr' });
      await rm(tempOutputPath, { force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {});
      encoder = 'libx264';
      await runFfmpeg(encoder);
    }

    if (signal?.aborted) throw cancelledError(signal.reason);
    await rename(tempOutputPath, outputPath);
    onProgress({ percent: 100, seconds: totalDuration, durationSeconds: totalDuration });
    return {
      outputPath,
      width,
      height,
      fps: style.fps,
      durationSeconds: totalDuration,
      style,
      encoder
    };
  } catch (error) {
    await rm(tempOutputPath, { force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {});
    throw error;
  } finally {
    await rm(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {});
  }
}
