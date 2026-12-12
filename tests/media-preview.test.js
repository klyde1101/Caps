import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, mkdir, readdir, readFile, stat, utimes, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { createMediaPreview } from '../src/desktop/media-preview.js';

function fakeFfmpeg(sizeBytes) {
  return (_cmd, args) => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    const outPath = args[args.length - 1];
    queueMicrotask(async () => {
      await writeFile(outPath, Buffer.alloc(sizeBytes, 0x41));
      child.emit('close', 0);
    });
    return child;
  };
}

async function cacheKey(inputPath) {
  const info = await stat(inputPath);
  return createHash('sha256').update(`${inputPath}:${info.size}:${info.mtimeMs}`).digest('hex');
}

test('preview cache evicts oldest previews when exceeding maxCacheBytes and preserves cache-hit mtime', async () => {
  const root = await mkdtemp(join(tmpdir(), 'caps-preview-cache-'));
  try {
    const clipA = join(root, 'a.mov');
    const clipB = join(root, 'b.mov');
    const clipC = join(root, 'c.mov');
    await writeFile(clipA, 'aaa');
    await writeFile(clipB, 'bbb');
    await writeFile(clipC, 'ccc');
    const inputs = { a: clipA, b: clipB, c: clipC };
    const previews = createMediaPreview({
      root,
      inputForToken: (token) => inputs[token],
      ffmpeg: 'ffmpeg.exe',
      start: fakeFfmpeg(100),
      maxCacheBytes: 200
    });

    await previews.create('a');
    await previews.create('b');

    const cacheDir = join(root, 'data', 'preview-cache');
    const fileA = join(cacheDir, `${await cacheKey(clipA)}.mp4`);
    const fileB = join(cacheDir, `${await cacheKey(clipB)}.mp4`);
    // Make A older than B explicitly.
    await utimes(fileA, new Date(1_700_000_000_000), new Date(1_700_000_000_000));
    await utimes(fileB, new Date(1_700_000_010_000), new Date(1_700_000_010_000));

    // Reopen A (cache hit) -> should refresh A's mtime so B becomes the oldest.
    await previews.create('a');
    assert.ok((await stat(fileA)).mtimeMs > (await stat(fileB)).mtimeMs, 'cache hit should refresh mtime');

    // Create C (100 bytes) -> total 300 > 200, so B (oldest) must be evicted while A and C remain.
    await previews.create('c');
    const entries = await readdir(cacheDir);
    assert.equal(entries.length, 2);
    assert.ok(entries.includes(`${await cacheKey(clipA)}.mp4`), 'recently hit A should be kept');
    assert.ok(entries.includes(`${await cacheKey(clipC)}.mp4`), 'newly created C should be kept');
    assert.ok(!entries.includes(`${await cacheKey(clipB)}.mp4`), 'oldest B should be evicted');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('startup cleanup removes orphaned .partial.mp4 files, while mid-session create leaves them intact', async () => {
  const root = await mkdtemp(join(tmpdir(), 'caps-preview-orphans-'));
  try {
    const cacheDir = join(root, 'data', 'preview-cache');
    await mkdir(cacheDir, { recursive: true });
    const orphanName = `${'a'.repeat(64)}.mp4.partial.mp4`;
    const unrelatedName = 'keep-me.txt';
    await writeFile(join(cacheDir, orphanName), 'partial');
    await writeFile(join(cacheDir, unrelatedName), 'safe');

    const clip = join(root, 'clip.mov');
    await writeFile(clip, 'video');
    const previews = createMediaPreview({
      root,
      inputForToken: () => clip,
      ffmpeg: 'ffmpeg.exe',
      start: fakeFfmpeg(50),
      maxCacheBytes: 1000
    });

    // Mid-session create must NOT remove another in-flight .partial.mp4 file.
    await previews.create('clip');
    let entries = await readdir(cacheDir);
    assert.ok(entries.includes(orphanName), 'mid-session create must not delete .partial.mp4');
    assert.ok(entries.includes(unrelatedName), 'unrelated file must remain untouched');

    // Startup prune removes orphaned .partial.mp4 files but never unrelated files.
    await previews.prune({ removePartials: true });
    entries = await readdir(cacheDir);
    assert.ok(!entries.includes(orphanName), 'startup prune must remove orphaned .partial.mp4');
    assert.ok(entries.includes(unrelatedName), 'unrelated file must remain untouched');
    assert.equal(await readFile(join(cacheDir, unrelatedName), 'utf8'), 'safe');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
