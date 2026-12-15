import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exportTtml } from '../src/exporters/ttml.js';
import { generateCaptionJob } from '../src/application/generate-caption-job.js';
import { createPreviewStore } from '../src/desktop/preview-store.js';
import { exportSrt } from '../src/exporters/srt.js';
import { prepareOutput } from '../src/desktop/output-safeguards.js';

test('TTML preserves font face, size, orientation, millisecond timing and escaped multiline text', () => {
  const xml = exportTtml([{ start: 1234, end: 6789, text: 'A & <B>\n"C"' }], { fontFamily: 'montserrat-semibold', fontSize: 70, orientation: '16:9' });
  assert.match(xml, /tts:fontFamily="Montserrat SemiBold"/);
  assert.match(xml, /tts:fontSize="70px"/);
  assert.match(xml, /tts:extent="1920px 1080px"/);
  assert.match(xml, /begin="00:00:01.234" end="00:00:06.789"/);
  assert.match(xml, /A &amp; &lt;B&gt;<br\/>&quot;C&quot;/);
});

test('font selection and caption corrections only write SRT files', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'caps-styled-'));
  try {
    const inputPath = join(root, 'words.srt');
    await writeFile(inputPath, exportSrt([{ start: 100, end: 900, text: 'Hello' }]));
    const result = await generateCaptionJob({ inputPath, overwrite: false, grouping: { fontFamily: 'roboto-semibold', fontSize: 60 } });
    assert.equal(result.styledOutputPath, undefined);
    const original = await readFile(result.outputPath, 'utf8');
    const store = createPreviewStore();
    t.after(() => store.close());
    const { previewToken } = store.register(result, inputPath);
    const saved = await store.save({ previewToken, original, changes: [{ index: 1, text: 'Edited & saved' }] });
    assert.equal(saved.warning, undefined);
    assert.match(await readFile(result.outputPath, 'utf8'), /Edited & saved/);
    assert.deepEqual((await readdir(root)).sort(), ['words.srt', 'words_9X16.srt']);
    await assert.rejects(prepareOutput({ inputPath, outputPath: result.outputPath }), { code: 'OUTPUT_CONFLICT' });
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('a pre-existing TTML does not block SRT publication and remains untouched when saving', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'caps-style-conflict-'));
  try {
    const inputPath = join(root, 'words.srt'), outputPath = join(root, 'output.srt');
    await writeFile(inputPath, exportSrt([{ start: 100, end: 900, text: 'Hello' }]));
    const styledOutputPath = join(root, 'output.ttml');
    await writeFile(styledOutputPath, 'External captions');
    assert.equal(await prepareOutput({ inputPath, outputPath }), outputPath);
    const result = await generateCaptionJob({ inputPath, outputPath, overwrite: false, grouping: { fontFamily: 'roboto-semibold' } });
    const store = createPreviewStore();
    t.after(() => store.close());
    const { previewToken } = store.register({ ...result, styledOutputPath }, inputPath);
    const original = await readFile(outputPath, 'utf8');
    await store.save({ previewToken, original, changes: [{ index: 1, end: 1000 }] });
    assert.equal(await readFile(styledOutputPath, 'utf8'), 'External captions');
    assert.deepEqual((await readdir(root)).sort(), ['output.srt', 'output.ttml', 'words.srt']);
  } finally { await rm(root, { recursive: true, force: true }); }
});
