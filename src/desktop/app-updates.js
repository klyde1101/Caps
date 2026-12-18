import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, open, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const UPDATE_API = 'https://api.github.com/repos/klyde1101/Caps/releases?per_page=100';
export const RUNTIME_REVISION = 1;
const MAX_ARCHIVE = 1024 ** 3;
const MAX_RELEASE_NOTES = 12_000;
const DEFAULT_RETRY_DELAYS = [1500, 4000];
const versionPattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;
const runtimeFolderPattern = /^app-[a-f0-9]{24}$/;

export function compareVersions(a, b) {
  const parse = value => {
    const match = typeof value === 'string' && value.match(versionPattern);
    if (!match || (match[4]?.split('.').some(v => /^\d+$/.test(v) && v.length > 1 && v[0] === '0'))) throw new Error('Invalid release version.');
    return [...match.slice(1, 4).map(Number), match[4]?.split('.')];
  };
  const left = parse(a), right = parse(b);
  for (let i = 0; i < 3; i++) if (left[i] !== right[i]) return Math.sign(left[i] - right[i]);
  if (!left[3] || !right[3]) return left[3] === right[3] ? 0 : left[3] ? -1 : 1;
  for (let i = 0; i < Math.max(left[3].length, right[3].length); i++) {
    const x = left[3][i], y = right[3][i];
    if (x === y) continue;
    if (x === undefined || y === undefined) return x === undefined ? -1 : 1;
    const xn = /^\d+$/.test(x), yn = /^\d+$/.test(y);
    if (xn && yn) return x.length !== y.length ? Math.sign(x.length - y.length) : x < y ? -1 : 1;
    if (xn !== yn) return xn ? -1 : 1;
    return x < y ? -1 : 1;
  }
  return 0;
}

export function selectRelease(releases, current) {
  if (!Array.isArray(releases)) throw new Error('GitHub returned invalid release information.');
  return releases.filter(release => {
    if (release.draft || (release.prerelease && !current.includes('-'))) return false;
    try { return compareVersions(release.tag_name?.replace(/^v/, ''), current) > 0; } catch { return false; }
  }).sort((a, b) => compareVersions(b.tag_name.replace(/^v/, ''), a.tag_name.replace(/^v/, '')))[0];
}

export function validateAssetUrl(value) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.port ||
      !['github.com', 'api.github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com'].includes(url.hostname)) {
    throw new Error('The update download address is not trusted.');
  }
  return url.href;
}

export function validateReleasePageUrl(release) {
  const fallback = `https://github.com/klyde1101/Caps/releases/tag/${encodeURIComponent(release?.tag_name || '')}`;
  const candidate = typeof release?.html_url === 'string' ? release.html_url : fallback;
  try {
    const url = new URL(candidate);
    if (url.protocol === 'https:' && url.hostname === 'github.com' && !url.username && !url.password && !url.port &&
        url.pathname.startsWith('/klyde1101/Caps/releases/')) {
      return url.href;
    }
  } catch { /* Fall back to the canonical release tag URL. */ }
  return fallback;
}

export function sanitizeReleaseNotes(body) {
  if (typeof body !== 'string') return '';
  let text = body.replace(/\r\n?/g, '\n');
  text = text.replace(/<[^>]+>/g, '');
  text = text.replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1');
  text = text.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');
  text = text.replace(/^#{1,6}\s+/gm, '');
  text = text.replace(/\*\*([^*]+)\*\*/g, '$1').replace(/__([^_]+)__/g, '$1');
  text = text.replace(/`([^`]+)`/g, '$1');
  text = text.replace(/\n{3,}/g, '\n\n').trim();
  if (text.length > MAX_RELEASE_NOTES) text = `${text.slice(0, MAX_RELEASE_NOTES).trimEnd()}…`;
  return text;
}

async function request(url, fetchImpl, signal, { etag } = {}) {
  for (let redirects = 0; redirects < 6; redirects++) {
    const headers = { 'User-Agent': 'Caps-Updater', Accept: 'application/vnd.github+json' };
    if (etag && redirects === 0) headers['If-None-Match'] = etag;
    const response = await fetchImpl(validateAssetUrl(url), { redirect: 'manual', signal, headers });
    if (response.status === 304) {
      await response.body?.cancel();
      return response;
    }
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location');
      await response.body?.cancel();
      if (!location) throw new Error('The update redirect is missing its address.');
      url = new URL(location, url).href;
      continue;
    }
    if (!response.ok) {
      const error = new Error(response.status === 403 || response.status === 429
        ? 'GitHub is limiting update checks. Try again later.' : `Update request failed (${response.status}).`);
      error.status = response.status;
      error.retryable = response.status >= 500 || response.status === 408 || response.status === 429;
      throw error;
    }
    return response;
  }
  throw new Error('The update download redirected too many times.');
}

async function bytes(response, limit) {
  const chunks = []; let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > limit) throw new Error('Update metadata is too large.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function isRetryableDownloadError(error) {
  if (!error || error.name === 'AbortError' || error.nonRetryable) return false;
  if (error.retryable) return true;
  if (typeof error.status === 'number') return error.status >= 500 || error.status === 408 || error.status === 429;
  const code = error.code || error.cause?.code;
  if (typeof code === 'string' && ['ECONNRESET', 'ETIMEDOUT', 'ECONNREFUSED', 'EPIPE', 'ENOTFOUND', 'EAI_AGAIN', 'UND_ERR_SOCKET', 'UND_ERR_BODY_TIMEOUT', 'ERR_STREAM_PREMATURE_CLOSE'].includes(code)) {
    return true;
  }
  return error.name === 'TypeError';
}

function sleep(ms, signal) {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(signal.reason || Object.assign(new Error('Aborted'), { name: 'AbortError' })); return; }
    const onAbort = () => { clearTimeout(timer); reject(signal.reason || Object.assign(new Error('Aborted'), { name: 'AbortError' })); };
    const timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export function validateUpdateManifest(manifest, release) {
  const version = release.tag_name.replace(/^v/, '');
  const name = `Caps-${version}-Update-x64.zip`;
  const asset = release.assets?.find(asset => asset.name === name);
  if (manifest.schema !== 1 || manifest.version !== version || manifest.runtimeRevision !== RUNTIME_REVISION ||
      manifest.archive !== name || !/^dist\/app-[a-f0-9]{24}$/.test(manifest.runtimeDirectory) ||
      !Number.isSafeInteger(manifest.size) || manifest.size <= 0 || manifest.size > MAX_ARCHIVE ||
      !/^[a-f0-9]{64}$/.test(manifest.sha256) || !asset || asset.size !== manifest.size ||
      asset.digest !== `sha256:${manifest.sha256}` ||
      asset.browser_download_url !== `https://github.com/klyde1101/Caps/releases/download/${release.tag_name}/${name}`) {
    throw new Error('This release needs the full installer or has invalid update data.');
  }
  return { ...manifest, url: validateAssetUrl(asset.browser_download_url) };
}

async function isReparsePoint(path) {
  try { return (await lstat(path)).isSymbolicLink(); } catch { return false; }
}

async function writeJsonAtomic(path, value, writeFileImpl = writeFile) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFileImpl(temporary, JSON.stringify(value));
    await rename(temporary, path);
  } finally { await rm(temporary, { force: true }).catch(() => {}); }
}

export class AppUpdates {
  constructor({
    root,
    version,
    enabled = true,
    linkOnly = false,
    currentRuntimeDirectory,
    fetchImpl = globalThis.fetch,
    onChange = () => {},
    spawnImpl = spawn,
    writeFileImpl = writeFile,
    downloadRetryDelays = DEFAULT_RETRY_DELAYS,
    now = () => new Date().toISOString()
  }) {
    Object.assign(this, {
      root, version, enabled, linkOnly, currentRuntimeDirectory, fetchImpl, onChange,
      spawnImpl, writeFileImpl, downloadRetryDelays, now
    });
    this.state = {
      state: 'idle',
      version,
      automatic: true,
      message: enabled ? 'Updates are checked automatically.' : 'Updates are available in the installed app.',
      percent: 0,
      bytesDownloaded: 0,
      bytesTotal: 0,
      requiresFullInstaller: false
    };
    this.preferenceOperation = Promise.resolve();
    this.preferencePending = 0;
    this.etagCache = null;
    this.availableUpdate = undefined;
  }

  snapshot() { return structuredClone(this.state); }
  publish(values) { Object.assign(this.state, values); this.onChange(this.snapshot()); }

  async initialize() {
    try {
      const saved = JSON.parse(await readFile(join(this.root, 'data/updates/preferences.json'), 'utf8'));
      this.state.automatic = saved.automatic !== false;
    } catch { /* Missing or invalid preferences use the documented default. */ }
    try {
      const cached = JSON.parse(await readFile(join(this.root, 'data/updates/cache.json'), 'utf8'));
      if (cached && typeof cached === 'object') {
        if (typeof cached.etag === 'string' && Array.isArray(cached.releases)) {
          this.etagCache = { etag: cached.etag, releases: cached.releases };
        }
        if (typeof cached.lastCheckedAt === 'string') this.state.lastCheckedAt = cached.lastCheckedAt;
      }
    } catch { /* Cache is optional. */ }
    try {
      const result = JSON.parse((await readFile(join(this.root, 'data/updates/result.json'), 'utf8')).replace(/^\uFEFF/, ''));
      if (result.state === 'error' && !result.acknowledged) {
        const message = `The previous update could not finish: ${result.message}`;
        this.publish({ state: 'error', message, notice: { kind: 'error', message } });
      } else if (result.state === 'installed' && result.version === this.version && !result.acknowledged) {
        const message = `Updated to Caps ${result.version}.`;
        this.publish({ notice: { kind: 'installed', version: result.version, message } });
      }
    } catch { /* There may be no previous update result. */ }
    if (this.enabled && this.currentRuntimeDirectory) {
      await this.pruneOldRuntimes().catch(() => {});
    }
    this.publish({ automatic: this.state.automatic });
    return this.snapshot();
  }

  async pruneOldRuntimes() {
    const normalizedCurrent = String(this.currentRuntimeDirectory || '').replace(/\\/g, '/');
    if (!/^dist\/app-[a-f0-9]{24}$/.test(normalizedCurrent)) return [];
    const activeFolder = normalizedCurrent.slice(5);
    const distDir = join(this.root, 'dist');
    const updatesDir = join(this.root, 'data/updates');
    if (await isReparsePoint(this.root) || await isReparsePoint(distDir)) return [];

    let entries = [];
    try { entries = await readdir(distDir, { withFileTypes: true }); } catch { return []; }
    const removedFolders = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || !runtimeFolderPattern.test(entry.name) || entry.name === activeFolder) continue;
      const candidate = join(distDir, entry.name);
      if (await isReparsePoint(candidate)) continue;
      try {
        await rm(candidate, { recursive: true, force: true });
        removedFolders.push(`dist\\${entry.name}`);
      } catch { /* A locked old runtime can be pruned on a later launch. */ }
    }

    if (removedFolders.length > 0) {
      const manifestPath = join(this.root, 'installed-files.txt');
      if (!(await isReparsePoint(manifestPath))) {
        try {
          const lines = (await readFile(manifestPath, 'utf8')).split(/\r?\n/);
          const prefixes = removedFolders.map(folder => `${folder.toLowerCase()}\\`);
          const removedSet = new Set(removedFolders.map(folder => folder.toLowerCase()));
          const filtered = lines.filter(line => {
            const lower = line.trim().toLowerCase();
            if (!lower) return false;
            if (removedSet.has(lower)) return false;
            return !prefixes.some(prefix => lower.startsWith(prefix));
          });
          const tempPath = join(updatesDir, `manifest-prune-${randomUUID()}.tmp`);
          await mkdir(updatesDir, { recursive: true });
          try {
            await this.writeFileImpl(tempPath, filtered.join('\r\n') + '\r\n');
            await rename(tempPath, manifestPath);
          } finally { await rm(tempPath, { force: true }).catch(() => {}); }
        } catch { /* Installed manifest may not exist in portable/dev folders. */ }
      }
    }

    // Clean stale update temp files and receipts once the new version is running cleanly.
    if (!(await isReparsePoint(updatesDir))) {
      try {
        const updateEntries = await readdir(updatesDir, { withFileTypes: true });
        for (const entry of updateEntries) {
          const name = entry.name;
          if (name.endsWith('.part') || name.endsWith('.completed.json') || name === 'previous-launcher.exe' ||
              (entry.isDirectory() && name.startsWith('stage-'))) {
            await rm(join(updatesDir, name), { recursive: true, force: true }).catch(() => {});
          }
        }
      } catch { /* Updates folder may not exist yet. */ }
    }
    return removedFolders;
  }

  async dismissNotice() {
    const resultPath = join(this.root, 'data/updates/result.json');
    try {
      const result = JSON.parse((await readFile(resultPath, 'utf8')).replace(/^\uFEFF/, ''));
      await writeJsonAtomic(resultPath, { ...result, acknowledged: true }, this.writeFileImpl);
    } catch { /* No result file to update. */ }
    const next = { notice: undefined };
    if (this.state.state === 'error' && this.state.notice?.kind === 'error') {
      next.state = 'idle';
      next.message = this.state.automatic
        ? 'Updates are checked automatically.'
        : 'Automatic updates are off. You can still check manually.';
    }
    this.publish(next);
    return this.snapshot();
  }

  async setAutomatic(automatic) {
    if (typeof automatic !== 'boolean') throw new Error('Choose whether to enable automatic updates.');
    if (this.stopping) throw new Error('Caps is closing. Open it again to change update settings.');
    const previous = this.state.automatic;
    const cancelled = !automatic && this.pending;
    const download = this.operation;
    // Revoke permission before any disk I/O, including on a failed preference save.
    if (!automatic) { this.abort?.abort(); this.pending = undefined; }
    this.publish({ automatic });
    if (!automatic) {
      this.publish({
        state: 'idle',
        message: 'Automatic updates are off. You can still check manually.',
        percent: 0,
        bytesDownloaded: 0,
        bytesTotal: 0,
        backgroundError: undefined
      });
    }
    this.preferencePending++;
    const saving = this.preferenceOperation.catch(() => {}).then(async () => {
      const folder = join(this.root, 'data/updates');
      const temporary = join(folder, `preferences-${randomUUID()}.tmp`);
      try {
        if (!automatic) {
          await download;
          if (cancelled) await rm(cancelled.record, { force: true });
        }
        await mkdir(folder, { recursive: true });
        await this.writeFileImpl(temporary, JSON.stringify({ automatic }));
        await rename(temporary, join(folder, 'preferences.json'));
      } finally { await rm(temporary, { force: true }).catch(() => {}); }
    });
    this.preferenceOperation = saving;
    try { await saving; }
    catch (error) {
      if (this.preferenceOperation === saving) this.publish({ automatic: previous, state: 'error', message: `Could not save update settings: ${error.message}` });
      throw error;
    } finally { this.preferencePending--; }
    return this.snapshot();
  }

  check({ manual = true } = {}) {
    if (this.stopping) return Promise.resolve(this.snapshot());
    if (this.preferencePending) {
      return this.preferenceOperation.catch(() => {}).then(() => this.check({ manual }));
    }
    if (this.operation) return this.operation;
    if (this.state.state === 'ready') return Promise.resolve(this.snapshot());
    this.operation = this.performCheck({ manual }).finally(() => { this.operation = undefined; });
    return this.operation;
  }

  download() {
    if (this.stopping) return Promise.resolve(this.snapshot());
    if (this.preferencePending) {
      return this.preferenceOperation.catch(() => {}).then(() => this.download());
    }
    if (this.operation) return this.operation;
    if (this.state.state === 'ready') return Promise.resolve(this.snapshot());
    if (!this.availableUpdate) return this.check({ manual: true });
    this.operation = this.performDownload(this.availableUpdate).finally(() => { this.operation = undefined; });
    return this.operation;
  }

  async cancelDownload() {
    if (this.abort) {
      this.userCancelled = true;
      this.abort.abort();
      await this.operation?.catch(() => {});
      this.userCancelled = false;
    }
    if (this.availableUpdate) {
      const { version, releaseNotes, releaseUrl, publishedAt, manifest } = this.availableUpdate;
      this.publish({
        state: 'available',
        availableVersion: version,
        releaseNotes,
        releaseUrl,
        publishedAt,
        percent: 0,
        bytesDownloaded: 0,
        bytesTotal: manifest.size,
        requiresFullInstaller: false,
        message: `Caps ${version} is available. Download was cancelled.`
      });
    } else if (this.state.state === 'checking' || this.state.state === 'downloading') {
      this.publish({
        state: 'idle',
        percent: 0,
        bytesDownloaded: 0,
        bytesTotal: 0,
        message: 'Update check cancelled.'
      });
    }
    return this.snapshot();
  }

  async saveCache(etag, releases, lastCheckedAt) {
    try {
      const folder = join(this.root, 'data/updates');
      await mkdir(folder, { recursive: true });
      const compact = Array.isArray(releases) ? releases.map(r => ({
        tag_name: r.tag_name,
        draft: Boolean(r.draft),
        prerelease: Boolean(r.prerelease),
        html_url: r.html_url,
        published_at: r.published_at,
        body: typeof r.body === 'string' ? r.body.slice(0, MAX_RELEASE_NOTES + 1000) : '',
        assets: Array.isArray(r.assets) ? r.assets.map(a => ({
          name: a.name, size: a.size, digest: a.digest, browser_download_url: a.browser_download_url
        })) : []
      })) : [];
      await writeJsonAtomic(join(folder, 'cache.json'), { etag, releases: compact, lastCheckedAt }, this.writeFileImpl);
    } catch { /* Cache persistence is best-effort. */ }
  }

  async performCheck({ manual = true } = {}) {
    if (!this.enabled) return this.snapshot();
    const controller = new AbortController(); this.abort = controller;
    const metadataSignal = AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]);
    const previousState = this.state.state;
    const previousMessage = this.state.message;
    this.publish({
      state: 'checking',
      message: 'Checking GitHub Releases…',
      percent: 0,
      bytesDownloaded: 0,
      bytesTotal: 0,
      requiresFullInstaller: false,
      backgroundError: undefined
    });
    try {
      const response = await request(UPDATE_API, this.fetchImpl, metadataSignal, { etag: this.etagCache?.etag });
      let releases;
      const checkedAt = this.now();
      if (response.status === 304 && this.etagCache) {
        releases = this.etagCache.releases;
        await this.saveCache(this.etagCache.etag, releases, checkedAt);
      } else {
        releases = JSON.parse((await bytes(response, 4 * 1024 ** 2)).toString('utf8'));
        const etag = response.headers?.get?.('etag') || undefined;
        if (etag) this.etagCache = { etag, releases };
        await this.saveCache(etag, releases, checkedAt);
      }
      const release = selectRelease(releases, this.version);
      if (!release) {
        this.availableUpdate = undefined;
        this.publish({
          state: 'current',
          availableVersion: undefined,
          releaseNotes: undefined,
          releaseUrl: undefined,
          publishedAt: undefined,
          requiresFullInstaller: false,
          lastCheckedAt: checkedAt,
          backgroundError: undefined,
          message: 'You have the latest version.'
        });
        return this.snapshot();
      }
      const version = release.tag_name.replace(/^v/, '');
      const releaseUrl = validateReleasePageUrl(release);
      const releaseNotes = sanitizeReleaseNotes(release.body);
      const publishedAt = typeof release.published_at === 'string' ? release.published_at : undefined;
      if (this.linkOnly) {
        this.availableUpdate = undefined;
        this.publish({
          state: 'available',
          availableVersion: version,
          releaseNotes,
          releaseUrl,
          publishedAt,
          bytesDownloaded: 0,
          bytesTotal: 0,
          percent: 0,
          requiresFullInstaller: true,
          lastCheckedAt: checkedAt,
          backgroundError: undefined,
          message: `Caps ${version} is available. Download the latest macOS .dmg from GitHub Releases.`
        });
        return this.snapshot();
      }
      const asset = release.assets?.find(asset => asset.name === `Caps-${version}-Update.json`);
      if (!asset || !/^sha256:[a-f0-9]{64}$/.test(asset.digest) || asset.size > 65536 ||
          asset.browser_download_url !== `https://github.com/klyde1101/Caps/releases/download/${release.tag_name}/${asset.name}`) {
        this.availableUpdate = undefined;
        const error = new Error(`Version ${version} is available. This release requires the full installer from GitHub Releases.`);
        error.requiresFullInstaller = true;
        error.releaseMeta = { version, releaseUrl, releaseNotes, publishedAt, checkedAt };
        throw error;
      }
      const metadata = await bytes(await request(asset.browser_download_url, this.fetchImpl, metadataSignal), 65536);
      if (createHash('sha256').update(metadata).digest('hex') !== asset.digest.slice(7)) {
        throw new Error('The update manifest checksum did not match.');
      }
      let manifest;
      try {
        manifest = validateUpdateManifest(JSON.parse(metadata), release);
      } catch (manifestError) {
        manifestError.requiresFullInstaller = true;
        manifestError.releaseMeta = { version, releaseUrl, releaseNotes, publishedAt, checkedAt };
        throw manifestError;
      }
      const candidate = { release, manifest, version, releaseNotes, releaseUrl, publishedAt, checkedAt };
      this.availableUpdate = candidate;
      this.publish({
        state: 'available',
        availableVersion: version,
        releaseNotes,
        releaseUrl,
        publishedAt,
        bytesDownloaded: 0,
        bytesTotal: manifest.size,
        percent: 0,
        requiresFullInstaller: false,
        lastCheckedAt: checkedAt,
        backgroundError: undefined,
        message: `Caps ${version} is available.`
      });
      if (this.state.automatic) {
        return await this.downloadAndStage(candidate, controller);
      }
      return this.snapshot();
    } catch (error) {
      if (!controller.signal.aborted) {
        if (!manual && !error.requiresFullInstaller) {
          this.publish({
            state: previousState === 'checking' ? 'idle' : previousState,
            message: previousState === 'checking' ? 'Updates are checked automatically.' : previousMessage,
            backgroundError: `Couldn't check for updates (${error.message}).`
          });
        } else {
          const meta = error.releaseMeta;
          this.publish({
            state: 'error',
            availableVersion: meta?.version ?? this.state.availableVersion,
            releaseUrl: meta?.releaseUrl ?? this.state.releaseUrl,
            releaseNotes: meta?.releaseNotes ?? this.state.releaseNotes,
            publishedAt: meta?.publishedAt ?? this.state.publishedAt,
            lastCheckedAt: meta?.checkedAt ?? this.state.lastCheckedAt,
            requiresFullInstaller: Boolean(error.requiresFullInstaller),
            message: error.message
          });
        }
      }
    } finally {
      this.abort = undefined;
    }
    return this.snapshot();
  }

  async performDownload(candidate) {
    if (!this.enabled) return this.snapshot();
    const controller = new AbortController(); this.abort = controller;
    try {
      return await this.downloadAndStage(candidate, controller);
    } catch (error) {
      if (!controller.signal.aborted) {
        this.publish({
          state: 'error',
          availableVersion: candidate.version,
          releaseNotes: candidate.releaseNotes,
          releaseUrl: candidate.releaseUrl,
          publishedAt: candidate.publishedAt,
          requiresFullInstaller: false,
          message: error.message
        });
      }
      return this.snapshot();
    } finally {
      this.abort = undefined;
    }
  }

  async downloadAndStage(candidate, controller) {
    const { manifest, version, releaseNotes, releaseUrl, publishedAt } = candidate;
    const folder = join(this.root, 'data/updates');
    await mkdir(folder, { recursive: true });
    let part;
    const maxAttempts = 1 + (Array.isArray(this.downloadRetryDelays) ? this.downloadRetryDelays.length : 0);
    try {
      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        part = join(folder, `${randomUUID()}.part`);
        try {
          const downloadSignal = AbortSignal.any([controller.signal, AbortSignal.timeout(30 * 60 * 1000)]);
          const download = await request(manifest.url, this.fetchImpl, downloadSignal);
          this.publish({
            state: 'downloading',
            availableVersion: version,
            releaseNotes,
            releaseUrl,
            publishedAt,
            bytesDownloaded: 0,
            bytesTotal: manifest.size,
            percent: 0,
            message: attempt > 1
              ? `Downloading Caps ${version} (retry ${attempt - 1}/${maxAttempts - 1})…`
              : `Downloading Caps ${version}…`
          });
          const output = await open(part, 'wx');
          const hash = createHash('sha256');
          let received = 0;
          try {
            for await (const chunk of download.body) {
              received += chunk.length;
              if (received > manifest.size) {
                throw Object.assign(new Error('The update download is larger than expected.'), { nonRetryable: true });
              }
              hash.update(chunk);
              await output.writeFile(chunk);
              this.publish({
                bytesDownloaded: received,
                bytesTotal: manifest.size,
                percent: Math.floor(received / manifest.size * 100)
              });
            }
            await output.sync();
          } finally { await output.close(); }
          if (received !== manifest.size || hash.digest('hex') !== manifest.sha256) {
            throw Object.assign(new Error('The update download checksum did not match.'), { nonRetryable: true });
          }
          controller.signal.throwIfAborted();
          break;
        } catch (error) {
          if (part) { await rm(part, { force: true }).catch(() => {}); part = undefined; }
          if (controller.signal.aborted || attempt >= maxAttempts || !isRetryableDownloadError(error)) {
            throw error;
          }
          const delay = this.downloadRetryDelays[attempt - 1] ?? 1500;
          this.publish({
            state: 'downloading',
            message: `Download interrupted. Retrying (${attempt}/${maxAttempts - 1})…`
          });
          await sleep(delay, controller.signal);
        }
      }
      const archive = join(folder, manifest.archive);
      await rename(part, archive);
      part = undefined;
      const helper = join(folder, 'apply-update.ps1');
      await writeFile(helper, await readFile(fileURLToPath(new URL('./apply-update.ps1', import.meta.url))));
      const attemptId = randomUUID();
      const record = join(folder, `pending-${attemptId}.json`);
      await this.writeFileImpl(record, JSON.stringify({ ...manifest, attemptId, root: this.root, archive, parentPid: process.pid }));
      if (controller.signal.aborted) {
        await rm(record, { force: true });
        controller.signal.throwIfAborted();
      }
      this.pending = { helper, record };
      this.publish({
        state: 'ready',
        availableVersion: version,
        releaseNotes,
        releaseUrl,
        publishedAt,
        bytesDownloaded: manifest.size,
        bytesTotal: manifest.size,
        percent: 100,
        message: `Caps ${version} is ready. Restart Caps now or close to install.`
      });
      return this.snapshot();
    } finally {
      if (part) await rm(part, { force: true }).catch(() => {});
    }
  }

  async shutdown() {
    this.stopping = true;
    this.abort?.abort();
    await Promise.allSettled([this.operation, this.preferenceOperation]);
  }

  async applyOnExit({ relaunch = false } = {}) {
    await this.preferenceOperation.catch(() => {});
    if (!this.pending) return;
    if (this.launchOperation) return this.launchOperation;
    this.launchOperation = this.launchHelper({ relaunch }).finally(() => { this.launchOperation = undefined; });
    return this.launchOperation;
  }

  async launchHelper({ relaunch = false } = {}) {
    const { helper, record } = this.pending;
    const resultPath = join(this.root, 'data/updates/result.json');
    const powershell = join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
    const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', helper, '-Record', record,
      relaunch ? '-Relaunch' : '-AfterWindowClosed'];
    try {
      await new Promise((resolve, reject) => {
        const child = this.spawnImpl(powershell, args, {
          windowsHide: true,
          stdio: 'ignore',
          shell: false,
          ...(relaunch ? { detached: true } : {})
        });
        child.once('error', reject);
        if (relaunch) {
          child.once('spawn', () => {
            child.unref?.();
            resolve();
          });
        } else {
          child.once('close', (code, signal) => {
            if (code === 0) resolve();
            else reject(new Error(signal ? `Installer stopped (${signal}).` : `Installer exited with code ${code}.`));
          });
        }
      });
      this.pending = undefined;
    } catch (error) {
      let reason = error.message;
      try {
        const result = JSON.parse((await readFile(resultPath, 'utf8')).replace(/^\uFEFF/, ''));
        if (result.state === 'error' && result.record === record) reason = result.message;
      } catch { /* PowerShell may have exited without recording an error. */ }
      const message = `Could not install the update (${reason}). Open Settings > Updates and check again to retry.`;
      this.publish({ state: 'error', message });
      await writeFile(resultPath, JSON.stringify({ state: 'error', record, message }));
    }
  }
}
