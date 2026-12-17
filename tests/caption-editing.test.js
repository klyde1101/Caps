import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPreviewStore } from '../src/desktop/preview-store.js';
import { exportSrt } from '../src/exporters/srt.js';

async function fixture(action) {
  const root = await mkdtemp(join(tmpdir(), 'caps-editor-test-'));
  try {
    const outputPath = join(root, 'captions.srt');
    const original = exportSrt([{ start: 100, end: 900, text: 'Wrong word.' }, { start: 1200, end: 2200, text: 'Next caption.' }]);
    await writeFile(outputPath, original);
    const store = createPreviewStore();
    const result = store.register({ outputPath }, join(root, 'source #1.mp4'));
    await action({ root, outputPath, original, store, ...result });
  } finally { await rm(root, { recursive: true, force: true }); }
}

test('caption corrections preserve timing, update search/cache, and clean temporary files', async () => {
  await fixture(async ({ root, outputPath, original, store, previewToken, mediaUrl }) => {
    assert.match(mediaUrl, /source%20%231\.mp4$/);
    await store.page({ previewToken });
    const saved = await store.save({ previewToken, original, changes: [{ index: 1, text: 'Correct word.' }] });
    assert.equal(saved.saved, 1);
    assert.equal(await readFile(outputPath, 'utf8'), original.replace('Wrong', 'Correct'));
    const page = await store.page({ previewToken, query: 'correct' });
    assert.deepEqual(page.cues, [{ index: 1, start: 100, end: 900, text: 'Correct word.' }]);
    await store.save({ previewToken, original: saved.original, changes: [{ index: 2, text: 'Another correction.' }] });
    assert.deepEqual(await readdir(root), ['captions.srt']);
  });
});

test('invalid edits and unknown preview tokens cannot write files', async () => {
  await fixture(async ({ store, previewToken, original, outputPath }) => {
    for (const changes of [[{ index: 0, text: 'No' }], [{ index: 1, text: ' ' }], [{ index: 1, text: 'a\n\nb' }],
      [{ index: 1, text: '<script>bad</script>' }], [{ index: 1, text: 'a --> b' }],
      [{ index: 1, text: 'a' }, { index: 1, text: 'b' }]]) {
      await assert.rejects(store.save({ previewToken, original, changes }), { code: 'INVALID_REQUEST' });
    }
    await assert.rejects(store.save({ previewToken: outputPath, original, changes: [{ index: 1, text: 'No' }] }), { code: 'INVALID_REQUEST' });
    assert.equal(await readFile(outputPath, 'utf8'), original);
  });
});

test('timing changes are saved together and invalid ranges leave the SRT untouched', async () => {
  await fixture(async ({ store, previewToken, original, outputPath }) => {
    for (const change of [{ start: -1 }, { start: '100' }, { end: 100.5 }, { end: 360000000 }, { end: 100 }, { end: 1201 }, { start: 901 }]) {
      await assert.rejects(store.save({ previewToken, original, changes: [{ index: 1, ...change }] }), { code: 'INVALID_REQUEST' });
    }
    assert.equal(await readFile(outputPath, 'utf8'), original);
    const changes = [{ index: 1, start: 0, end: 1300 }, { index: 2, start: 1300, text: 'Edited next caption.' }];
    const saved = await store.save({ previewToken, original, changes });
    const expected = [
      { index: 1, start: 0, end: 1300, text: 'Wrong word.' },
      { index: 2, start: 1300, end: 2200, text: 'Edited next caption.' }
    ];
    assert.equal(saved.original, exportSrt(expected));
    assert.equal(await readFile(outputPath, 'utf8'), saved.original);
    assert.deepEqual((await store.page({ previewToken })).cues, expected);
  });
});

test('external SRT edits are protected from stale editor saves', async () => {
  await fixture(async ({ store, previewToken, original, outputPath }) => {
    const external = original.replace('Wrong', 'External');
    await writeFile(outputPath, external);
    await assert.rejects(store.save({ previewToken, original, changes: [{ index: 1, text: 'Stale edit' }] }), { code: 'OUTPUT_CONFLICT' });
    assert.equal(await readFile(outputPath, 'utf8'), external);
  });
});

for (const evicted of [false, true]) {
  test(`reloading page zero reads external SRT corrections and clears the ${evicted ? 'evicted' : 'resident'} karaoke timeline`, async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'caps-editor-reload-'));
    const outputPath = join(root, 'captions.srt');
    let reads = 0;
    const store = createPreviewStore({
      maxMemoryBytes: evicted ? 1 : undefined,
      readFile: async (path, encoding) => { reads++; return readFile(path, encoding); }
    });
    t.after(async () => {
      try { await store.close(); } finally { await rm(root, { recursive: true, force: true }); }
    });
    const words = [{ text: 'Old', start: 20, end: 200 }, { text: 'words', start: 450, end: 970 }];
    const cues = [{ start: 0, end: 1000, text: 'Old words', words }, { start: 1200, end: 2200, text: 'Next caption.' }];
    const original = exportSrt(cues);
    await writeFile(outputPath, original);
    const { previewToken } = store.register({ outputPath, cues }, join(root, 'clip.mp4'));
    assert.equal((await store.page({ previewToken, offset: 0, limit: 1 })).cues[0].text, 'Old words');
    assert.equal((await store.page({ previewToken, offset: 1, limit: 1 })).cues[0].text, 'Next caption.');
    await store.page({ previewToken, offset: 0 });
    assert.equal(reads, 1, 'unchanged pagination should reuse the parsed SRT');
    await store.page({ previewToken, offset: 0, reload: true });
    assert.deepEqual((await store.karaokeTimeline(previewToken)).cues[0].words, words);

    if (evicted) store.register({ outputPath: join(root, 'other.srt'), cues });
    await writeFile(outputPath, original.replace('Old words', 'External correction'));
    const refreshed = await store.page({ previewToken, offset: 0, reload: evicted });
    assert.equal(refreshed.cues[0].text, 'External correction');
    const timeline = await store.karaokeTimeline(previewToken);
    assert.equal(timeline.cues[0].text, 'External correction');
    assert.deepEqual(timeline.cues[0].words.map(word => word.text), ['External', 'correction']);
    const filtered = await store.page({ previewToken, query: 'external' });
    assert.equal(filtered.matches, 1);
  });
}

test('Windows caption saves do not create a temporary file beside the SRT', async (t) => {
  if (process.platform !== 'win32') return t.skip('Windows-only locked save path');
  await fixture(async ({ root, outputPath, original }) => {
    let entriesDuringSave;
    const store = createPreviewStore({
      lockedSave: async (target, _expected, content) => {
        entriesDuringSave = await readdir(root);
        await writeFile(target, content, 'utf8');
      }
    });
    const { previewToken } = store.register({ outputPath }, join(root, 'source.mp4'));
    await store.save({ previewToken, original, changes: [{ index: 1, text: 'Clean save.' }] });
    assert.deepEqual(entriesDuringSave, ['captions.srt']);
  });
});

test('full-cue save persists inserted, split, and merged cues with aligned word timings', async () => {
  await fixture(async ({ outputPath, original, store, previewToken }) => {
    const nextCues = [
      {
        index: 1,
        start: 100,
        end: 500,
        text: 'Wrong',
        words: [{ text: 'Wrong', start: 100, end: 500 }]
      },
      {
        index: 2,
        start: 550,
        end: 900,
        text: 'word.',
        words: [{ text: 'word.', start: 550, end: 900 }]
      },
      {
        index: 3,
        start: 1000,
        end: 2200,
        text: 'Inserted and next.',
        words: [
          { text: 'Inserted', start: 1000, end: 1300 },
          { text: 'and', start: 1350, end: 1500 },
          { text: 'next.', start: 1600, end: 2200 }
        ]
      }
    ];

    const saved = await store.save({ previewToken, original, cues: nextCues });
    assert.equal(saved.saved, 3);
    assert.equal(await readFile(outputPath, 'utf8'), exportSrt(nextCues));
    const timeline = await store.karaokeTimeline(previewToken);
    assert.equal(timeline.cues.length, 3);
    assert.deepEqual(timeline.cues[1].words, [{ text: 'word.', start: 550, end: 900 }]);
    assert.deepEqual(timeline.cues[2].words[0], { text: 'Inserted', start: 1000, end: 1300 });

    // Reject empty text and overlaps on full-cue save.
    await assert.rejects(
      store.save({ previewToken, original: saved.original, cues: [{ index: 1, start: 0, end: 500, text: '   ' }] }),
      { code: 'INVALID_REQUEST' }
    );
    await assert.rejects(
      store.save({
        previewToken,
        original: saved.original,
        cues: [
          { index: 1, start: 0, end: 600, text: 'A' },
          { index: 2, start: 500, end: 900, text: 'B' }
        ]
      }),
      { code: 'INVALID_REQUEST' }
    );
  });
});
