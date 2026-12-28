import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { runInNewContext } from 'node:vm';
import { DesktopRequestError, IPC_CHANNELS, serializeError, validateBatchRequests, validateKaraokeExportRequest, validateOutputPath, validateStartRequest } from '../src/desktop/ipc-contract.js';
import { cancelledError } from '../src/errors.js';
import { inspectLocalModel } from '../src/whisperx-runner.js';
import { JobController } from '../src/desktop/job-controller.js';
import { resolveDesktopRuntimeRequest } from '../src/desktop/runtime-request.js';
import { createKaraokeTemplateStore, createSettingsStore, DEFAULT_SETTINGS } from '../src/desktop/settings-store.js';
import { createSplashWindowOptions, createWindowOptions, SECURITY_WEB_PREFERENCES, SPLASH_SIZE, WINDOW_SIZE } from '../src/desktop/window-config.js';

const projectRoot = fileURLToPath(new URL('..', import.meta.url));

async function withTempDirectory(run) {
  const directory = await mkdtemp(join(tmpdir(), 'caps-desktop-test-'));
  try {
    await run(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test('desktop job requests reject malformed and unsupported input', () => {
  assert.throws(() => validateStartRequest(null), { code: 'INVALID_REQUEST' });
  assert.throws(() => validateStartRequest({ inputPath: 'relative.mp4' }), { code: 'INVALID_REQUEST' });
  assert.throws(() => validateStartRequest({ inputPath: 'C:\\video.exe' }), { code: 'INVALID_REQUEST' });
  assert.throws(() => validateStartRequest({ inputPath: 'C:\\video.mp4', surprise: true }), { code: 'INVALID_REQUEST' });
});

test('desktop main entry parses before packaging', () => {
  assert.doesNotThrow(() => execFileSync(process.execPath, ['--check', join(projectRoot, 'src', 'desktop', 'main.js')], { stdio: 'pipe' }));
});

test('caption templates retain styles across store instances and concurrent saves', async () => {
  await withTempDirectory(async directory => {
    const store = createKaraokeTemplateStore(directory);
    assert.deepEqual(await store.read(), []);
    const [first, second] = await Promise.all([
      store.save({ name: ' Interview ', style: { textBgEnabled: true, textBgPadding: 31, positionX: 36 } }),
      store.save({ name: 'Intro', style: { animation: 'highlight-box', boxColor: '#6C3ADE', fps: 60 } })
    ]);
    assert.equal(first.name, 'Interview');
    assert.equal(first.style.textBgPadding, 31);
    assert.equal(second.style.fps, 60);

    const reopened = createKaraokeTemplateStore(directory);
    await assert.rejects(reopened.save({ name: 'interview', style: {} }), { code: 'DUPLICATE_TEMPLATE' });
    await assert.rejects(reopened.save({ name: 'Invalid', style: { textBgColor: 'red' } }), { code: 'INVALID_REQUEST' });
    assert.deepEqual(await reopened.read(), [first, second]);
  });
});

test('desktop IPC accepts only the exact renderer window and main frame', async () => {
  const main = await readFile(join(projectRoot, 'src', 'desktop', 'main.js'), 'utf8');
  assert.match(main, /event\.sender === contents/);
  assert.match(main, /event\.senderFrame === contents\.mainFrame/);
  assert.match(main, /event\.senderFrame\.url === rendererUrl/);
  assert.doesNotMatch(main, /url\.startsWith\('file:\/\/'\)/);
});

const karaokeTimeline = {
  cues: [{ start: 0, end: 500, text: 'Hello' }],
  orientation: '9:16',
  inputPath: join(tmpdir(), 'karaoke-source.mp4')
};

function deferred() {
  let release;
  const promise = new Promise(resolve => { release = resolve; });
  return { promise, release };
}

async function karaokeExportIpc({ getTimeline = () => karaokeTimeline, readSettings, exportMp4 }) {
  const main = await readFile(join(projectRoot, 'src', 'desktop', 'main.js'), 'utf8');
  const section = (first, last) => main.slice(main.indexOf(first), main.indexOf(last, main.indexOf(first)));
  const handlers = new Map();
  const rendererUrl = 'file:///caps/index.html';
  const senderFrame = { url: rendererUrl };
  const sender = { mainFrame: senderFrame, isDestroyed: () => false };
  const event = { sender, senderFrame };
  const source = [
    'let activeKaraokeExport;',
    section('function assertTrustedSender(', 'async function resolveRuntimeRequests('),
    section('function safeHandler(', 'async function scheduleEnginePrewarm('),
    section('  ipcMain.handle(IPC_CHANNELS.EXPORT_KARAOKE_MP4,', '  ipcMain.handle(IPC_CHANNELS.SAVE_CAPTIONS,')
  ].join('\n');
  runInNewContext(source, {
    IPC_CHANNELS, DesktopRequestError, AbortController, cancelledError, serializeError, resolve,
    validateKaraokeExportRequest, validateOutputPath, rendererUrl,
    mainWindow: { webContents: sender, setProgressBar() {} },
    ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) },
    previews: { karaokeTimeline: getTimeline }, settings: { read: readSettings }, exportKaraokeMp4: exportMp4
  });
  return {
    export: () => handlers.get(IPC_CHANNELS.EXPORT_KARAOKE_MP4)(event, {
      previewToken: 'preview', outputPath: join(tmpdir(), 'karaoke-output.mp4')
    }),
    cancel: () => handlers.get(IPC_CHANNELS.CANCEL_KARAOKE_EXPORT)(event)
  };
}

test('karaoke IPC rejects a second export while settings are pending and cancels the only exporter', async () => {
  const enteredSettings = deferred();
  const settings = deferred();
  const exports = deferred();
  const signals = [];
  const ipc = await karaokeExportIpc({
    readSettings: () => { enteredSettings.release(); return settings.promise; },
    exportMp4: async ({ signal }) => {
      signals.push(signal);
      await exports.promise;
      if (signal.aborted) throw cancelledError(signal.reason);
    }
  });

  const first = ipc.export();
  await enteredSettings.promise;
  const second = ipc.export();
  settings.release({});
  await new Promise(resolve => setImmediate(resolve));
  const cancel = await ipc.cancel();
  const aborted = signals.map(signal => signal.aborted);
  exports.release();
  const [firstResult, secondResult] = await Promise.all([first, second]);

  assert.equal(cancel.value, true);
  assert.equal(secondResult.error?.code, 'JOB_ACTIVE', 'Exporter signals after Cancel: ' + JSON.stringify(aborted));
  assert.match(secondResult.error.message, /already running/);
  assert.deepEqual(aborted, [true]);
  assert.equal(firstResult.error?.code, 'CANCELLED');
  assert.equal((await ipc.cancel()).value, false);
});

for (const stage of ['timeline', 'settings']) {
  test('karaoke IPC can cancel during ' + stage + ' preparation and releases the export lock', async () => {
    const enteredPreparation = deferred();
    const preparation = deferred();
    let exports = 0;
    const hold = () => { enteredPreparation.release(); return preparation.promise; };
    const ipc = await karaokeExportIpc({
      getTimeline: stage === 'timeline' ? hold : undefined,
      readSettings: stage === 'settings' ? hold : async () => ({}),
      exportMp4: async () => { exports++; return { completed: true }; }
    });

    const first = ipc.export();
    await enteredPreparation.promise;
    const cancel = await ipc.cancel();
    preparation.release(stage === 'timeline' ? karaokeTimeline : {});
    const result = await first;

    assert.equal(cancel.value, true);
    assert.equal(result.error?.code, 'CANCELLED');
    assert.equal(exports, 0);
    assert.equal((await ipc.cancel()).value, false);
    assert.equal((await ipc.export()).value.completed, true);
    assert.equal(exports, 1);
  });
}

test('karaoke IPC releases the export lock after preparation and rendering failures', async () => {
  let failTimeline = true;
  let failExport = true;
  const ipc = await karaokeExportIpc({
    getTimeline: async () => {
      if (failTimeline) throw new DesktopRequestError('INVALID_REQUEST', 'Could not load the timeline.');
      return karaokeTimeline;
    },
    readSettings: async () => ({}),
    exportMp4: async () => {
      if (failExport) throw new Error('Could not render the export.');
      return { completed: true };
    }
  });

  assert.equal((await ipc.export()).error?.message, 'Could not load the timeline.');
  assert.equal((await ipc.cancel()).value, false);
  failTimeline = false;
  assert.equal((await ipc.export()).error?.message, 'Could not render the export.');
  assert.equal((await ipc.cancel()).value, false);
  failExport = false;
  assert.equal((await ipc.export()).value.completed, true);
});

test('desktop job requests accept supported absolute paths and settings', () => {
  const request = validateStartRequest({
    inputPath: 'C:\\Media\\clip.mp4',
    outputPath: 'C:\\Media\\clip_SOCIAL-MEDIA.srt',
    mode: 'social-media',
    language: 'en',
    device: 'cpu',
    computeType: 'int8'
  });
  assert.equal(request.mode, 'social-media');
  assert.notEqual(request, undefined);
});

test('desktop job validation supports runtime device values', () => {
  assert.doesNotThrow(() => validateStartRequest({ inputPath: 'C:\\Media\\clip.mp4', device: 'auto', deviceIndex: 0 }));
  assert.doesNotThrow(() => validateStartRequest({ inputPath: 'C:\\Media\\clip.mp4', device: 'cuda', deviceIndex: 3 }));
  assert.doesNotThrow(() => validateStartRequest({ inputPath: 'C:\\Media\\clip.mp4', device: 'xpu', deviceIndex: 1 }));
  assert.doesNotThrow(() => validateStartRequest({ inputPath: 'C:\\Media\\clip.mp4', device: 'mps' }));
  assert.throws(() => validateStartRequest({ inputPath: 'C:\\Media\\clip.mp4', device: 'directml' }), { code: 'INVALID_REQUEST' });
  assert.throws(() => validateStartRequest({ inputPath: 'C:\\Media\\clip.mp4', deviceIndex: 16 }), { code: 'INVALID_REQUEST' });
});

test('starting a Small CUDA queue refreshes free VRAM while passive diagnostics use the cache', async () => {
  const main = await readFile(join(projectRoot, 'src', 'desktop', 'main.js'), 'utf8');
  const section = (first, last) => main.slice(main.indexOf(first), main.indexOf(last, main.indexOf(first)));
  const source = [
    'let diagnosticsCache, diagnosticsPromise, admittingJobs = 0;',
    section('async function getDiagnostics(', 'async function scheduleEnginePrewarm(')
      .replace("import('./runtime-request.js')", 'runtimeRequestModule'),
    section('function registerIpcHandlers(', 'function createSplashWindow('),
    'registerIpcHandlers(settings);'
  ].join('\n');
  let freeMemoryBytes = 1e9;
  let probes = 0;
  const modelPath = join(tmpdir(), 'caps-model-fixture', 'small');
  const handlers = new Map();
  const rendererUrl = 'file:///caps/index.html';
  const senderFrame = { url: rendererUrl };
  const sender = { mainFrame: senderFrame };
  const event = { sender, senderFrame };
  runInNewContext(source, {
    IPC_CHANNELS, serializeError, validateBatchRequests, rendererUrl,
    mainWindow: { webContents: sender, setProgressBar() {}, isFocused: () => true },
    ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) },
    settings: { read: async () => ({ device: 'cuda', model: 'small' }) },
    collectDiagnostics: async () => {
      probes++;
      return { cuda: { devices: [{ index: 0, freeMemoryBytes }] }, runtimes: { cuda: { available: true }, cpu: { available: true } } };
    },
    runtimeRequestModule: {
      resolveDesktopRuntimeRequest: (request, dependencies) => resolveDesktopRuntimeRequest(request, {
        ...dependencies,
        resolveModelSelection: () => modelPath,
        inspectModel: model => ({ model, type: 'path', valid: true })
      })
    },
    prepareOutput: async () => {},
    modelDownloads: { deleting: false },
    createJobEventForwarder: () => ({ flush() {} }),
    jobs: { startQueue: async requests => requests }
  });

  const readDiagnostics = () => handlers.get(IPC_CHANNELS.GET_DIAGNOSTICS)(event);
  const availableVram = async () => (await readDiagnostics()).value.cuda.devices[0].freeMemoryBytes;
  assert.equal(await availableVram(), 1e9);
  freeMemoryBytes = 8e9;
  assert.equal(await availableVram(), 1e9);
  assert.equal(probes, 1);

  const result = await handlers.get(IPC_CHANNELS.START_QUEUE)(event, [{
    inputPath: join(tmpdir(), 'caps-queue-source.mp4'),
    outputPath: join(tmpdir(), 'caps-queue-output.srt'),
    model: 'small',
    device: 'cuda'
  }]);
  assert.equal(result.ok, true, result.error?.message);
  assert.equal(result.value[0].device, 'cuda');
  assert.equal(result.value[0].model, modelPath);
  assert.equal(await availableVram(), 8e9);

  const subtitleResult = await handlers.get(IPC_CHANNELS.START_QUEUE)(event, [{
    inputPath: join(tmpdir(), 'caps-queue-source.srt'),
    outputPath: join(tmpdir(), 'caps-queue-output.srt')
  }]);
  assert.equal(subtitleResult.ok, true, subtitleResult.error?.message);
  assert.equal(probes, 2);
});

test('job controller prevents concurrent jobs and waits for cancellation', async () => {
  let release;
  const controller = new JobController(({ signal }) => new Promise((resolve, reject) => {
    release = resolve;
    signal.addEventListener('abort', () => reject(Object.assign(new Error('cancelled'), { code: 'CANCELLED' })), { once: true });
  }));
  const first = controller.start({ inputPath: 'first.mp4' });
  const firstRejection = assert.rejects(first, { code: 'CANCELLED' });

  await assert.rejects(controller.start({ inputPath: 'second.mp4' }), { code: 'JOB_ACTIVE' });
  assert.equal(controller.active, true);
  assert.equal(await controller.cancelAndWait(), true);
  await firstRejection;
  assert.equal(controller.active, false);
  assert.equal(controller.cancel(), false);
  void release;
});

test('settings store persists validated settings and recovers from corrupt JSON', async () => {
  await withTempDirectory(async (directory) => {
    const store = createSettingsStore(directory);
    const saved = await store.save({ mode: 'social-media', language: 'fil', whisperxPath: 'custom.exe', device: 'cpu', computeType: 'int8', outputBehavior: 'choose' });
    assert.equal(saved.mode, 'social-media');
    assert.equal(saved.language, 'en');
    assert.equal(saved.whisperxPath, '');
    assert.equal(saved.computeType, 'default');
    assert.equal(saved.outputBehavior, 'beside-input');
    assert.deepEqual(await store.read(), saved);

    await writeFile(join(directory, 'settings.json'), '{broken', 'utf8');
    assert.deepEqual(await store.read(), DEFAULT_SETTINGS);
  });
});

test('settings store deep-merges partial nested settings with defaults', async () => {
  await withTempDirectory(async (directory) => {
    const store = createSettingsStore(directory);
    const saved = await store.save({ timing: { bridgeGapMs: 120 } });
    assert.deepEqual(saved.timing, { ...DEFAULT_SETTINGS.timing, bridgeGapMs: 120 });
  });
});

test('desktop media jobs require a complete local model while SRT jobs do not', () => {
  const dependencies = {
    resolveModelSelection: (model) => model === 'installed' ? 'C:\\Models\\installed' : model,
    inspectModel: (model) => model.includes('\\')
      ? { model, type: 'path', valid: true, missingFiles: [] }
      : { model, type: 'name', valid: true, missingFiles: [] }
  };
  const media = resolveDesktopRuntimeRequest({ inputPath: 'C:\\Media\\clip.mp4', model: 'installed' }, dependencies);
  assert.equal(media.model, 'C:\\Models\\installed');
  assert.throws(
    () => resolveDesktopRuntimeRequest({ inputPath: 'C:\\Media\\clip.mp4', model: 'remote-name' }, dependencies),
    { code: 'MODEL_NOT_FOUND' }
  );
  assert.deepEqual(resolveDesktopRuntimeRequest({ inputPath: 'C:\\Media\\aligned.srt', model: 'remote-name' }, dependencies), { inputPath: 'C:\\Media\\aligned.srt', model: 'remote-name' });
  assert.equal(inspectLocalModel('remote-name', dependencies).valid, false);
});

test('settings store migrates unsupported model selections to the WhisperX default', async () => {
  await withTempDirectory(async (directory) => {
    const store = createSettingsStore(directory);
    assert.equal((await store.save({ model: 'distil-large-v3' })).model, 'large-v3-turbo');
    await writeFile(join(directory, 'settings.json'), JSON.stringify({ model: 'custom/model' }), 'utf8');
    assert.equal((await store.read()).model, 'large-v3-turbo');
  });
});

test('desktop window uses production security settings', () => {
  const options = createWindowOptions('C:\\caps\\preload.cjs');
  assert.deepEqual(SECURITY_WEB_PREFERENCES, {
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
    spellcheck: false
  });
  assert.equal(options.webPreferences.preload, 'C:\\caps\\preload.cjs');
  assert.equal(options.webPreferences.nodeIntegration, false);
  assert.deepEqual(WINDOW_SIZE, { width: 1180, height: 820 });
  assert.equal(options.width, WINDOW_SIZE.width);
  assert.equal(options.height, WINDOW_SIZE.height);
  assert.equal(options.minWidth, 1000);
  assert.equal(options.minHeight, 700);
  for (const constraint of ['maxWidth', 'maxHeight']) {
    assert.equal(options[constraint], undefined, `${constraint} must not lock resizing`);
  }
  assert.equal(options.resizable, true);
  assert.equal(options.maximizable, true);
  assert.equal(options.fullscreenable, true);
});

test('launch splash is compact, frameless, and sandboxed', () => {
  const options = createSplashWindowOptions();
  assert.deepEqual(SPLASH_SIZE, { width: 360, height: 220 });
  assert.equal(options.width, 360);
  assert.equal(options.height, 220);
  assert.equal(options.frame, false);
  assert.equal(options.transparent, true);
  assert.equal(options.skipTaskbar, true);
  assert.equal(options.resizable, false);
  assert.deepEqual(options.webPreferences, SECURITY_WEB_PREFERENCES);
});

test('renderer declares a restrictive CSP and uses only the preload API', async () => {
  const html = await readFile(join(projectRoot, 'src', 'desktop', 'renderer', 'index.html'), 'utf8');
  const renderer = await readFile(join(projectRoot, 'src', 'desktop', 'renderer', 'app.js'), 'utf8');
  const styles = await readFile(join(projectRoot, 'src', 'desktop', 'renderer', 'base.css'), 'utf8');
  const workspace = await readFile(join(projectRoot, 'src', 'desktop', 'renderer', 'ready.css'), 'utf8');
  const tokens = await readFile(join(projectRoot, 'src', 'desktop', 'renderer', 'tokens.css'), 'utf8');
  const preload = await readFile(join(projectRoot, 'src', 'desktop', 'preload.cjs'), 'utf8');
  assert.match(html, /default-src 'self'/);
  assert.match(html, /connect-src 'none'/);
  assert.doesNotMatch(html, /\sstyle=/i);
  assert.doesNotMatch(renderer, /require\s*\(|node:/);
  assert.match(renderer, /window\.caps\.startQueue/);
  assert.match(renderer, /window\.caps\.getPreview/);
  assert.match(renderer, /window\.caps\.selectInputs/);
  assert.match(html, /class="mode-card"/);
  assert.match(html, /Exports are saved beside each source file\./);
  assert.match(html, /id="app-toast"[^>]*role="status"[^>]*aria-live="polite"/);
  assert.match(html, /class="mode-stage"/);
  assert.doesNotMatch(html, /[⚙✓✕]/u);
  assert.match(renderer, /settingsReturnFocus/);
  assert.match(renderer, /setAttribute\('aria-busy'/);
  assert.match(tokens, /--accent:\s*#7289DA/i);
  assert.doesNotMatch(styles, /#5eead4|#2dd4bf|45 212 191|#fdba74|#fda4af|253 164 175/i);
  assert.doesNotMatch(html, /Runs locally|class="local-note"/i);
  assert.doesNotMatch(html, /YOUR CAPTION WORKSPACE|Great stories\./);
  assert.match(html, /id="ready-title">New captions<\/h1>/);
  assert.match(html, /Turn audio and video into edit-ready captions\./);
  assert.doesNotMatch(html, /Speech, meet subtitles\.|>CAPTION GENERATOR<\/p>/);
  assert.doesNotMatch(html, /privacy-chip/);
  assert.match(html, /id="select-input" class="primary"/);
  assert.doesNotMatch(html, />0[123]<\/i>/);
  assert.match(html, /Captions use/);
  assert.match(html, /id="restore-settings" class="ghost"/);
  assert.match(tokens, /--focus:\s*var\(--accent\)/);
  assert.match(html, /class="brand-icon"[^>]*caps-logo\.svg"[^>]*alt="Caps logo"/);
  assert.match(html, /class="brand-name">Caps<\/strong>/);
  assert.doesNotMatch(html, /brand-separator|openai-logo|nvidia-logo/);
  assert.doesNotMatch(html, /class="brand-product">Transcription<\/span>/);
  assert.doesNotMatch(html, /Caption workspace|class="mark"/);
  assert.match(styles, /\.brand-icon\s*\{[^}]*width:\s*24px[^}]*height:\s*24px/s);
  assert.match(workspace, /\.workflow-grid\s*\{/);
  assert.match(styles, /overflow-y:\s*auto/);
  assert.match(styles, /@media \(max-width: 760px\)/);
  assert.match(styles, /@media \(max-width: 480px\)/);
  assert.match(styles, /prefers-reduced-motion: reduce/);
  assert.match(html, /class="settings-page processing-settings"/);
  assert.match(html, /class="settings-page model-settings"/);
  assert.match(html, /role="tablist"[^>]*aria-orientation="vertical"/);
  assert.match(preload, /selectInputs/);
  for (const channel of Object.values(IPC_CHANNELS)) assert.match(preload, new RegExp(channel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
});

test('startup uses a reduced-motion splash and defers noncritical diagnostics', async () => {
  const main = await readFile(join(projectRoot, 'src', 'desktop', 'main.js'), 'utf8');
  const renderer = await readFile(join(projectRoot, 'src', 'desktop', 'renderer', 'app.js'), 'utf8');
  const splash = await readFile(join(projectRoot, 'src', 'desktop', 'splash', 'index.html'), 'utf8');
  const splashStyles = await readFile(join(projectRoot, 'src', 'desktop', 'splash', 'styles.css'), 'utf8');
  assert.match(main, /createSplashWindow\(\)/);
  assert.match(main, /showInactive\(\)/);
  assert.match(main, /splashWindow\.destroy\(\)/);
  assert.match(splash, /role="status"/);
  assert.match(splash, /default-src 'self'/);
  assert.match(splashStyles, /prefers-reduced-motion: reduce/);
  assert.match(splashStyles, /animation: audio-pulse 1200ms ease-in-out infinite/);
  assert.match(renderer, /requestIdleCallback/);
  assert.match(renderer, /void initializeRenderer\(\)/);
});

test('desktop and renderer expose the bulk caption workflow', async () => {
  const main = await readFile(join(projectRoot, 'src', 'desktop', 'main.js'), 'utf8');
  const html = await readFile(join(projectRoot, 'src', 'desktop', 'renderer', 'index.html'), 'utf8');
  const renderer = await readFile(join(projectRoot, 'src', 'desktop', 'renderer', 'app.js'), 'utf8');
  assert.match(main, /properties:\s*\['openFile', 'multiSelections'\]/);
  assert.match(main, /app\.setAppUserModelId\(APP_ID\)/);
  assert.match(main, /const APP_ID = 'com\.caps\.desktop'/);
  assert.match(main, /PORTABLE_EXECUTABLE_DIR/);
  assert.match(main, /app\.isPackaged \?.*dirname\(process\.execPath\)/);
  assert.match(main, /app\.setPath\('userData', join\(runtimeDirectory, 'data'\)\)/);
  assert.match(html, /id="file-list"/);
  assert.match(html, /class="mode-card"/);
  assert.match(html, /saved beside each source file/i);
  assert.match(html, /id="setting-model"/);
  assert.match(html, /value="large-v3-turbo">Large v3 Turbo/);
  assert.doesNotMatch(html, /value="large-v3"/);
  assert.doesNotMatch(html, /id="setting-model-preset"/);
  assert.match(html, /value="auto">Auto/);
  assert.doesNotMatch(html, /value="xpu"|Intel XPU/);
  assert.doesNotMatch(html, /value="mps"|Apple Metal|XPU and MPS/);
  assert.match(html, /id="setting-device-index"/);
  assert.match(html, /id="setting-cuda-option" value="cuda"/);
  assert.match(html, /id="device-help"[^>]*role="status"/);
  assert.match(html, /id="model-cards"/);
  assert.match(html, /id="model-download-announcement"[^>]*role="status"/);
  assert.doesNotMatch(html, />Device 15</);
  assert.match(renderer, /model: DEFAULT_MODEL/);
  assert.doesNotMatch(renderer, /currently free|Models larger than total VRAM|insufficient VRAM/);
  assert.doesNotMatch(renderer, /GPU names and total VRAM are shown below/);
  assert.doesNotMatch(renderer, /`Ready · \$\{data\.whisperx\.path\}`|'Ready'/);
  assert.match(renderer, /device\.name[^\n]*formatStorageSize\(device\.totalMemoryBytes\)/);
  for (const removedId of ['setting-language', 'setting-compute', 'setting-output', 'setting-whisperx']) assert.doesNotMatch(html, new RegExp(`id="${removedId}"`));
  assert.doesNotMatch(html, /All four models are loaded from the local models folder/);
  assert.match(renderer, /window\.caps\.startQueue\(requests\)/);
  assert.match(renderer, /MAX_TECHNICAL_LOG_CHARACTERS/);
  assert.doesNotMatch(renderer, /technical-log'\)\.textContent \+=/);
  assert.match(renderer, /\.\.\.event\.dataTransfer\.files/);
});
