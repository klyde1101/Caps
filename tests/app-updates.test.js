import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AppUpdates, compareVersions, sanitizeReleaseNotes, selectRelease, validateAssetUrl, validateUpdateManifest } from '../src/desktop/app-updates.js';
import { formatBytes, mountUpdatesAndLegal } from '../src/desktop/renderer/updates-legal.js';

const hash = value => createHash('sha256').update(value).digest('hex');
const urlFor = name => `https://github.com/klyde1101/Caps/releases/download/v1.0.1/${name}`;
function fixture({ corrupt = false } = {}) {
  const archive = Buffer.from('Fixture update archive');
  const manifest = { schema: 1, version: '1.0.1', runtimeRevision: 1, runtimeDirectory: 'dist/app-' + 'a'.repeat(24),
    archive: 'Caps-1.0.1-Update-x64.zip', size: archive.length, sha256: hash(archive) };
  const metadata = Buffer.from(JSON.stringify(manifest));
  const release = { tag_name: 'v1.0.1', draft: false, prerelease: false, assets: [
    { name: 'Caps-1.0.1-Update.json', size: metadata.length, digest: 'sha256:' + hash(metadata), browser_download_url: urlFor('Caps-1.0.1-Update.json') },
    { name: manifest.archive, size: archive.length, digest: 'sha256:' + hash(archive), browser_download_url: urlFor(manifest.archive) }
  ] };
  const requests = [];
  return { manifest, release, requests, fetchImpl: async (url) => {
    requests.push(url);
    return new Response(url.includes('api.github.com') ? JSON.stringify([release])
      : url.endsWith('.json') ? metadata : corrupt ? Buffer.from('bad') : archive);
  } };
}

test('release order honors stable/prerelease versions, drafts, and numeric prerelease order', () => {
  assert.equal(compareVersions('1.0.0-beta.10', '1.0.0-beta.2'), 1);
  assert.equal(compareVersions('1.0.0', '1.0.0-rc.1'), 1);
  assert.equal(compareVersions('2.0.0', '1.99.99'), 1);
  assert.throws(() => compareVersions('1.0.0-beta.01', '1.0.0'));
  const releases = [{ tag_name: 'v1.1.0-beta.1', prerelease: true }, { tag_name: 'v1.0.1' }, { tag_name: 'v9.0.0', draft: true }];
  assert.equal(selectRelease(releases, '1.0.0').tag_name, 'v1.0.1');
  assert.equal(selectRelease(releases, '1.0.0-beta.1').tag_name, 'v1.1.0-beta.1');
  assert.equal(selectRelease(releases, '2.0.0'), undefined);
});

test('update addresses and manifests reject other hosts, traversal, incompatible runtimes and missing digests', () => {
  for (const url of ['http://github.com/file', 'https://github.com.evil.test/file', 'https://user@github.com/file', 'https://github.com:123/file']) {
    assert.throws(() => validateAssetUrl(url));
  }
  const { manifest, release } = fixture();
  assert.equal(validateUpdateManifest(manifest, release).version, '1.0.1');
  for (const change of [{ runtimeDirectory: '../models' }, { runtimeRevision: 2 }, { sha256: '0'.repeat(64) }, { size: 2 ** 31 }, { version: '0.1.0' }]) {
    assert.throws(() => validateUpdateManifest({ ...manifest, ...change }, release));
  }
});

test('verified updates stage for normal exit, keep their manifest, and persist the opt-out', async () => {
  const root = await mkdtemp(join(tmpdir(), 'caps-update-'));
  try {
    const { fetchImpl, requests } = fixture(); const spawned = [];
    let announceLaunch;
    const launched = new Promise(resolve => { announceLaunch = resolve; });
    const updates = new AppUpdates({ root, version: '1.0.0', fetchImpl, spawnImpl: (...args) => {
      spawned.push(args);
      const child = new EventEmitter();
      queueMicrotask(() => { child.emit('spawn'); announceLaunch(child); });
      return child;
    } });
    await updates.initialize();
    const result = await updates.check();
    assert.equal(result.state, 'ready'); assert.equal(requests.length, 3); assert.equal(spawned.length, 0);
    const pending = JSON.parse(await readFile(updates.pending.record));
    assert.match(updates.pending.record, /pending-[a-f0-9-]{36}\.json$/);
    assert.equal(pending.root, root); assert.equal(pending.parentPid, process.pid);
    let quit = false;
    const closing = Promise.all([updates.applyOnExit(), updates.applyOnExit()]).then(() => { quit = true; });
    const child = await launched;
    assert.equal(quit, false);
    assert.ok(updates.pending, 'keep the update pending until installation finishes');
    assert.equal(spawned[0][1].at(-1), '-AfterWindowClosed');
    child.emit('close', 0, null);
    await closing;
    assert.equal(quit, true);
    assert.equal(spawned.length, 1); assert.equal(spawned[0][2].shell, false); assert.equal(spawned[0][2].windowsHide, true);
    await updates.setAutomatic(false);
    const reopened = new AppUpdates({ root, version: '1.0.0', fetchImpl });
    assert.equal((await reopened.initialize()).automatic, false);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('disabling updates during final staging removes the queued record and prevents installation', async () => {
  const root = await mkdtemp(join(tmpdir(), 'caps-update-race-'));
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  let staged;
  let stagedPath;
  const reached = new Promise(resolve => { staged = resolve; });
  try {
    const updates = new AppUpdates({ root, version: '1.0.0', ...fixture(),
      writeFileImpl: async (path, content) => {
        await writeFile(path, content);
        if (path.includes('pending-')) { stagedPath = path; staged(); await gate; }
      },
      spawnImpl: () => { assert.fail('A cancelled update must never launch'); }
    });
    const check = updates.check();
    await reached;
    updates.abort.signal.addEventListener('abort', release, { once: true });
    await updates.setAutomatic(false);
    await check;
    await updates.applyOnExit();
    assert.equal(updates.pending, undefined);
    assert.equal(updates.snapshot().state, 'idle');
    await assert.rejects(readFile(stagedPath), { code: 'ENOENT' });
  } finally { release(); await rm(root, { recursive: true, force: true }); }
});

test('switching off and immediately closing waits for the save without launching a queued update', async () => {
  const root = await mkdtemp(join(tmpdir(), 'caps-update-close-'));
  let release, saving;
  const gate = new Promise(resolve => { release = resolve; });
  const entered = new Promise(resolve => { saving = resolve; });
  try {
    const updates = new AppUpdates({ root, version: '1.0.0', ...fixture(),
      writeFileImpl: async (path, content) => {
        if (path.includes('preferences-')) { saving(); await gate; }
        await writeFile(path, content);
      }, spawnImpl: () => assert.fail('A revoked update cannot start') });
    await updates.check();
    const record = updates.pending.record;
    const off = updates.setAutomatic(false);
    assert.equal(updates.pending, undefined, 'clear permission before the first await');
    let stopped = false;
    const shutdown = updates.shutdown().then(() => { stopped = true; });
    const exiting = updates.applyOnExit();
    await entered;
    assert.equal(stopped, false, 'shutdown must wait for persistence');
    release();
    await Promise.all([off, shutdown, exiting]);
    assert.equal(JSON.parse(await readFile(join(root, 'data/updates/preferences.json'))).automatic, false);
    await assert.rejects(readFile(record), { code: 'ENOENT' });
  } finally { release(); await rm(root, { recursive: true, force: true }); }
});

test('a failed opt-out save reports the failure without resurrecting the cancelled update', async () => {
  const root = await mkdtemp(join(tmpdir(), 'caps-update-save-error-'));
  try {
    const updates = new AppUpdates({ root, version: '1.0.0', ...fixture(),
      writeFileImpl: (path, content) => path.includes('preferences-') ? Promise.reject(new Error('Disk full')) : writeFile(path, content),
      spawnImpl: () => assert.fail('A preference failure must not resurrect installation') });
    await updates.check();
    const failed = assert.rejects(updates.setAutomatic(false), /Disk full/);
    await updates.shutdown();
    await failed;
    await updates.applyOnExit();
    assert.equal(updates.pending, undefined);
    assert.equal(updates.snapshot().automatic, true, 'do not claim that persistence succeeded');
    assert.match(updates.snapshot().message, /Could not save/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('helper launch failures survive reopening and can be retried', async () => {
  const root = await mkdtemp(join(tmpdir(), 'caps-update-launch-'));
  try {
    let fail = true, launches = 0;
    const updates = new AppUpdates({ root, version: '1.0.0', ...fixture(), spawnImpl: () => {
      launches++;
      const child = new EventEmitter();
      queueMicrotask(() => fail ? child.emit('error', new Error('Access denied')) : child.emit('close', 0, null));
      return child;
    } });
    await updates.check();
    await updates.applyOnExit();
    assert.ok(updates.pending, 'retain queued update until a helper starts');
    const reopened = new AppUpdates({ root, version: '1.0.0' });
    assert.match((await reopened.initialize()).message, /Access denied.*retry/);
    assert.equal(reopened.snapshot().state, 'error');
    fail = false;
    await updates.applyOnExit();
    assert.equal(launches, 2);
    assert.equal(updates.pending, undefined);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('the real Windows helper executes with hidden-window launch options', { skip: process.platform !== 'win32' }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'caps-update-real-launch-'));
  try {
    const updates = new AppUpdates({ root, version: '1.0.0', ...fixture() });
    await updates.check();
    await writeFile(updates.pending.helper, 'param([string]$Record, [switch]$AfterWindowClosed)\nif (!$AfterWindowClosed) { exit 1 }\n[IO.File]::WriteAllText($Record + ".ran", "executed")');
    const record = updates.pending.record;
    await updates.applyOnExit();
    const executed = await readFile(record + '.ran', 'utf8');
    assert.equal(executed, 'executed', 'PowerShell must execute the helper, not merely emit a spawn event');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('an installer error after launch survives reopening with the helper details', async () => {
  const root = await mkdtemp(join(tmpdir(), 'caps-update-install-error-'));
  try {
    const updates = new AppUpdates({ root, version: '1.0.0', ...fixture(), spawnImpl: () => {
      const child = new EventEmitter();
      setImmediate(() => child.emit('close', 1, null));
      return child;
    } });
    await updates.check();
    await writeFile(join(root, 'data/updates/result.json'),
      JSON.stringify({ state: 'error', record: updates.pending.record, message: 'The launcher is locked.' }));
    await updates.applyOnExit();
    assert.ok(updates.pending);
    const reopened = new AppUpdates({ root, version: '1.0.0' });
    assert.match((await reopened.initialize()).message, /The launcher is locked/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('corrupt archives and untrusted redirects never become installable updates', async () => {
  const root = await mkdtemp(join(tmpdir(), 'caps-update-'));
  try {
    const updates = new AppUpdates({ root, version: '1.0.0', ...fixture({ corrupt: true }) });
    assert.equal((await updates.check()).state, 'error'); assert.equal(updates.pending, undefined);
    await assert.rejects(readFile(join(root, 'data/updates/pending.json')), { code: 'ENOENT' });
    const redirect = new AppUpdates({ root, version: '1.0.0', fetchImpl: async () => new Response(null,
      { status: 302, headers: { Location: 'https://example.test/update.exe' } }) });
    assert.equal((await redirect.check()).state, 'error'); assert.equal(redirect.pending, undefined);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('turning automatic updates off clears an already downloaded update without applying it', async () => {
  const root = await mkdtemp(join(tmpdir(), 'caps-update-'));
  try {
    const updates = new AppUpdates({ root, version: '1.0.0', ...fixture() });
    await updates.check(); assert.equal(updates.snapshot().state, 'ready');
    await updates.setAutomatic(false);
    assert.equal(updates.pending, undefined); assert.equal(updates.snapshot().state, 'idle');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('manual check when automatic is off stops at available with sanitized release notes and waits for explicit download', async () => {
  const root = await mkdtemp(join(tmpdir(), 'caps-update-manual-'));
  try {
    const base = fixture();
    base.release.body = '## Highlights\n- **Faster** captions with <script>alert(1)</script> [details](https://example.test)\n';
    base.release.published_at = '2026-12-01T10:00:00Z';
    base.release.html_url = 'https://github.com/klyde1101/Caps/releases/tag/v1.0.1';
    const updates = new AppUpdates({ root, version: '1.0.0', fetchImpl: base.fetchImpl });
    await updates.initialize();
    await updates.setAutomatic(false);

    const checked = await updates.check({ manual: true });
    assert.equal(checked.state, 'available');
    assert.equal(checked.availableVersion, '1.0.1');
    assert.equal(checked.releaseUrl, 'https://github.com/klyde1101/Caps/releases/tag/v1.0.1');
    assert.equal(checked.publishedAt, '2026-12-01T10:00:00Z');
    assert.equal(checked.bytesTotal, base.manifest.size);
    assert.ok(checked.releaseNotes.includes('Highlights'));
    assert.ok(checked.releaseNotes.includes('Faster captions'));
    assert.ok(!checked.releaseNotes.includes('<script>'));
    assert.equal(base.requests.length, 2, 'should fetch release list and manifest, not the archive yet');
    assert.equal(updates.pending, undefined);

    const downloaded = await updates.download();
    assert.equal(downloaded.state, 'ready');
    assert.equal(base.requests.length, 3);
    assert.ok(updates.pending);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('cancelDownload aborts an active download and returns to available state', async () => {
  const root = await mkdtemp(join(tmpdir(), 'caps-update-cancel-'));
  try {
    const base = fixture();
    let startedDownload;
    const downloadStarted = new Promise(resolve => { startedDownload = resolve; });
    const fetchImpl = async (url, options) => {
      if (url.endsWith('.zip')) {
        startedDownload();
        return new Response(new ReadableStream({
          start(controller) {
            controller.enqueue(new Uint8Array([1, 2, 3]));
            options.signal.addEventListener('abort', () => controller.error(Object.assign(new Error('Aborted'), { name: 'AbortError' })));
          }
        }));
      }
      return base.fetchImpl(url, options);
    };
    const updates = new AppUpdates({ root, version: '1.0.0', fetchImpl });
    await updates.initialize();
    await updates.setAutomatic(false);
    await updates.check({ manual: true });
    const pendingDownload = updates.download();
    await downloadStarted;
    const cancelled = await updates.cancelDownload();
    await pendingDownload;
    assert.equal(cancelled.state, 'available');
    assert.match(cancelled.message, /cancelled/i);
    assert.equal(updates.pending, undefined);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('ETag caching sends If-None-Match and reuses cached releases on 304 Not Modified', async () => {
  const root = await mkdtemp(join(tmpdir(), 'caps-update-etag-'));
  try {
    const seenHeaders = [];
    const fetchImpl = async (_url, options) => {
      seenHeaders.push(options.headers['If-None-Match']);
      if (options.headers['If-None-Match'] === '"v1-etag"') {
        return new Response(null, { status: 304 });
      }
      return new Response(JSON.stringify([{ tag_name: 'v1.0.0', draft: false, prerelease: false, assets: [] }]), {
        status: 200,
        headers: { ETag: '"v1-etag"' }
      });
    };
    const updates = new AppUpdates({ root, version: '1.0.0', fetchImpl, now: () => '2026-12-18T12:00:00.000Z' });
    await updates.initialize();
    const first = await updates.check({ manual: true });
    assert.equal(first.state, 'current');
    assert.equal(first.lastCheckedAt, '2026-12-18T12:00:00.000Z');
    const second = await updates.check({ manual: true });
    assert.equal(second.state, 'current');
    assert.deepEqual(seenHeaders, [undefined, '"v1-etag"']);

    // Persisted cache survives restart.
    const reopened = new AppUpdates({ root, version: '1.0.0', fetchImpl });
    await reopened.initialize();
    assert.equal(reopened.snapshot().lastCheckedAt, '2026-12-18T12:00:00.000Z');
    await reopened.check({ manual: true });
    assert.equal(seenHeaders[2], '"v1-etag"');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('background check failures stay quiet in backgroundError while manual checks set error state', async () => {
  const root = await mkdtemp(join(tmpdir(), 'caps-update-offline-'));
  try {
    const fetchImpl = async () => { throw new TypeError('fetch failed'); };
    const updates = new AppUpdates({ root, version: '1.0.0', fetchImpl });
    await updates.initialize();
    const bg = await updates.check({ manual: false });
    assert.equal(bg.state, 'idle');
    assert.match(bg.backgroundError, /fetch failed/);

    const manual = await updates.check({ manual: true });
    assert.equal(manual.state, 'error');
    assert.equal(manual.backgroundError, undefined);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('transient download failures retry automatically while checksum mismatches fail immediately', async () => {
  const root = await mkdtemp(join(tmpdir(), 'caps-update-retry-'));
  try {
    const base = fixture();
    let zipAttempts = 0;
    const fetchImpl = async (url, options) => {
      if (url.endsWith('.zip')) {
        zipAttempts++;
        if (zipAttempts === 1) throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
      }
      return base.fetchImpl(url, options);
    };
    const updates = new AppUpdates({ root, version: '1.0.0', fetchImpl, downloadRetryDelays: [0, 0] });
    const res = await updates.check({ manual: true });
    assert.equal(res.state, 'ready');
    assert.equal(zipAttempts, 2);

    // Corrupt archive must NOT retry.
    const corruptBase = fixture({ corrupt: true });
    let corruptAttempts = 0;
    const corruptUpdates = new AppUpdates({
      root, version: '1.0.0', downloadRetryDelays: [0, 0],
      fetchImpl: async (url, options) => {
        if (url.endsWith('.zip')) corruptAttempts++;
        return corruptBase.fetchImpl(url, options);
      }
    });
    const bad = await corruptUpdates.check({ manual: true });
    assert.equal(bad.state, 'error');
    assert.equal(corruptAttempts, 1);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('full-installer-only releases set requiresFullInstaller and releaseUrl', async () => {
  const root = await mkdtemp(join(tmpdir(), 'caps-update-full-'));
  try {
    const release = {
      tag_name: 'v2.0.0', draft: false, prerelease: false,
      html_url: 'https://github.com/klyde1101/Caps/releases/tag/v2.0.0',
      body: 'Major runtime upgrade',
      assets: []
    };
    const updates = new AppUpdates({
      root, version: '1.0.0',
      fetchImpl: async () => new Response(JSON.stringify([release]))
    });
    const snap = await updates.check({ manual: true });
    assert.equal(snap.state, 'error');
    assert.equal(snap.requiresFullInstaller, true);
    assert.equal(snap.availableVersion, '2.0.0');
    assert.equal(snap.releaseUrl, 'https://github.com/klyde1101/Caps/releases/tag/v2.0.0');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('post-update installed notice appears once on next launch and dismissNotice persists acknowledgement', async () => {
  const root = await mkdtemp(join(tmpdir(), 'caps-update-notice-'));
  try {
    await mkdir(join(root, 'data/updates'), { recursive: true });
    await writeFile(join(root, 'data/updates/result.json'), JSON.stringify({
      state: 'installed', version: '1.2.1', message: 'Updated to Caps 1.2.1.'
    }));
    const updates = new AppUpdates({ root, version: '1.2.1' });
    const init = await updates.initialize();
    assert.equal(init.notice?.kind, 'installed');
    assert.equal(init.notice?.version, '1.2.1');

    const dismissed = await updates.dismissNotice();
    assert.equal(dismissed.notice, undefined);

    const reopened = new AppUpdates({ root, version: '1.2.1' });
    assert.equal((await reopened.initialize()).notice, undefined);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('clean-boot pruneOldRuntimes removes old runtimes and stale update files while keeping active runtime', async () => {
  const root = await mkdtemp(join(tmpdir(), 'caps-update-prune-'));
  try {
    const active = 'app-' + 'b'.repeat(24);
    const old1 = 'app-' + 'a'.repeat(24);
    await mkdir(join(root, 'dist', active), { recursive: true });
    await mkdir(join(root, 'dist', old1), { recursive: true });
    await mkdir(join(root, 'data/updates/stage-1234'), { recursive: true });
    await writeFile(join(root, 'dist', active, 'Caps.exe'), 'active');
    await writeFile(join(root, 'dist', old1, 'Caps.exe'), 'old');
    await writeFile(join(root, 'data/updates/leftover.part'), 'partial');
    await writeFile(join(root, 'data/updates/previous-launcher.exe'), 'prev');
    await writeFile(join(root, 'data/updates/pending-123.completed.json'), '{}');
    await writeFile(join(root, 'installed-files.txt'),
      `Caps.exe\r\ndist\\${old1}\\Caps.exe\r\ndist\\${old1}\r\ndist\\${active}\\Caps.exe\r\ndist\\${active}\r\ndist\r\n`);

    const updates = new AppUpdates({ root, version: '1.2.1', currentRuntimeDirectory: `dist/${active}` });
    await updates.initialize();

    assert.equal(existsSync(join(root, 'dist', active, 'Caps.exe')), true);
    assert.equal(existsSync(join(root, 'dist', old1)), false);
    assert.equal(existsSync(join(root, 'data/updates/leftover.part')), false);
    assert.equal(existsSync(join(root, 'data/updates/previous-launcher.exe')), false);
    assert.equal(existsSync(join(root, 'data/updates/pending-123.completed.json')), false);
    assert.equal(existsSync(join(root, 'data/updates/stage-1234')), false);
    const manifest = await readFile(join(root, 'installed-files.txt'), 'utf8');
    assert.ok(manifest.includes(`dist\\${active}\\Caps.exe`));
    assert.ok(!manifest.includes(old1));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('applyOnExit with relaunch spawns detached helper with -Relaunch switch', async () => {
  const root = await mkdtemp(join(tmpdir(), 'caps-update-relaunch-'));
  try {
    const spawned = [];
    let unrefCalled = false;
    const updates = new AppUpdates({
      root, version: '1.0.0', ...fixture(),
      spawnImpl: (...args) => {
        spawned.push(args);
        const child = new EventEmitter();
        child.unref = () => { unrefCalled = true; };
        queueMicrotask(() => child.emit('spawn'));
        return child;
      }
    });
    await updates.check();
    await updates.applyOnExit({ relaunch: true });
    assert.equal(spawned.length, 1);
    assert.equal(spawned[0][1].at(-1), '-Relaunch');
    assert.equal(spawned[0][2].detached, true);
    assert.equal(unrefCalled, true);
    assert.equal(updates.pending, undefined);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('sanitizeReleaseNotes strips HTML and markdown syntax cleanly', () => {
  const cleaned = sanitizeReleaseNotes('### Release\n**Bold** `code` <img src=x onerror=1> [link](https://example.test)');
  assert.equal(cleaned, 'Release\nBold code  link');
  assert.equal(formatBytes(1024 * 1024 * 42.5), '42.5 MB');
});

test('mountUpdatesAndLegal updates topbar pill, badge, release notes, and action buttons', async () => {
  const createEl = () => {
    const listeners = new Map();
    const attrs = new Map();
    return {
      textContent: '', value: 0, checked: false, disabled: false, hidden: true, className: '',
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.get(k) ?? null; },
      addEventListener(t, fn) { listeners.set(t, [...(listeners.get(t) ?? []), fn]); },
      dispatch(t) { for (const fn of listeners.get(t) ?? []) fn(); }
    };
  };
  const ids = {};
  for (const id of [
    '#automatic-updates', '#check-app-update', '#app-update-status', '#app-update-version',
    '#app-update-progress', '#app-update-progress-wrap', '#app-update-progress-detail',
    '#download-app-update', '#cancel-app-update', '#restart-app-update', '#open-release-page',
    '#app-update-last-checked', '#app-update-bg-error', '#app-update-notice', '#app-update-notice-text',
    '#dismiss-app-update-notice', '#app-update-notes-card', '#app-update-notes-title',
    '#app-update-notes-date', '#app-update-notes-body', '#update-pill', '#update-pill-label',
    '#settings-updates-badge', '#legal-document', '#legal-document-content', '#legal-document-status'
  ]) ids[id] = createEl();
  const dom = { querySelector: s => ids[s] ?? null };
  let listener;
  const calls = [];
  const api = {
    onAppUpdate: fn => { listener = fn; },
    getAppUpdate: async () => ({ state: 'idle', version: '1.2.0', automatic: false, message: 'Idle' }),
    downloadAppUpdate: async () => { calls.push('download'); return { state: 'downloading', version: '1.2.0', automatic: false, percent: 50, bytesDownloaded: 5 * 1024 ** 2, bytesTotal: 10 * 1024 ** 2, message: 'Downloading…' }; },
    cancelAppUpdate: async () => { calls.push('cancel'); return { state: 'available', version: '1.2.0', automatic: false, availableVersion: '1.3.0', message: 'Cancelled' }; },
    restartForUpdate: async () => { calls.push('restart'); return { restarting: true }; },
    dismissAppUpdateNotice: async () => { calls.push('dismiss'); return { state: 'idle', version: '1.2.0', automatic: true, message: 'Idle' }; },
    openReleasePage: async url => { calls.push(['open', url]); }
  };
  mountUpdatesAndLegal(api, dom);
  await new Promise(r => setTimeout(r, 10));
  assert.equal(ids['#update-pill'].hidden, true);
  assert.equal(ids['#settings-updates-badge'].hidden, true);

  listener({
    state: 'available', version: '1.2.0', automatic: false, availableVersion: '1.3.0',
    releaseNotes: 'Better updates', publishedAt: '2026-12-01T00:00:00Z',
    releaseUrl: 'https://github.com/klyde1101/Caps/releases/tag/v1.3.0',
    message: 'Caps 1.3.0 is available.'
  });
  assert.equal(ids['#update-pill'].hidden, false);
  assert.equal(ids['#update-pill'].getAttribute('data-state'), 'available');
  assert.equal(ids['#settings-updates-badge'].hidden, false);
  assert.equal(ids['#download-app-update'].hidden, false);
  assert.equal(ids['#app-update-notes-card'].hidden, false);
  assert.equal(ids['#app-update-notes-body'].textContent, 'Better updates');

  ids['#download-app-update'].dispatch('click');
  await new Promise(r => setTimeout(r, 10));
  assert.equal(ids['#cancel-app-update'].hidden, false);
  assert.match(ids['#app-update-progress-detail'].textContent, /5\.0 MB \/ 10\.0 MB · 50%/);

  ids['#cancel-app-update'].dispatch('click');
  await new Promise(r => setTimeout(r, 10));

  listener({ state: 'ready', version: '1.2.0', automatic: true, availableVersion: '1.3.0', message: 'Ready' });
  assert.equal(ids['#restart-app-update'].hidden, false);
  assert.equal(ids['#update-pill'].getAttribute('data-state'), 'ready');
  ids['#restart-app-update'].dispatch('click');
  await new Promise(r => setTimeout(r, 10));

  listener({ state: 'idle', version: '1.3.0', automatic: true, message: 'Idle', notice: { kind: 'installed', version: '1.3.0', message: 'Updated to Caps 1.3.0.' } });
  assert.equal(ids['#app-update-notice'].hidden, false);
  assert.equal(ids['#update-pill'].getAttribute('data-state'), 'installed');
  ids['#dismiss-app-update-notice'].dispatch('click');
  await new Promise(r => setTimeout(r, 10));
  assert.equal(ids['#app-update-notice'].hidden, true);
  assert.deepEqual(calls, ['download', 'cancel', 'restart', 'dismiss']);
});
