import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { access, chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { RUNTIME_REVISION, UPDATE_API, validateAssetUrl } from './app-updates.js';

const MAX_RUNTIME_ARCHIVE_BYTES = 2 * 1024 ** 3; // 2 GiB safety cap

function runtimeManifestPath(root) {
  return join(root, 'whisperx', '.runtime-manifest.json');
}

export async function isMacosRuntimeReady(root, { requiredRevision = RUNTIME_REVISION } = {}) {
  const pythonPath = join(root, 'whisperx', 'cpu', 'python', 'bin', 'python3');
  const ffmpegPath = join(root, 'whisperx', 'ffmpeg', 'ffmpeg');
  try {
    await access(pythonPath, constants.X_OK);
    await access(ffmpegPath, constants.X_OK);
  } catch {
    return false;
  }
  try {
    const raw = await readFile(runtimeManifestPath(root), 'utf8');
    const parsed = JSON.parse(raw);
    if (typeof parsed?.runtimeRevision === 'number' && parsed.runtimeRevision < requiredRevision) {
      return false;
    }
  } catch {
    // Allow manually bootstrapped local dev runtimes without a manifest file.
  }
  return true;
}

async function fetchTrusted(url, fetchImpl, signal) {
  let current = url;
  for (let redirects = 0; redirects < 6; redirects++) {
    const response = await fetchImpl(validateAssetUrl(current), {
      redirect: 'manual',
      signal,
      headers: { 'User-Agent': 'Caps-MacOS-Setup', Accept: 'application/vnd.github+json' }
    });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location');
      await response.body?.cancel();
      if (!location) throw new Error('Runtime download redirect is missing its address.');
      current = new URL(location, current).href;
      continue;
    }
    if (!response.ok) {
      throw new Error(response.status === 403 || response.status === 429
        ? 'GitHub is rate-limiting downloads. Please try again in a few minutes.'
        : `Runtime download failed (HTTP ${response.status}).`);
    }
    return response;
  }
  throw new Error('Runtime download redirected too many times.');
}

function extractTarGz(archivePath, destinationDir, spawnImpl = spawn) {
  return new Promise((resolvePromise, reject) => {
    const child = spawnImpl('/usr/bin/tar', ['-xzf', archivePath, '-C', destinationDir], {
      stdio: ['ignore', 'ignore', 'pipe']
    });
    let stderr = '';
    child.stderr?.on('data', (chunk) => { stderr = (stderr + chunk).slice(-2000); });
    child.once('error', (error) => reject(new Error(`Could not run tar to extract runtime: ${error.message}`)));
    child.once('close', (code) => {
      if (code === 0) resolvePromise();
      else reject(new Error(`Runtime extraction failed (tar exit ${code}). ${stderr.trim()}`));
    });
  });
}

export class MacosRuntimeManager {
  constructor({
    root,
    version,
    requiredRevision = RUNTIME_REVISION,
    fetchImpl = globalThis.fetch,
    spawnImpl = spawn,
    onChange = () => {}
  }) {
    this.root = resolve(root);
    this.version = version;
    this.requiredRevision = requiredRevision;
    this.fetchImpl = fetchImpl;
    this.spawnImpl = spawnImpl;
    this.onChange = onChange;
    this.controller = undefined;
    this.activePromise = undefined;
    this.state = {
      state: 'idle', // idle | checking | downloading | verifying | extracting | ready | error | cancelled
      percent: 0,
      bytesDownloaded: 0,
      totalBytes: 0,
      message: 'Speech engine setup is required before using Caps.'
    };
  }

  snapshot() {
    return structuredClone(this.state);
  }

  _update(patch) {
    this.state = { ...this.state, ...patch };
    this.onChange(this.snapshot());
    return this.snapshot();
  }

  async checkReady() {
    const ready = await isMacosRuntimeReady(this.root, { requiredRevision: this.requiredRevision });
    if (ready) {
      this._update({ state: 'ready', percent: 100, message: 'Speech engine is ready.' });
    }
    return ready;
  }

  cancel() {
    if (this.controller) {
      this.controller.abort();
      this.controller = undefined;
      this._update({ state: 'cancelled', message: 'Runtime setup was cancelled. Click Retry to resume.' });
    }
    return this.snapshot();
  }

  async install() {
    if (this.activePromise) return this.activePromise;
    if (await this.checkReady()) return this.snapshot();

    const controller = new AbortController();
    this.controller = controller;
    const stagingDir = join(this.root, 'whisperx', '.staging');
    const archivePath = join(stagingDir, 'runtime-darwin-arm64.tar.gz');
    const extractDir = join(stagingDir, 'extracted');

    this.activePromise = (async () => {
      try {
        this._update({ state: 'checking', percent: 0, bytesDownloaded: 0, totalBytes: 0, message: 'Checking GitHub Releases for the macOS speech engine…' });
        const releaseResponse = await fetchTrusted(UPDATE_API, this.fetchImpl, controller.signal);
        const releases = await releaseResponse.json();
        if (!Array.isArray(releases)) throw new Error('GitHub returned invalid release metadata.');

        const exactTag = `v${this.version}`;
        const assetPattern = /^Caps-.*-Runtime-darwin-arm64\.tar\.gz$/;
        const release = releases.find((r) => !r.draft && r.tag_name === exactTag && r.assets?.some((a) => assetPattern.test(a.name)))
          ?? releases.find((r) => !r.draft && r.assets?.some((a) => assetPattern.test(a.name)));

        const asset = release?.assets?.find((a) => assetPattern.test(a.name));
        if (!asset) {
          throw new Error('No macOS Apple Silicon runtime package was found on GitHub Releases yet.');
        }

        const expectedDigest = typeof asset.digest === 'string' && asset.digest.startsWith('sha256:')
          ? asset.digest.slice('sha256:'.length).toLowerCase()
          : undefined;
        const totalBytes = Number.isSafeInteger(asset.size) && asset.size > 0 ? asset.size : 0;
        if (totalBytes > MAX_RUNTIME_ARCHIVE_BYTES) {
          throw new Error('Runtime package exceeds the maximum allowed size.');
        }

        await rm(stagingDir, { recursive: true, force: true });
        await mkdir(extractDir, { recursive: true });

        this._update({
          state: 'downloading',
          percent: 0,
          bytesDownloaded: 0,
          totalBytes,
          message: `Downloading macOS speech engine (${asset.name})…`
        });

        const downloadResponse = await fetchTrusted(asset.browser_download_url, this.fetchImpl, controller.signal);
        const hash = createHash('sha256');
        const out = createWriteStream(archivePath);
        let bytesDownloaded = 0;
        let lastNotify = 0;

        try {
          for await (const chunk of downloadResponse.body) {
            if (controller.signal.aborted) throw new Error('ABORTED');
            bytesDownloaded += chunk.length;
            if (bytesDownloaded > MAX_RUNTIME_ARCHIVE_BYTES) {
              throw new Error('Downloaded runtime exceeded size limit.');
            }
            hash.update(chunk);
            if (!out.write(chunk)) {
              await new Promise((res) => out.once('drain', res));
            }
            const now = Date.now();
            if (now - lastNotify > 150) {
              lastNotify = now;
              const percent = totalBytes > 0 ? Math.min(99, Math.round((bytesDownloaded / totalBytes) * 100)) : 0;
              this._update({ state: 'downloading', percent, bytesDownloaded, totalBytes });
            }
          }
        } finally {
          await new Promise((res) => out.end(res));
        }

        this._update({ state: 'verifying', percent: 100, bytesDownloaded, totalBytes, message: 'Verifying SHA-256 checksum…' });
        const actualDigest = hash.digest('hex').toLowerCase();
        if (expectedDigest && actualDigest !== expectedDigest) {
          throw new Error('Downloaded runtime failed SHA-256 verification. Please retry.');
        }

        this._update({ state: 'extracting', percent: 100, message: 'Extracting WhisperX Python runtime and FFmpeg…' });
        await extractTarGz(archivePath, extractDir, this.spawnImpl);

        const extractedPython = join(extractDir, 'cpu', 'python', 'bin', 'python3');
        const extractedFfmpeg = join(extractDir, 'ffmpeg', 'ffmpeg');
        await access(extractedPython, constants.F_OK);
        await access(extractedFfmpeg, constants.F_OK);
        await chmod(extractedPython, 0o755).catch(() => {});
        await chmod(extractedFfmpeg, 0o755).catch(() => {});

        const whisperxRoot = join(this.root, 'whisperx');
        await mkdir(whisperxRoot, { recursive: true });
        await rm(join(whisperxRoot, 'cpu'), { recursive: true, force: true });
        await rm(join(whisperxRoot, 'ffmpeg'), { recursive: true, force: true });
        await rename(join(extractDir, 'cpu'), join(whisperxRoot, 'cpu'));
        await rename(join(extractDir, 'ffmpeg'), join(whisperxRoot, 'ffmpeg'));

        await writeFile(runtimeManifestPath(this.root), JSON.stringify({
          runtimeRevision: this.requiredRevision,
          version: this.version,
          asset: asset.name,
          sha256: actualDigest,
          installedAt: new Date().toISOString()
        }, null, 2), 'utf8');

        await rm(stagingDir, { recursive: true, force: true }).catch(() => {});
        return this._update({ state: 'ready', percent: 100, message: 'Speech engine installed and ready.' });
      } catch (error) {
        await rm(stagingDir, { recursive: true, force: true }).catch(() => {});
        if (controller.signal.aborted || error?.message === 'ABORTED' || error?.name === 'AbortError') {
          return this._update({ state: 'cancelled', message: 'Runtime setup was cancelled. Click Retry to resume.' });
        }
        return this._update({ state: 'error', message: error?.message || 'Runtime setup failed.' });
      } finally {
        if (this.controller === controller) this.controller = undefined;
        this.activePromise = undefined;
      }
    })();

    return this.activePromise;
  }
}
