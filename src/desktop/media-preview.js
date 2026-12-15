import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, mkdir, readdir, rename, rm, stat, unlink, utimes } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

const DEFAULT_MAX_CACHE_BYTES = 512 * 1024 * 1024;
const PREVIEW_FILE = /^[a-f0-9]{64}\.mp4$/;
const PARTIAL_FILE = /^[a-f0-9]{64}\.mp4\.partial\.mp4$/;

export function createMediaPreview({ root, inputForToken, ffmpeg, start = spawn, maxCacheBytes = DEFAULT_MAX_CACHE_BYTES }) {
  const pending = new Map(), children = new Set();
  const requests = new Set();
  const directory = resolve(root, 'data', 'preview-cache');
  let closing;

  async function safeUnlink(filePath) {
    const resolved = resolve(filePath);
    if (!resolved.startsWith(directory + sep)) return false;
    const info = await lstat(resolved).catch(() => null);
    if (!info || info.isSymbolicLink() || !info.isFile()) return false;
    try {
      await unlink(resolved);
      return true;
    } catch {
      return false;
    }
  }

  async function prune({ removePartials = false, keep = null } = {}) {
    const dirInfo = await lstat(directory).catch(() => null);
    if (!dirInfo || dirInfo.isSymbolicLink() || !dirInfo.isDirectory()) return;
    const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
    const keepResolved = keep ? resolve(keep) : null;
    const cached = [];
    for (const entry of entries) {
      if (entry.isSymbolicLink() || !entry.isFile()) continue;
      const entryPath = resolve(directory, entry.name);
      if (!entryPath.startsWith(directory + sep)) continue;
      if (removePartials && PARTIAL_FILE.test(entry.name)) {
        await safeUnlink(entryPath);
        continue;
      }
      if (!PREVIEW_FILE.test(entry.name)) continue;
      const info = await lstat(entryPath).catch(() => null);
      if (!info || info.isSymbolicLink() || !info.isFile()) continue;
      cached.push({ path: entryPath, size: info.size, mtimeMs: info.mtimeMs });
    }
    let total = cached.reduce((sum, item) => sum + item.size, 0);
    if (total <= maxCacheBytes) return;
    cached.sort((left, right) => left.mtimeMs - right.mtimeMs);
    for (const item of cached) {
      if (total <= maxCacheBytes) break;
      if (keepResolved && item.path === keepResolved) continue;
      if (await safeUnlink(item.path)) total -= item.size;
    }
  }

  function checkOpen() {
    if (closing) throw Error('Media preview service is shutting down.');
  }

  async function create(token, progress) {
    if (typeof token !== 'string') throw Error('Invalid media preview.');
    const input = inputForToken(token);
    if (!input || extname(input).toLowerCase() === '.srt') throw Error('This source has no playable media.');
    const info = await stat(input);
    checkOpen();
    const key = createHash('sha256').update(`${input}:${info.size}:${info.mtimeMs}`).digest('hex');
    if (pending.has(key)) return pending.get(key);
    const target = join(directory, `${key}.mp4`);
    const existing = await lstat(target).catch(() => null);
    checkOpen();
    if (existing && !existing.isSymbolicLink() && existing.isFile() && existing.size > 0) {
      const now = new Date();
      await utimes(target, now, now).catch(() => {});
      checkOpen();
      return pathToFileURL(target).href;
    }
    const task = (async () => {
      await mkdir(directory, { recursive: true });
      checkOpen();
      const temporary = target + '.partial.mp4';
      try {
        await new Promise((resolvePromise, reject) => {
          const child = start(ffmpeg, ['-nostdin', '-hide_banner', '-y', '-i', input,
            '-map', '0:v:0?', '-map', '0:a:0?', '-vf', "scale='min(1280,iw)':-2", '-c:v', 'libx264',
            '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k',
            '-threads', '2', '-movflags', '+faststart', '-progress', 'pipe:1', '-nostats', temporary],
          { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
          children.add(child);
          let errors = '', buffered = '', duration, processError;
          child.stderr.on('data', data => {
            errors = (errors + data).slice(-4000);
            const match = /Duration: (\d+):(\d+):(\d+(?:\.\d+)?)/.exec(errors);
            if (match) duration = +match[1] * 3600 + +match[2] * 60 + +match[3];
          });
          child.stdout.on('data', data => {
            if (closing) return;
            buffered += data;
            const lines = buffered.split(/\r?\n/); buffered = lines.pop();
            for (const line of lines) { const match = /^out_time_us=(\d+)$/.exec(line); if (match) { const seconds = +match[1] / 1e6; progress({ previewToken: token, seconds, percent: duration ? Math.min(99, seconds / duration * 100) : null }); } }
          });
          child.on('error', error => { processError ??= error; });
          child.once('close', code => {
            children.delete(child);
            if (processError) reject(processError);
            else if (code === 0) resolvePromise();
            else reject(Error('Could not create a compatible preview. ' + errors.slice(-800)));
          });
        });
        checkOpen();
        await rename(temporary, target);
        checkOpen();
        await prune({ removePartials: false, keep: target }).catch(() => {});
        checkOpen();
        progress({ previewToken: token, percent: 100 });
        return pathToFileURL(target).href;
      } finally { await rm(temporary, { force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {}); }
    })();
    pending.set(key, task);
    try { return await task; } finally { pending.delete(key); }
  }

  return {
    close() {
      if (!closing) {
        closing = Promise.allSettled(requests).then(() => {});
        for (const child of children) {
          try { child.kill(); } catch { /* Wait for close even if kill fails. */ }
        }
      }
      return closing;
    },
    prune,
    async create(token, progress = () => {}) {
      checkOpen();
      const request = create(token, progress);
      requests.add(request);
      try { return await request; } finally { requests.delete(request); }
    }
  };
}
