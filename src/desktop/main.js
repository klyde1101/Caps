import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, shell, nativeTheme } from 'electron';
import { readFile, stat } from 'node:fs/promises';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DesktopRequestError, IPC_CHANNELS, SUPPORTED_EXTENSIONS, serializeError, validateBatchRequests, validateKaraokeExportRequest, validateOutputPath, validateStartRequest, validateQueueChange } from './ipc-contract.js';
import { parseSrt } from '../parsers/whisperx-srt.js';
import { captionTimingError } from '../captions/timing.js';
import { createJobEventForwarder } from './job-event-forwarder.js';
import { JobController } from './job-controller.js';
import { createPreviewStore } from './preview-store.js';
import { createMediaPreview } from './media-preview.js';
import { ffmpegExecutable } from '../whisperx-runner.js';
import { MacosRuntimeManager } from './macos-runtime-manager.js';
import { createKaraokeTemplateStore, createSettingsStore } from './settings-store.js';
import { createSplashWindowOptions, createWindowOptions, SECURITY_WEB_PREFERENCES } from './window-config.js';
import { prepareOutput } from './output-safeguards.js';
import { ModelDownloadManager } from './model-download-manager.js';
import { AppUpdates } from './app-updates.js';
import { readLegalDocument } from './legal-documents.js';
import { protectWindowClose } from './window-close-guard.js';
import { protectRendererFromFraming } from './renderer-policy.js';
import { createWarmTranscriberPool } from '../warm-transcriber.js';
import { AVAILABLE_MODELS, NO_MODEL, modelLabel } from '../model-catalog.js';

import { captionOutputPath, karaokeOutputPath } from '../captions/output-path.js';
import { cancelledError } from '../errors.js';
import { exportKaraokeMp4 } from '../karaoke/mp4-exporter.js';
import { listSystemFonts } from './system-fonts.js';

const APP_ID = 'com.caps.desktop';
const debugTimingEnabled = process.env.CAPS_DEBUG_TIMING === '1';
const startupStarted = debugTimingEnabled ? performance.now() : 0;
const MAX_SRT_BYTES = 50 * 1024 * 1024;
if (process.platform === 'win32') app.setAppUserModelId(APP_ID);
nativeTheme.themeSource = 'dark';
const runtimeDirectory = process.env.PORTABLE_EXECUTABLE_DIR
  || (app.isPackaged ? (process.platform === 'darwin' ? app.getPath('userData') : dirname(process.execPath)) : undefined);
if (runtimeDirectory) {
  process.env.CAPS_APP_ROOT = runtimeDirectory;
  if (process.platform !== 'darwin') app.setPath('userData', join(runtimeDirectory, 'data'));
}
// One writer per installation for settings, downloads and queued app updates.
if (!app.requestSingleInstanceLock()) app.exit(0);
app.on('second-instance', () => {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show(); mainWindow.focus();
});

function startupLog(stage, error = '') {
  if (!debugTimingEnabled) return;
  try { const root = runtimeDirectory || process.cwd(); mkdirSync(join(root, 'data'), { recursive: true });
    appendFileSync(join(root, 'data', 'startup.log'), new Date().toISOString() + ' ' + stage + ' ' + (error.stack || error) + '\n');
  } catch {}
}
startupLog('main-entry');
process.on('uncaughtException', error => { startupLog('uncaught-exception', error); app.exit(1); });
process.on('unhandledRejection', error => { startupLog('unhandled-rejection', error ?? 'Unknown rejection'); app.exit(1); });

const desktopDirectory = dirname(fileURLToPath(import.meta.url));
const rendererPath = join(desktopDirectory, 'renderer', 'index.html');
const rendererUrl = pathToFileURL(rendererPath).href;
const previews = createPreviewStore();
const mediaPreviews = createMediaPreview({ root: runtimeDirectory || resolve(desktopDirectory, '../..'),
  inputForToken: token => previews.input(token), ffmpeg: ffmpegExecutable() });
let activeKaraokeExport;
const warmTranscribers = createWarmTranscriberPool();
const jobs = new JobController(async (request) => {
  if (typeof request.alignedSrt === 'string') {
    const { generateCaptionJob } = await import('../application/generate-caption-job.js');
    return previews.register(await generateCaptionJob(request, { alignedSrt: request.alignedSrt }), request.inputPath);
  }
  const { generateCaptionBatchJob } = await import('../application/generate-caption-batch-job.js');
  return generateCaptionBatchJob(request, { finalizeResult: (result) => previews.register(result, result.inputPath) });
}, {
  createTranscriber: async (options) => {
    return warmTranscribers.acquire(options);
  }
});
let mainWindow;
let splashWindow;
let settingsStore;
let launchComplete = false;
let diagnosticsCache;
let diagnosticsPromise;
let downloadShutdownComplete = false;
let updateLaunchComplete = false;
let relaunchAfterUpdate = false;
let downloadsReady = Promise.resolve();
let admittingJobs = 0;
const installedDownloadIds = new Set();
const macosRuntime = new MacosRuntimeManager({
  root: runtimeDirectory || resolve(desktopDirectory, '../..'),
  version: app.getVersion(),
  onChange(snapshot) {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(IPC_CHANNELS.MACOS_RUNTIME_CHANGED, snapshot);
  }
});
const packagedRuntimeMatch = runtimeDirectory
  ? relative(runtimeDirectory, process.execPath).replace(/\\/g, '/').match(/^(dist\/app-[a-f0-9]{24})\/Caps\.exe$/i)
  : null;
const isWinInstalledUpdater = app.isPackaged && process.platform === 'win32' && Boolean(process.env.PORTABLE_EXECUTABLE_DIR) && Boolean(packagedRuntimeMatch);
const isMacPackagedUpdater = app.isPackaged && process.platform === 'darwin';
const appUpdates = new AppUpdates({
  root: runtimeDirectory || process.cwd(),
  version: app.getVersion(),
  enabled: isWinInstalledUpdater || isMacPackagedUpdater,
  linkOnly: isMacPackagedUpdater,
  currentRuntimeDirectory: packagedRuntimeMatch?.[1],
  onChange(snapshot) {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(IPC_CHANNELS.APP_UPDATE_CHANGED, snapshot);
  }
});
let updateTimer, updateInterval;
const modelDownloads = new ModelDownloadManager({
  root: runtimeDirectory || resolve(desktopDirectory, '../..'),
  isModelInUse: () => jobs.active || admittingJobs > 0,
  onChange(snapshot) {
    for (const [id, state] of Object.entries(snapshot.models)) {
      if (state.state === 'installed' && !installedDownloadIds.has(id)) {
        installedDownloadIds.add(id); diagnosticsCache = undefined;
        void scheduleEnginePrewarm();
      }
      if (state.state !== 'installed' && installedDownloadIds.delete(id)) diagnosticsCache = undefined;
    }
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(IPC_CHANNELS.MODEL_DOWNLOADS_CHANGED, snapshot);
  }
});

export const WINDOW_OPTIONS = Object.freeze(createWindowOptions(join(desktopDirectory, 'preload.cjs')));
export const SPLASH_WINDOW_OPTIONS = Object.freeze(createSplashWindowOptions());
export { SECURITY_WEB_PREFERENCES };

async function collectDiagnostics(settings) {
  const [whisperxModule, systemDiagnostics] = await Promise.all([
    import('../whisperx-runner.js'),
    import('./system-diagnostics.js')
  ]);
  const { defaultModel, findWhisperxRuntime, inspectInstalledModels, inspectLocalModel, verifyFfmpeg } = whisperxModule;
  const { detectCudaDevices, detectSystemMemory } = systemDiagnostics;
  const currentSettings = await settings.read();
  const [cuda, models] = await Promise.all([
    detectCudaDevices(),
    inspectInstalledModels()
  ]);
  const runtimeStatus = async (device) => {
    try {
      await verifyFfmpeg();
      const runtime = await findWhisperxRuntime({ device });
      const { executable: path, ...capabilities } = runtime;
      return { available: true, path, ...capabilities };
    } catch (error) {
      return { available: false, error: serializeError(error) };
    }
  };
  const [cpuRuntime, cudaRuntime] = await Promise.all([runtimeStatus('cpu'), runtimeStatus('cuda')]);
  const selectedRuntime = currentSettings.device === 'cpu' ? cpuRuntime
    : currentSettings.device === 'cuda' ? cudaRuntime
      : cudaRuntime.available ? cudaRuntime : cpuRuntime;
  return {
    appVersion: app.getVersion(),
    electronVersion: process.versions.electron,
    nodeVersion: process.versions.node,
    model: inspectLocalModel(currentSettings.model || defaultModel()),
    models,
    cuda,
    memory: detectSystemMemory(),
    whisperx: selectedRuntime,
    runtimes: { cpu: cpuRuntime, cuda: cudaRuntime }
  };
}

async function getDiagnostics(settings, force = false) {
  if (!force && diagnosticsCache && Date.now() - diagnosticsCache.createdAt < 300000) return diagnosticsCache.value;
  if (!force && diagnosticsPromise) return diagnosticsPromise;
  diagnosticsPromise = collectDiagnostics(settings).then((value) => {
    diagnosticsCache = { createdAt: Date.now(), value };
    return value;
  }).finally(() => { diagnosticsPromise = undefined; });
  return diagnosticsPromise;
}

function assertTrustedSender(event) {
  const contents = mainWindow?.webContents;
  const trusted = contents
    && event.sender === contents
    && event.senderFrame === contents.mainFrame
    && event.senderFrame.url === rendererUrl;
  if (!trusted) throw Object.assign(new Error('Untrusted IPC sender.'), { code: 'UNTRUSTED_SENDER' });
}

async function resolveRuntimeRequests(requests, fresh = false) {
  const { resolveDesktopRuntimeRequest } = await import('./runtime-request.js');
  const media = requests.find(request => !/\.srt$/i.test(request.inputPath));
  if (!media) return requests;
  const settings = { read: async () => media };
  const diagnostics = await getDiagnostics(settings, fresh);
  return requests.map(request => resolveDesktopRuntimeRequest(request, { diagnostics }));
}

function safeHandler(handler) {
  return async (event, ...args) => {
    try {
      assertTrustedSender(event);
      return { ok: true, value: await handler(event, ...args) };
    } catch (error) {
      return { ok: false, error: serializeError(error) };
    }
  };
}

async function scheduleEnginePrewarm() {
  if (!settingsStore || jobs.active || admittingJobs > 0 || modelDownloads.deleting) return;
  try {
    const [{ resolveDesktopRuntimeRequest }, current] = await Promise.all([
      import('./runtime-request.js'),
      settingsStore.read()
    ]);
    if (!current.model || current.model === NO_MODEL) return;
    const diagnostics = await getDiagnostics(settingsStore, false);
    const resolved = resolveDesktopRuntimeRequest({
      inputPath: 'prewarm.mp4',
      model: current.model,
      device: current.device,
      deviceIndex: current.deviceIndex,
      computeType: current.computeType,
      whisperxPath: current.whisperxPath
    }, { diagnostics });
    if (jobs.active || admittingJobs > 0 || modelDownloads.deleting) return;
    await warmTranscribers.prewarm({
      whisperxPath: resolved.whisperxPath || undefined,
      device: resolved.device,
      deviceIndex: resolved.deviceIndex,
      computeType: resolved.computeType,
      processingPolicy: resolved.processingPolicy
    });
  } catch { /* Pre-warming is best-effort; jobs still load on demand. */ }
}

function registerIpcHandlers(settings, karaokeTemplates) {
  ipcMain.handle(IPC_CHANNELS.GET_LEGAL_DOCUMENT, safeHandler(async (_event, id) => readLegalDocument(id)));
  ipcMain.handle(IPC_CHANNELS.GET_APP_UPDATE, safeHandler(async () => appUpdates.snapshot()));
  ipcMain.handle(IPC_CHANNELS.CHECK_APP_UPDATE, safeHandler(async () => appUpdates.check({ manual: true })));
  ipcMain.handle(IPC_CHANNELS.DOWNLOAD_APP_UPDATE, safeHandler(async () => appUpdates.download()));
  ipcMain.handle(IPC_CHANNELS.CANCEL_APP_UPDATE, safeHandler(async () => appUpdates.cancelDownload()));
  ipcMain.handle(IPC_CHANNELS.DISMISS_APP_UPDATE_NOTICE, safeHandler(async () => appUpdates.dismissNotice()));
  ipcMain.handle(IPC_CHANNELS.OPEN_RELEASE_PAGE, safeHandler(async (_event, value) => {
    const candidate = typeof value === 'string' && value.trim() ? value : 'https://github.com/klyde1101/Caps/releases';
    const url = new URL(candidate);
    if (url.protocol !== 'https:' || url.hostname !== 'github.com' || url.username || url.password || url.port ||
        !url.pathname.startsWith('/klyde1101/Caps/releases')) {
      throw new DesktopRequestError('INVALID_REQUEST', 'Unsupported release page address.');
    }
    await shell.openExternal(url.href);
    return { opened: true };
  }));
  ipcMain.handle(IPC_CHANNELS.RESTART_FOR_UPDATE, safeHandler(async () => {
    if (!appUpdates.pending) throw new DesktopRequestError('NO_UPDATE_READY', 'No downloaded update is ready to install.');
    if (!mainWindow || mainWindow.isDestroyed()) return { restarting: false };
    relaunchAfterUpdate = true;
    mainWindow.close();
    return { restarting: true };
  }));
  ipcMain.handle(IPC_CHANNELS.SET_AUTO_UPDATE, safeHandler(async (_event, automatic) => {
    if (!automatic) relaunchAfterUpdate = false;
    const snapshot = await appUpdates.setAutomatic(automatic);
    if (automatic) void appUpdates.check({ manual: false });
    return snapshot;
  }));
  ipcMain.handle(IPC_CHANNELS.CREATE_MEDIA_PREVIEW, safeHandler(async (event, token) =>
    mediaPreviews.create(token, progress => { if (!event.sender.isDestroyed()) event.sender.send(IPC_CHANNELS.MEDIA_PREVIEW_PROGRESS, progress); })));
  const jobHandler = handler => safeHandler(async (...args) => {
    if (modelDownloads.deleting) throw Object.assign(new Error('Wait for model deletion to finish.'), { code: 'MODEL_BUSY' });
    admittingJobs++;
    mainWindow?.setProgressBar(2, { mode: 'indeterminate' });
    let completed = false;
    try { const result = await handler(...args); completed = true; return result; }
    finally {
      admittingJobs--; mainWindow?.setProgressBar(-1);
      if (completed && mainWindow && !mainWindow.isFocused()) { mainWindow.flashFrame(true); mainWindow.once('focus', () => mainWindow?.flashFrame(false)); }
    }
  });
  ipcMain.handle(IPC_CHANNELS.DELETE_MODEL, safeHandler(async (_event, id) => {
    await downloadsReady;
    modelDownloads.paths(id);
    if (jobs.active || admittingJobs > 0) throw Object.assign(new Error('Finish or cancel the current job before deleting a model.'), { code: 'MODEL_BUSY' });
    const snapshot = await modelDownloads.deleteModel(id);
    diagnosticsCache = undefined;
    const stored = await settings.read();
    if (stored.model === id) {
      const fallback = AVAILABLE_MODELS.find(spec => snapshot.models[spec.id]?.state === 'installed')?.id ?? NO_MODEL;
      await settings.save({ ...stored, model: fallback });
      snapshot.selectedModel = fallback;
    }
    return snapshot;
  }));
  ipcMain.handle(IPC_CHANNELS.GET_MODEL_DOWNLOADS, safeHandler(async () => { await downloadsReady; return modelDownloads.snapshot(); }));
  ipcMain.handle(IPC_CHANNELS.INSTALL_MODEL, safeHandler(async (_event, id) => { await downloadsReady; return modelDownloads.start(id); }));
  ipcMain.handle(IPC_CHANNELS.CANCEL_MODEL_INSTALL, safeHandler(async (_event, id) => { await downloadsReady; return modelDownloads.cancel(id); }));
  ipcMain.handle(IPC_CHANNELS.SELECT_INPUT, safeHandler(async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Supported media and subtitles', extensions: SUPPORTED_EXTENSIONS.map((extension) => extension.slice(1)) }]
    });
    return result.canceled ? [] : result.filePaths;
  }));

  ipcMain.handle(IPC_CHANNELS.INSPECT_INPUT, safeHandler(async (_event, inputPath) => {
    const request = validateStartRequest({ inputPath });
    const details = await stat(request.inputPath);
    if (!details.isFile()) throw Object.assign(new Error('The selected input is not a file.'), { code: 'INVALID_INPUT' });
    return { path: request.inputPath, name: basename(request.inputPath), extension: extname(request.inputPath).slice(1).toUpperCase(), size: details.size };
  }));

  ipcMain.handle(IPC_CHANNELS.CHECK_BATCH, safeHandler(async (_event, values) => {
    const requests = validateBatchRequests(values);
    const conflicts = [];
    for (let index = 0; index < requests.length; index += 1) {
      const request = requests[index];
      try {
        await prepareOutput({ inputPath: request.inputPath, outputPath: request.outputPath, overwrite: false });
      } catch (error) {
        if (error.code === 'OUTPUT_CONFLICT') conflicts.push(index);
        else throw error;
      }
    }
    return { conflicts };
  }));

  const prepareQueueRequests = async (values, fresh = true) => {
    const requests = await resolveRuntimeRequests(validateBatchRequests(values), fresh);
    for (const request of requests) await prepareOutput({ inputPath: request.inputPath, outputPath: request.outputPath, overwrite: request.overwrite });
    return requests;
  };
  ipcMain.handle(IPC_CHANNELS.START_QUEUE, jobHandler(async (event, values) => {
    const requests = await prepareQueueRequests(values);
    const forwarder = createJobEventForwarder((type, payload) => { if (type !== 'log') { if (Number.isFinite(payload.percent) && payload.percent > 0 && !payload.indeterminate) mainWindow?.setProgressBar(Math.min(.99, payload.percent / 100)); else mainWindow?.setProgressBar(2, { mode: 'indeterminate' }); } event.sender.send(type === 'log' ? IPC_CHANNELS.JOB_LOG : IPC_CHANNELS.JOB_PROGRESS, payload); });
    try {
      return await jobs.startQueue(requests, { onProgress: forwarder.progress, onLog: forwarder.log,
        onQueue: (snapshot) => { forwarder.flush(); event.sender.send(IPC_CHANNELS.QUEUE_CHANGED, snapshot); } });
    } finally { forwarder.flush(); }
  }));
  ipcMain.handle(IPC_CHANNELS.ADD_QUEUE, safeHandler(async (_event, value) => {
    const { queueId, requests } = validateQueueChange(value);
    return jobs.enqueue(queueId, await prepareQueueRequests(requests, false));
  }));
  ipcMain.handle(IPC_CHANNELS.MOVE_QUEUE, safeHandler(async (_event, value) => {
    const { queueId, itemId, beforeId } = validateQueueChange(value, true);
    return jobs.moveQueued(queueId, itemId, beforeId);
  }));
  ipcMain.handle(IPC_CHANNELS.CANCEL_JOB, safeHandler(async () => jobs.cancel()));
  ipcMain.handle(IPC_CHANNELS.GET_PREVIEW, safeHandler(async (_event, request) => previews.page(request)));
  ipcMain.handle(IPC_CHANNELS.OPEN_SRT, safeHandler(async (_event, paths) => {
    if (!Array.isArray(paths) || paths.length < 1 || paths.length > 100) {
      throw new DesktopRequestError('INVALID_REQUEST', 'Select at least one SRT file to edit.');
    }
    const results = [];
    for (const filePath of paths) {
      if (typeof filePath !== 'string' || !isAbsolute(filePath) || extname(filePath).toLowerCase() !== '.srt') {
        throw new DesktopRequestError('INVALID_REQUEST', 'Only local .srt subtitle files can be opened directly for editing.');
      }
      const details = await stat(filePath);
      if (!details.isFile()) {
        throw new DesktopRequestError('INVALID_INPUT', 'The selected input is not a file.');
      }
      if (details.size > MAX_SRT_BYTES) {
        throw new DesktopRequestError('INVALID_INPUT', `${basename(filePath)} is too large to open in the caption editor.`);
      }
      const content = await readFile(filePath, 'utf8');
      const cues = parseSrt(content);
      if (!cues.length) {
        throw new DesktopRequestError('INVALID_REQUEST', `${basename(filePath)} does not contain any readable SRT captions.`);
      }
      const alignedWordCount = cues.reduce((total, cue) => total + cue.text.trim().split(/\s+/).filter(Boolean).length, 0);
      const timingError = captionTimingError(cues);
      results.push(previews.register({
        outputPath: filePath,
        inputName: basename(filePath),
        generatedCaptionCount: cues.length,
        alignedWordCount,
        validation: { valid: !timingError },
        processingDurationMs: 0,
        totalElapsedMs: 0
      }, filePath));
    }
    return { results };
  }));
  ipcMain.handle(IPC_CHANNELS.GET_KARAOKE_TIMELINE, safeHandler(async (_event, previewToken) => previews.karaokeTimeline(previewToken)));
  ipcMain.handle(IPC_CHANNELS.LIST_SYSTEM_FONTS, safeHandler(async () => listSystemFonts()));
  ipcMain.handle(IPC_CHANNELS.SELECT_KARAOKE_OUTPUT, safeHandler(async (_event, suggestedPath) => {
    let defaultPath;
    if (suggestedPath !== undefined && suggestedPath !== null && suggestedPath !== '') {
      if (typeof suggestedPath !== 'string' || !isAbsolute(suggestedPath) || suggestedPath.length > 32000) {
        throw new DesktopRequestError('INVALID_REQUEST', 'Suggested output path must be a valid absolute path.');
      }
      defaultPath = suggestedPath;
    }
    const result = await dialog.showSaveDialog(mainWindow, {
      title: 'Export Karaoke MP4',
      defaultPath,
      filters: [{ name: 'MP4 Video', extensions: ['mp4'] }]
    });
    return result.canceled ? null : result.filePath;
  }));
  ipcMain.handle(IPC_CHANNELS.EXPORT_KARAOKE_MP4, safeHandler(async (event, rawRequest) => {
    if (activeKaraokeExport) throw Object.assign(new Error('A karaoke video export is already running.'), { code: 'JOB_ACTIVE' });
    const request = validateKaraokeExportRequest(rawRequest);
    const controller = new AbortController();
    const { signal } = controller;
    let progressStarted = false;
    // Reserve the export before preparation starts so Cancel and quit can see the full operation.
    const promise = Promise.resolve().then(async () => {
      signal.throwIfAborted();
      const timeline = await previews.karaokeTimeline(request.previewToken);
      signal.throwIfAborted();
      const cues = Array.isArray(request.cues) && request.cues.length ? request.cues : timeline.cues;
      const orientation = request.orientation ?? timeline.orientation;
      const storedSettings = await settings.read().catch(() => ({}));
      signal.throwIfAborted();
      const outputPath = validateOutputPath(request.outputPath ?? karaokeOutputPath(timeline.inputPath || timeline.outputPath, orientation, storedSettings.outputSuffix));
      if (timeline.inputPath && resolve(timeline.inputPath).toLowerCase() === resolve(outputPath).toLowerCase()) {
        throw new DesktopRequestError('INVALID_REQUEST', 'Input and output must be different files.');
      }
      progressStarted = true;
      mainWindow?.setProgressBar(2, { mode: 'indeterminate' });
      return exportKaraokeMp4({
        cues,
        style: request.style,
        orientation,
        outputPath,
        inputPath: timeline.inputPath,
        wordMetrics: request.wordMetrics,
        device: storedSettings.device ?? 'auto',
        deviceIndex: storedSettings.deviceIndex ?? 0,
        signal,
        onProgress: (progress) => {
          if (Number.isFinite(progress.percent) && progress.percent > 0) {
            mainWindow?.setProgressBar(Math.min(0.99, progress.percent / 100));
          }
          if (!event.sender.isDestroyed()) {
            event.sender.send(IPC_CHANNELS.KARAOKE_EXPORT_PROGRESS, { previewToken: request.previewToken, ...progress });
          }
        }
      });
    });
    activeKaraokeExport = { controller, promise };
    try {
      return await promise;
    } catch (error) {
      signal.throwIfAborted();
      throw error;
    } finally {
      activeKaraokeExport = undefined;
      if (progressStarted) mainWindow?.setProgressBar(-1);
    }
  }));
  ipcMain.handle(IPC_CHANNELS.CANCEL_KARAOKE_EXPORT, safeHandler(async () => {
    if (!activeKaraokeExport) return false;
    activeKaraokeExport.controller.abort(cancelledError());
    return true;
  }));
  ipcMain.handle(IPC_CHANNELS.SAVE_CAPTIONS, safeHandler(async (_event, request) => previews.save(request)));
  ipcMain.handle(IPC_CHANNELS.LIST_KARAOKE_TEMPLATES, safeHandler(() => karaokeTemplates.read()));
  ipcMain.handle(IPC_CHANNELS.SAVE_KARAOKE_TEMPLATE, safeHandler((_event, template) => karaokeTemplates.save(template)));
  ipcMain.handle(IPC_CHANNELS.GET_SETTINGS, safeHandler(async () => settings.read()));
  ipcMain.handle(IPC_CHANNELS.SAVE_SETTINGS, safeHandler(async (_event, value) => {
    const saved = await settings.save(value);
    diagnosticsCache = undefined;
    void scheduleEnginePrewarm();
    return saved;
  }));
  ipcMain.handle(IPC_CHANNELS.OPEN_OUTPUT_FOLDER, safeHandler(async (_event, outputPath) => {
    shell.showItemInFolder(validateOutputPath(outputPath));
    return true;
  }));
  ipcMain.handle(IPC_CHANNELS.COPY_TEXT, safeHandler(async (_event, value) => {
    if (typeof value !== 'string' || value.length > 5000000) throw Object.assign(new Error('Invalid text.'), { code: 'INVALID_REQUEST' });
    clipboard.writeText(value);
    return true;
  }));
  ipcMain.handle(IPC_CHANNELS.GET_MACOS_RUNTIME, safeHandler(async () => {
    if (process.platform !== 'darwin') return { state: 'ready', percent: 100, message: 'Ready.' };
    await macosRuntime.checkReady();
    return macosRuntime.snapshot();
  }));
  ipcMain.handle(IPC_CHANNELS.INSTALL_MACOS_RUNTIME, safeHandler(async () => {
    if (process.platform !== 'darwin') return { state: 'ready', percent: 100, message: 'Ready.' };
    const result = await macosRuntime.install();
    if (result.state === 'ready') {
      diagnosticsCache = undefined;
      void scheduleEnginePrewarm();
    }
    return result;
  }));
  ipcMain.handle(IPC_CHANNELS.CANCEL_MACOS_RUNTIME, safeHandler(() => macosRuntime.cancel()));
  ipcMain.handle(IPC_CHANNELS.GET_DIAGNOSTICS, safeHandler(async (_event, force = false) => {
    if (typeof force !== 'boolean') throw Object.assign(new Error('Invalid diagnostics request.'), { code: 'INVALID_REQUEST' });
    return getDiagnostics(settings, force);
  }));
}

function createSplashWindow() {
  return new Promise((resolveSplash) => {
    splashWindow = new BrowserWindow(SPLASH_WINDOW_OPTIONS);
    splashWindow.removeMenu();
    splashWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    splashWindow.webContents.on('will-navigate', (event) => event.preventDefault());
    splashWindow.once('ready-to-show', () => {
      if (!launchComplete && splashWindow && !splashWindow.isDestroyed()) {
        splashWindow.showInactive();
      }
      resolveSplash();
    });
    splashWindow.on('closed', () => { splashWindow = undefined; });
    splashWindow.loadFile(join(desktopDirectory, 'splash', 'index.html'));
  });
}

function installMacosMenu() {
  if (process.platform !== 'darwin') return;
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    {
      label: app.name,
      submenu: [
        { role: 'about' },
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' }
      ]
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' }
      ]
    },
    {
      label: 'Window',
      submenu: [
        { role: 'minimize' },
        { role: 'zoom' },
        { type: 'separator' },
        { role: 'front' },
        { role: 'close' }
      ]
    }
  ]));
}

function createWindow() {
  const iconFile = process.platform === 'win32' ? 'caps-icon.ico' : 'caps-icon.png';
  mainWindow = new BrowserWindow({ ...WINDOW_OPTIONS, icon: join(desktopDirectory, '../../build', iconFile) });
  protectRendererFromFraming(mainWindow.webContents.session, rendererUrl);
  mainWindow.webContents.on('did-fail-load', (_event, code, description) => startupLog('page-load-failed', code + ' ' + description));
  mainWindow.webContents.on('render-process-gone', (_event, details) => startupLog('renderer-gone', JSON.stringify(details)));
  if (process.platform !== 'darwin') mainWindow.removeMenu();
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url === 'https://github.com/klyde1101' || url === 'https://github.com/klyde1101/Caps') void shell.openExternal(url);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (event) => event.preventDefault());
  mainWindow.webContents.on('will-prevent-unload', (event) => {
    const choice = dialog.showMessageBoxSync(mainWindow, {
      type: 'warning', buttons: ['Keep editing', 'Discard and exit'], defaultId: 0, cancelId: 0,
      message: 'You have unsaved caption corrections.'
    });
    if (choice === 1) event.preventDefault();
  });
  mainWindow.once('ready-to-show', () => {
    launchComplete = true;
    startupLog('window-ready', JSON.stringify({ mainToWindowMs: Math.round(performance.now() - startupStarted) }));
    if (process.env.CAPS_READY_FILE) {
      const readyFile = resolve(process.env.CAPS_READY_FILE);
      if (dirname(readyFile) === resolve(runtimeDirectory || process.cwd(), 'data')) writeFileSync(readyFile, String(process.pid));
    }
    const revealMainWindow = () => {
      mainWindow.show();
      if (splashWindow && !splashWindow.isDestroyed()) splashWindow.destroy();
    };
    revealMainWindow();
    // Network metadata and engine pre-warming never gate first paint.
    void downloadsReady.then(() => {
      void modelDownloads.refreshCatalog();
      void scheduleEnginePrewarm();
    });
  });
  protectWindowClose(mainWindow, { jobs,
    confirmCancel: () => {
      const confirmed = dialog.showMessageBoxSync(mainWindow, {
        type: 'warning',
        buttons: ['Keep Processing', 'Cancel Job and Exit'],
        defaultId: 0,
        cancelId: 0,
        message: 'A caption job is still running.',
        detail: 'Closing Caps will cancel the active transcription.'
      }) === 1;
      if (!confirmed) relaunchAfterUpdate = false;
      return confirmed;
    },
    onError: error => {
      relaunchAfterUpdate = false;
      startupLog('job-cancel-on-exit-failed', error);
      dialog.showErrorBox('Caps could not close', 'The caption job could not be stopped. Your window remains open. Try again.');
    }
  });
  mainWindow.loadFile(rendererPath);
}

app.whenReady().then(async () => {
  installMacosMenu();
  void createSplashWindow();
  void mediaPreviews.prune({ removePartials: true }).catch(() => {});
  downloadsReady = modelDownloads.initialize().catch(error => startupLog('download-state-failed', error));
  const userData = app.getPath('userData');
  settingsStore = createSettingsStore(userData);
  registerIpcHandlers(settingsStore, createKaraokeTemplateStore(userData));
  createWindow();
  void appUpdates.initialize().then(() => {
    const check = () => { if (appUpdates.snapshot().automatic) void appUpdates.check({ manual: false }); };
    updateTimer = setTimeout(check, 15000); updateTimer.unref();
    updateInterval = setInterval(check, 6 * 60 * 60 * 1000); updateInterval.unref();
  });
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

// Stop downloads only after existing job/unsaved-edit close guards have accepted exit.
app.on('will-quit', (event) => {
  if (downloadShutdownComplete) {
    if (updateLaunchComplete) return;
    event.preventDefault();
    void appUpdates.applyOnExit({ relaunch: relaunchAfterUpdate }).catch(error => startupLog('update-launch-failed', error))
      .finally(() => { updateLaunchComplete = true; app.quit(); });
    return;
  }
  event.preventDefault();
  const previewShutdown = mediaPreviews.close();
  clearTimeout(updateTimer); clearInterval(updateInterval);
  const pendingExport = activeKaraokeExport?.promise;
  activeKaraokeExport?.controller.abort(cancelledError());
  void Promise.allSettled([
    jobs.active ? jobs.cancelAndWait() : Promise.resolve(),
    previewShutdown,
    modelDownloads.shutdown(),
    warmTranscribers.shutdown(),
    appUpdates.shutdown(),
    ...(pendingExport ? [pendingExport] : [])
  ])
    .then(() => previews.close())
    .catch(error => startupLog('preview-store-shutdown-failed', error))
    .finally(() => { downloadShutdownComplete = true; app.quit(); });
});
