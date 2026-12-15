import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ffmpegDirectory } from '../src/whisperx-runner.js';
import { exportKaraokeMp4 } from '../src/karaoke/mp4-exporter.js';
import { styleFromTemplate } from '../src/karaoke/templates.js';
import { createPreviewStore } from '../src/desktop/preview-store.js';
import { validateKaraokeExportRequest, validateStartRequest } from '../src/desktop/ipc-contract.js';

const FFMPEG_EXE = join(ffmpegDirectory(), 'ffmpeg.exe');

test('exportKaraokeMp4 renders a real captions-only chroma-key MP4 with bundled FFmpeg', { skip: !existsSync(FFMPEG_EXE) }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'caps-karaoke-test-'));
  const outputPath = join(dir, 'sample_9X16_karaoke.mp4');
  const cues = [
    {
      start: 100,
      end: 1400,
      text: 'Hello karaoke world',
      words: [
        { text: 'Hello', start: 100, end: 500 },
        { text: 'karaoke', start: 520, end: 980 },
        { text: 'world', start: 1000, end: 1400 }
      ]
    }
  ];
  const progressEvents = [];
  try {
    const result = await exportKaraokeMp4({
      cues,
      style: styleFromTemplate('viral-pill', { backgroundColor: '#00FF00', fps: 30 }),
      orientation: '9:16',
      outputPath,
      durationSeconds: 1.8,
      onProgress: (event) => progressEvents.push(event)
    });
    assert.equal(result.outputPath, outputPath);
    assert.equal(result.width, 1080);
    assert.equal(result.height, 1920);
    const fileStat = await stat(outputPath);
    assert.ok(fileStat.size > 4000, `Expected non-empty MP4, got ${fileStat.size} bytes`);
    assert.equal(progressEvents.at(-1)?.percent, 100);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('exportKaraokeMp4 renders subtitle-only CPU exports from a temp path with an apostrophe', { skip: !existsSync(FFMPEG_EXE) }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'caps-karaoke-quoted-'));
  const tempVariables = ['TEMP', 'TMP', 'TMPDIR'];
  const savedTemp = Object.fromEntries(tempVariables.map(name => [name, process.env[name]]));
  const cues = [{ start: 0, end: 600, text: 'Hello karaoke' }];
  const inputPath = join(root, 'captions.srt');
  try {
    await writeFile(inputPath, '1\n00:00:00,000 --> 00:00:00,600\nHello karaoke\n');
    for (const name of ["O'Neil clips", "O'Neil [review], pass; x=2"]) {
      const scratch = join(root, name);
      await mkdir(scratch);
      for (const variable of tempVariables) process.env[variable] = scratch;

      const outputPath = join(scratch, 'caption video.mp4');
      const result = await exportKaraokeMp4({
        cues, inputPath, outputPath, device: 'cpu', orientation: '16:9'
      }, { ffmpeg: FFMPEG_EXE });
      assert.equal(result.encoder, 'libx264');
      assert.ok((await stat(outputPath)).size > 0);
    }
  } finally {
    for (const variable of tempVariables) {
      if (savedTemp[variable] === undefined) delete process.env[variable];
      else process.env[variable] = savedTemp[variable];
    }
    await rm(root, { recursive: true, force: true });
  }
});

test('previewStore retains word timings and reconciles on save + IPC validates karaoke requests', async (t) => {
  let storedSrt = '1\n00:00:00,000 --> 00:00:01,500\nteh test line\n';
  const store = createPreviewStore({
    readFile: async () => storedSrt,
    lockedSave: async (_path, _expected, next) => { storedSrt = next; }
  });
  t.after(() => store.close());
  const registered = store.register({
    outputPath: 'C:\\clips\\demo_9X16.srt',
    layout: { orientation: '9:16' },
    cues: [
      {
        start: 0,
        end: 1500,
        text: 'teh test line',
        words: [
          { text: 'teh', start: 0, end: 400 },
          { text: 'test', start: 450, end: 900 },
          { text: 'line', start: 950, end: 1500 }
        ]
      }
    ]
  }, 'C:\\clips\\demo.mp4');

  const before = store.karaokeTimeline(registered.previewToken);
  assert.equal(before.cues.length, 1);
  assert.equal(before.cues[0].words[0].text, 'teh');
  assert.equal(before.suggestedKaraokePath, 'C:\\clips\\demo_9X16_custom.mp4');

  await store.save({
    previewToken: registered.previewToken,
    original: storedSrt,
    changes: [{ index: 1, text: 'the test line' }]
  });

  const after = store.karaokeTimeline(registered.previewToken);
  assert.equal(after.cues[0].text, 'the test line');
  assert.deepEqual(after.cues[0].words[0], { text: 'the', start: 0, end: 400 });

  assert.doesNotThrow(() => validateKaraokeExportRequest({
    previewToken: registered.previewToken,
    orientation: '9:16',
    style: styleFromTemplate('hormozi-bold')
  }));
  assert.throws(() => validateKaraokeExportRequest({
    previewToken: registered.previewToken,
    outputPath: 'C:\\clips\\wrong.srt'
  }));
  assert.doesNotThrow(() => validateStartRequest({
    inputPath: 'C:\\clips\\demo.mp4',
    karaoke: { enabled: true, ...styleFromTemplate('classic-karaoke') }
  }));
});

test('previewStore removes deleted cues from karaoke timeline and stays synced on subsequent saves', async (t) => {
  let storedSrt = [
    '1\n00:00:00,000 --> 00:00:01,000\nfirst line',
    '2\n00:00:01,100 --> 00:00:02,000\nsecond line',
    '3\n00:00:02,100 --> 00:00:03,000\nthird line'
  ].join('\n\n') + '\n';
  const store = createPreviewStore({
    readFile: async () => storedSrt,
    lockedSave: async (_path, _expected, next) => { storedSrt = next; }
  });
  t.after(() => store.close());
  const registered = store.register({
    outputPath: 'C:\\clips\\demo_9X16.srt',
    layout: { orientation: '9:16' },
    cues: [
      { start: 0, end: 1000, text: 'first line', words: [{ text: 'first', start: 0, end: 500 }, { text: 'line', start: 500, end: 1000 }] },
      { start: 1100, end: 2000, text: 'second line', words: [{ text: 'second', start: 1100, end: 1500 }, { text: 'line', start: 1500, end: 2000 }] },
      { start: 2100, end: 3000, text: 'third line', words: [{ text: 'third', start: 2100, end: 2500 }, { text: 'line', start: 2500, end: 3000 }] }
    ]
  }, 'C:\\clips\\demo.mp4');

  const firstSave = await store.save({
    previewToken: registered.previewToken,
    original: storedSrt,
    changes: [{ index: 2, deleted: true }]
  });

  const afterDelete = store.karaokeTimeline(registered.previewToken);
  assert.equal(afterDelete.cues.length, 2);
  assert.deepEqual(afterDelete.cues.map((c) => [c.index, c.text]), [[1, 'first line'], [2, 'third line']]);

  await store.save({
    previewToken: registered.previewToken,
    original: firstSave.original,
    changes: [{ index: 2, text: 'updated third line' }]
  });

  const afterEdit = store.karaokeTimeline(registered.previewToken);
  assert.equal(afterEdit.cues.length, 2);
  assert.equal(afterEdit.cues[1].text, 'updated third line');
});

test('validateKaraokeExportRequest rejects malformed cues and wordMetrics', () => {
  const token = '11111111-1111-4111-8111-111111111111';
  assert.throws(() => validateKaraokeExportRequest({ previewToken: token, cues: [null] }));
  assert.throws(() => validateKaraokeExportRequest({ previewToken: token, cues: [{ start: -1, end: 500, text: 'hi' }] }));
  assert.throws(() => validateKaraokeExportRequest({ previewToken: token, cues: [{ start: 500, end: 500, text: 'hi' }] }));
  assert.throws(() => validateKaraokeExportRequest({ previewToken: token, cues: [{ start: 0, end: 500, text: 123 }] }));
  assert.throws(() => validateKaraokeExportRequest({
    previewToken: token,
    cues: [{ start: 0, end: 500, text: 'hi', words: [{ text: 'hi', start: '0', end: 500 }] }]
  }));
  assert.throws(() => validateKaraokeExportRequest({ previewToken: token, wordMetrics: ['bad'] }));
  assert.throws(() => validateKaraokeExportRequest({ previewToken: token, wordMetrics: [{ widths: ['bad'], spaceWidth: 10 }] }));
  assert.throws(() => validateKaraokeExportRequest({ previewToken: token, wordMetrics: [{ widths: [10], spaceWidth: Number.NaN }] }));
  assert.doesNotThrow(() => validateKaraokeExportRequest({
    previewToken: token,
    cues: [{ start: 0, end: 500, text: 'hi', words: [{ text: 'hi', start: 0, end: 500 }] }],
    wordMetrics: [{ widths: [42], spaceWidth: 10, glyphHeight: 50, opticalOffsetY: -2 }]
  }));
});

test('exportKaraokeMp4 rejects input/output collision and missing parent directory', async () => {
  const cues = [{ start: 0, end: 1000, text: 'Hello' }];
  await assert.rejects(
    exportKaraokeMp4({
      cues,
      inputPath: 'C:\\clips\\same.mp4',
      outputPath: 'C:\\clips\\same.mp4'
    }),
    { code: 'INVALID_INPUT' }
  );
  await assert.rejects(
    exportKaraokeMp4({
      cues,
      outputPath: join(tmpdir(), 'caps-nonexistent-parent-dir-xyz', 'out.mp4')
    }),
    { code: 'OUTPUT_UNWRITABLE' }
  );
});

function fakeFfmpeg(nvencStderr) {
  const calls = [];
  const fakeSpawn = (_cmd, args) => {
    calls.push(args);
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    queueMicrotask(async () => {
      if (nvencStderr && args.includes('h264_nvenc')) {
        child.stderr.emit('data', nvencStderr);
        child.emit('close', 1);
      } else {
        await writeFile(args.at(-1), 'fake-mp4');
        child.emit('close', 0);
      }
    });
    return child;
  };
  return { calls, fakeSpawn };
}

test('exportKaraokeMp4 honors device setting (cpu, auto fallback, explicit cuda)', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'caps-karaoke-dev-'));
  const cues = [{ start: 0, end: 1000, text: 'Hello' }];
  try {
    const cpu = fakeFfmpeg();
    const cpuRes = await exportKaraokeMp4({ cues, outputPath: join(dir, 'cpu.mp4'), device: 'cpu' }, { spawn: cpu.fakeSpawn });
    assert.equal(cpuRes.encoder, 'libx264');
    assert.equal(cpu.calls.length, 1);
    assert.ok(cpu.calls[0].includes('libx264'));

    const auto = fakeFfmpeg('Cannot load nvcuda.dll');
    const autoRes = await exportKaraokeMp4({ cues, outputPath: join(dir, 'auto.mp4'), device: 'auto' }, { spawn: auto.fakeSpawn });
    assert.equal(autoRes.encoder, 'libx264');
    assert.equal(auto.calls.length, 2);
    assert.ok(auto.calls[0].includes('h264_nvenc'));
    assert.ok(auto.calls[1].includes('libx264'));

    const cudaFail = fakeFfmpeg('Cannot load nvcuda.dll');
    await assert.rejects(
      exportKaraokeMp4({ cues, outputPath: join(dir, 'cuda-fail.mp4'), device: 'cuda', deviceIndex: 1 }, { spawn: cudaFail.fakeSpawn }),
      { code: 'CUDA_UNAVAILABLE' }
    );
    assert.equal(cudaFail.calls.length, 1);
    assert.ok(cudaFail.calls[0].includes('h264_nvenc'));
    assert.equal(cudaFail.calls[0][cudaFail.calls[0].indexOf('-gpu') + 1], '1');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

for (const device of ['cuda', 'auto']) {
  test('exportKaraokeMp4 reports corrupt source media in ' + device + ' mode', { skip: !existsSync(FFMPEG_EXE) }, async () => {
    const dir = await mkdtemp(join(tmpdir(), 'caps-corrupt-karaoke-'));
    const inputPath = join(dir, 'damaged h264_nvenc.mp4');
    const outputPath = join(dir, 'output.mp4');
    const logs = [];
    try {
      await writeFile(inputPath, 'This is not an MP4 file.');
      await assert.rejects(exportKaraokeMp4({
        inputPath, outputPath, device, style: { includeAudio: true }, durationSeconds: 1,
        cues: [{ start: 0, end: 500, text: 'Hello' }],
        onLog: ({ message }) => logs.push(message)
      }, { ffmpeg: FFMPEG_EXE }), error => {
        assert.equal(error.code, 'OUTPUT_UNWRITABLE', error.message);
        assert.match(error.message, /moov atom not found/);
        assert.doesNotMatch(error.message, /NVENC failed|update your NVIDIA driver/i);
        return true;
      });
      assert.doesNotMatch(logs.join(''), /falling back to CPU/);
      assert.equal(existsSync(outputPath), false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
}

test('exportKaraokeMp4 keeps output errors even when FFmpeg names the NVENC encoder', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'caps-karaoke-output-error-'));
  const { fakeSpawn, calls } = fakeFfmpeg([
    'Stream #0:0 -> #0:0 (rawvideo (native) -> h264 (h264_nvenc))',
    '[vost#0:0/h264_nvenc @ 00000001] Could not open encoder before EOF',
    '[out#0/mp4 @ 00000002] Error writing trailer: No space left on device'
  ].join('\n'));
  try {
    await assert.rejects(exportKaraokeMp4({
      cues: [{ start: 0, end: 500, text: 'Hello' }],
      outputPath: join(dir, 'output.mp4'),
      device: 'cuda'
    }, { spawn: fakeSpawn }), { code: 'OUTPUT_UNWRITABLE', message: /No space left on device/ });
    assert.equal(calls.length, 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('exportKaraokeMp4 maps NVENC driver and device initialization failures to CUDA_UNAVAILABLE', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'caps-karaoke-nvenc-error-'));
  const diagnostics = [
    '[h264_nvenc @ 00000001] Driver does not support the required nvenc API version. Required: 12.2 Found: 12.1',
    '[h264_nvenc @ 00000001] cuInit(0) failed -> CUDA_ERROR_NO_DEVICE: no CUDA-capable device is detected',
    '[h264_nvenc @ 00000001] No capable devices found',
    '[h264_nvenc @ 00000001] OpenEncodeSessionEx failed: unsupported device (2)',
    "Unknown encoder 'h264_nvenc'"
  ];
  try {
    const teardown = '[vost#0:0/h264_nvenc @ 00000001] Terminating thread with return code -22 (Invalid argument)\n'.repeat(8);
    for (const stderr of diagnostics) {
      const { fakeSpawn, calls } = fakeFfmpeg(stderr + '\n' + teardown);
      await assert.rejects(exportKaraokeMp4({
        cues: [{ start: 0, end: 500, text: 'Hello' }],
        outputPath: join(dir, 'output.mp4'),
        device: 'cuda'
      }, { spawn: fakeSpawn }), error => {
        assert.equal(error.code, 'CUDA_UNAVAILABLE', stderr);
        assert.match(error.message, /GPU video encoding \(NVENC\) failed/);
        assert.ok(error.cause?.message.includes(stderr));
        return true;
      });
      assert.equal(calls.length, 1);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
