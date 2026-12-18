import { extname, isAbsolute } from 'node:path';
import { CAPTION_LAYOUTS, CAPTION_FONT_SIZES, CAPTION_FONTS } from '../captions/layout.js';
import { validateKaraokeStyle } from '../karaoke/templates.js';
import { isSupportedModel, NO_MODEL } from '../model-catalog.js';

export const IPC_CHANNELS = Object.freeze({
  GET_LEGAL_DOCUMENT: 'caps:get-legal-document',
  GET_APP_UPDATE: 'caps:get-app-update', CHECK_APP_UPDATE: 'caps:check-app-update',
  DOWNLOAD_APP_UPDATE: 'caps:download-app-update', CANCEL_APP_UPDATE: 'caps:cancel-app-update',
  RESTART_FOR_UPDATE: 'caps:restart-for-update', DISMISS_APP_UPDATE_NOTICE: 'caps:dismiss-app-update-notice',
  OPEN_RELEASE_PAGE: 'caps:open-release-page',
  SET_AUTO_UPDATE: 'caps:set-auto-update', APP_UPDATE_CHANGED: 'caps:app-update-changed',
  GET_MODEL_DOWNLOADS: 'caps:get-model-downloads', INSTALL_MODEL: 'caps:install-model',
  DELETE_MODEL: 'caps:delete-model',
  CREATE_MEDIA_PREVIEW: 'caps:create-media-preview', MEDIA_PREVIEW_PROGRESS: 'caps:media-preview-progress',
  CANCEL_MODEL_INSTALL: 'caps:cancel-model-install', MODEL_DOWNLOADS_CHANGED: 'caps:model-downloads-changed',
  SELECT_INPUT: 'caps:select-input', INSPECT_INPUT: 'caps:inspect-input',
  CHECK_BATCH: 'caps:check-batch', CANCEL_JOB: 'caps:cancel-job', JOB_PROGRESS: 'caps:job-progress', JOB_LOG: 'caps:job-log',
  START_QUEUE: 'caps:start-queue', ADD_QUEUE: 'caps:add-queue', MOVE_QUEUE: 'caps:move-queue', QUEUE_CHANGED: 'caps:queue-changed',
  GET_PREVIEW: 'caps:get-preview',
  OPEN_SRT: 'caps:open-srt',
  GET_KARAOKE_TIMELINE: 'caps:get-karaoke-timeline',
  LIST_KARAOKE_TEMPLATES: 'caps:list-karaoke-templates',
  SAVE_KARAOKE_TEMPLATE: 'caps:save-karaoke-template',
  EXPORT_KARAOKE_MP4: 'caps:export-karaoke-mp4',
  CANCEL_KARAOKE_EXPORT: 'caps:cancel-karaoke-export',
  KARAOKE_EXPORT_PROGRESS: 'caps:karaoke-export-progress',
  SELECT_KARAOKE_OUTPUT: 'caps:select-karaoke-output',
  LIST_SYSTEM_FONTS: 'caps:list-system-fonts',
  SAVE_CAPTIONS: 'caps:save-captions',
  GET_DIAGNOSTICS: 'caps:get-diagnostics', GET_SETTINGS: 'caps:get-settings', SAVE_SETTINGS: 'caps:save-settings',
  OPEN_OUTPUT_FOLDER: 'caps:open-output-folder', COPY_TEXT: 'caps:copy-text',
  GET_MACOS_RUNTIME: 'caps:get-macos-runtime', INSTALL_MACOS_RUNTIME: 'caps:install-macos-runtime',
  CANCEL_MACOS_RUNTIME: 'caps:cancel-macos-runtime', MACOS_RUNTIME_CHANGED: 'caps:macos-runtime-changed'
});

export const SUPPORTED_EXTENSIONS = Object.freeze([
  '.srt', '.mp4', '.mov', '.mkv', '.avi', '.webm', '.mp3', '.wav', '.m4a', '.aac', '.flac', '.ogg'
]);

const MODES = new Set(['social-media']);
const DEVICES = new Set(['auto', 'cpu', 'cuda', 'xpu', 'mps']);
const COMPUTE_TYPES = new Set(['default', 'float16', 'float32', 'int8']);
const OUTPUT_BEHAVIORS = new Set(['beside-input', 'choose']);
const START_FIELDS = new Set(['inputPath', 'outputPath', 'overwrite', 'mode', 'language', 'model', 'whisperxPath', 'device', 'deviceIndex', 'computeType', 'grouping', 'karaoke']);
const SETTINGS_FIELDS = new Set(['mode', 'orientation', 'fontSize', 'fontFamily', 'language', 'model', 'whisperxPath', 'device', 'deviceIndex', 'computeType', 'outputBehavior', 'outputSuffix', 'timing', 'karaoke', 'editorColumns']);
const EDITOR_COLUMN_FIELDS = new Set(['start', 'end', 'duration', 'cps', 'cpl', 'gap']);

function validateFontFamily(value) {
  if (value !== undefined && (typeof value !== 'string' || !Object.hasOwn(CAPTION_FONTS, value))) {
    throw new DesktopRequestError('INVALID_REQUEST', 'Choose a supported caption font.');
  }
}

function validateFontSize(value) {
  if (value !== undefined && !CAPTION_FONT_SIZES.includes(value)) {
    throw new DesktopRequestError('INVALID_REQUEST', 'Choose a Premiere caption size: 60, 65, or 70.');
  }
}

function validateOrientation(value) {
  if (value !== undefined && (typeof value !== 'string' || !Object.hasOwn(CAPTION_LAYOUTS, value))) {
    throw new DesktopRequestError('INVALID_REQUEST', 'Choose a video orientation: 9:16, 4:5, or 16:9.');
  }
}

export class DesktopRequestError extends Error {
  constructor(code, message) { super(message); this.name = 'DesktopRequestError'; this.code = code; }
}

function assertRecord(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new DesktopRequestError('INVALID_REQUEST', `${label} must be an object.`);
}

function assertKnownFields(value, allowed) {
  const unknown = Object.keys(value).find((key) => !allowed.has(key));
  if (unknown) throw new DesktopRequestError('INVALID_REQUEST', `Unknown field: ${unknown}`);
}

function optionalString(value, label, allowEmpty = false) {
  if (value !== undefined && (typeof value !== 'string' || (!allowEmpty && !value.trim()))) throw new DesktopRequestError('INVALID_REQUEST', `${label} must be ${allowEmpty ? 'a string' : 'a non-empty string'}.`);
}

function numberInRange(value, label, min, max) {
  if (!Number.isFinite(value) || value < min || value > max) throw new DesktopRequestError('INVALID_REQUEST', `${label} must be between ${min} and ${max}.`);
}

function validateTiming(value) {
  assertRecord(value, 'timing');
  assertKnownFields(value, new Set(['minDurationMs', 'bridgeGapMs']));
  if (value.minDurationMs !== undefined) numberInRange(value.minDurationMs, 'timing.minDurationMs', 1, 10000);
  if (value.bridgeGapMs !== undefined) numberInRange(value.bridgeGapMs, 'timing.bridgeGapMs', 0, 5000);
}

function validateCommon(value, allowEmptyPaths = false) {
  if (value.mode !== undefined && !MODES.has(value.mode)) throw new DesktopRequestError('INVALID_REQUEST', 'Unsupported caption mode.');
  optionalString(value.language, 'language');
  optionalString(value.model, 'model', allowEmptyPaths);
  optionalString(value.whisperxPath, 'whisperxPath', allowEmptyPaths);
  if (value.device !== undefined && !DEVICES.has(value.device)) throw new DesktopRequestError('INVALID_REQUEST', 'Unsupported device.');
  if (value.deviceIndex !== undefined && (!Number.isInteger(value.deviceIndex) || value.deviceIndex < 0 || value.deviceIndex > 15)) throw new DesktopRequestError('INVALID_REQUEST', 'deviceIndex must be an integer between 0 and 15.');
  if (value.computeType !== undefined && !COMPUTE_TYPES.has(value.computeType)) throw new DesktopRequestError('INVALID_REQUEST', 'Unsupported compute type.');
}

function validateKaraokeConfig(value) {
  assertRecord(value, 'karaoke');
  const { enabled, outputPath, ...style } = value;
  if (enabled !== undefined && typeof enabled !== 'boolean') {
    throw new DesktopRequestError('INVALID_REQUEST', 'karaoke.enabled must be a boolean.');
  }
  if (outputPath !== undefined) {
    if (typeof outputPath !== 'string' || !isAbsolute(outputPath) || extname(outputPath).toLowerCase() !== '.mp4') {
      throw new DesktopRequestError('INVALID_REQUEST', 'karaoke.outputPath must be an absolute .mp4 path.');
    }
  }
  try {
    validateKaraokeStyle(style);
  } catch (error) {
    throw new DesktopRequestError('INVALID_REQUEST', error.message);
  }
}

export function validateKaraokeTemplate(value) {
  assertRecord(value, 'Caption template');
  assertKnownFields(value, new Set(['name', 'style']));
  const name = typeof value.name === 'string' ? value.name.trim() : '';
  if (!name || name.length > 60) throw new DesktopRequestError('INVALID_REQUEST', 'Enter a template name up to 60 characters.');
  assertRecord(value.style, 'Caption template style');
  try {
    return { name, style: validateKaraokeStyle(value.style) };
  } catch (error) {
    throw new DesktopRequestError('INVALID_REQUEST', error.message);
  }
}

export function validateKaraokeExportRequest(value) {
  assertRecord(value, 'Karaoke export request');
  assertKnownFields(value, new Set(['previewToken', 'outputPath', 'orientation', 'style', 'cues', 'wordMetrics']));
  if (typeof value.previewToken !== 'string' || !value.previewToken.trim()) {
    throw new DesktopRequestError('INVALID_REQUEST', 'previewToken is required.');
  }
  if (value.outputPath !== undefined) {
    if (typeof value.outputPath !== 'string' || !isAbsolute(value.outputPath) || extname(value.outputPath).toLowerCase() !== '.mp4') {
      throw new DesktopRequestError('INVALID_REQUEST', 'Karaoke output path must be an absolute .mp4 path.');
    }
    if (value.outputPath.length > 32000) throw new DesktopRequestError('PATH_TOO_LONG', 'The selected output path is too long.');
  }
  validateOrientation(value.orientation);
  if (value.style !== undefined) {
    try { validateKaraokeStyle(value.style); }
    catch (error) { throw new DesktopRequestError('INVALID_REQUEST', error.message); }
  }
  if (value.cues !== undefined) {
    if (!Array.isArray(value.cues) || value.cues.length < 1 || value.cues.length > 100000) {
      throw new DesktopRequestError('INVALID_REQUEST', 'Karaoke cues must be a non-empty array.');
    }
    for (const cue of value.cues) {
      if (!cue || typeof cue !== 'object' || Array.isArray(cue)) {
        throw new DesktopRequestError('INVALID_REQUEST', 'Each karaoke cue must be an object.');
      }
      if (!Number.isFinite(cue.start) || !Number.isFinite(cue.end) || cue.start < 0 || cue.end <= cue.start) {
        throw new DesktopRequestError('INVALID_REQUEST', 'Each karaoke cue must have valid start and end times.');
      }
      if (typeof cue.text !== 'string' || !cue.text.trim() || cue.text.length > 10000) {
        throw new DesktopRequestError('INVALID_REQUEST', 'Each karaoke cue must have non-empty text.');
      }
      if (cue.words !== undefined) {
        if (!Array.isArray(cue.words) || cue.words.length > 500) {
          throw new DesktopRequestError('INVALID_REQUEST', 'Karaoke cue words must be a valid array.');
        }
        for (const word of cue.words) {
          if (!word || typeof word !== 'object' || Array.isArray(word)
            || typeof word.text !== 'string' || !word.text.trim() || word.text.length > 500
            || !Number.isFinite(word.start) || !Number.isFinite(word.end) || word.start < 0 || word.end < word.start) {
            throw new DesktopRequestError('INVALID_REQUEST', 'Invalid word timing in karaoke cue.');
          }
        }
      }
    }
  }
  if (value.wordMetrics !== undefined) {
    if (!Array.isArray(value.wordMetrics) || value.wordMetrics.length > 100000) {
      throw new DesktopRequestError('INVALID_REQUEST', 'wordMetrics must be an array.');
    }
    for (const metric of value.wordMetrics) {
      if (metric === undefined || metric === null) continue;
      if (typeof metric !== 'object' || Array.isArray(metric)) {
        throw new DesktopRequestError('INVALID_REQUEST', 'Each wordMetrics entry must be an object.');
      }
      if (!Array.isArray(metric.widths) || metric.widths.length > 500
        || metric.widths.some((w) => !Number.isFinite(w) || w < 0 || w > 100000)) {
        throw new DesktopRequestError('INVALID_REQUEST', 'wordMetrics.widths must be an array of finite numbers.');
      }
      if (metric.inkBounds !== undefined && (!Array.isArray(metric.inkBounds)
        || metric.inkBounds.length !== metric.widths.length || metric.inkBounds.some((bounds) => bounds !== null
          && (!Array.isArray(bounds) || bounds.length !== 4
            || bounds.some((edge) => !Number.isFinite(edge) || Math.abs(edge) > 100000)
            || bounds[0] >= bounds[2] || bounds[1] >= bounds[3])))) {
        throw new DesktopRequestError('INVALID_REQUEST', 'wordMetrics.inkBounds must contain valid bounds for each word.');
      }
      if (metric.spaceWidth !== undefined && (!Number.isFinite(metric.spaceWidth) || metric.spaceWidth < 0 || metric.spaceWidth > 10000)) {
        throw new DesktopRequestError('INVALID_REQUEST', 'wordMetrics.spaceWidth must be a finite number.');
      }
      if (metric.baselineOffset !== undefined && (!Number.isFinite(metric.baselineOffset) || Math.abs(metric.baselineOffset) > 10000)) {
        throw new DesktopRequestError('INVALID_REQUEST', 'wordMetrics.baselineOffset must be a finite number.');
      }
      if (metric.glyphHeight !== undefined && (!Number.isFinite(metric.glyphHeight) || metric.glyphHeight <= 0 || metric.glyphHeight > 10000)) {
        throw new DesktopRequestError('INVALID_REQUEST', 'wordMetrics.glyphHeight must be a positive finite number.');
      }
      if (metric.opticalOffsetY !== undefined && (!Number.isFinite(metric.opticalOffsetY) || Math.abs(metric.opticalOffsetY) > 10000)) {
        throw new DesktopRequestError('INVALID_REQUEST', 'wordMetrics.opticalOffsetY must be a finite number.');
      }
    }
  }
  return structuredClone(value);
}

export function validateStartRequest(value) {
  assertRecord(value, 'Job request');
  assertKnownFields(value, START_FIELDS);
  if (typeof value.inputPath !== 'string' || !isAbsolute(value.inputPath)) throw new DesktopRequestError('INVALID_REQUEST', 'inputPath must be an absolute path.');
  if (!SUPPORTED_EXTENSIONS.includes(extname(value.inputPath).toLowerCase())) throw new DesktopRequestError('INVALID_REQUEST', 'Unsupported input file type.');
  if (value.outputPath !== undefined && (typeof value.outputPath !== 'string' || !isAbsolute(value.outputPath))) throw new DesktopRequestError('INVALID_REQUEST', 'outputPath must be an absolute path.');
  if (value.overwrite !== undefined && typeof value.overwrite !== 'boolean') throw new DesktopRequestError('INVALID_REQUEST', 'overwrite must be a boolean.');
  if (value.grouping !== undefined) {
    assertRecord(value.grouping, 'grouping');
    assertKnownFields(value.grouping, new Set(['timing', 'orientation', 'fontSize', 'fontFamily']));
    validateOrientation(value.grouping.orientation);
    validateFontSize(value.grouping.fontSize);
    validateFontFamily(value.grouping.fontFamily);
    if (value.grouping.timing !== undefined) validateTiming(value.grouping.timing);
  }
  if (value.karaoke !== undefined) validateKaraokeConfig(value.karaoke);
  validateCommon(value);
  if (value.model !== undefined && !isSupportedModel(value.model)
    && !(value.model === NO_MODEL && extname(value.inputPath).toLowerCase() === '.srt')) throw new DesktopRequestError('INVALID_REQUEST', 'Choose Large v3 Turbo or Small.');
  return structuredClone(value);
}

export function validateBatchRequests(value) {
  if (!Array.isArray(value) || value.length < 1 || value.length > 100) throw new DesktopRequestError('INVALID_REQUEST', 'A batch must contain between 1 and 100 files.');
  const requests = value.map(validateStartRequest);
  const outputs = new Set();
  for (const request of requests) {
    if (!request.outputPath) throw new DesktopRequestError('INVALID_REQUEST', 'Every batch item requires an output path.');
    const key = request.outputPath.toLowerCase();
    if (outputs.has(key)) throw new DesktopRequestError('INVALID_REQUEST', 'Each batch item must use a different output path.');
    outputs.add(key);
  }
  return requests;
}

function validateEditorColumns(value) {
  assertRecord(value, 'editorColumns');
  assertKnownFields(value, EDITOR_COLUMN_FIELDS);
  for (const [key, flag] of Object.entries(value)) {
    if (typeof flag !== 'boolean') {
      throw new DesktopRequestError('INVALID_REQUEST', `editorColumns.${key} must be a boolean.`);
    }
  }
}

export function validateSettings(value) {
  assertRecord(value, 'Settings');
  assertKnownFields(value, SETTINGS_FIELDS);
  validateOrientation(value.orientation);
  validateFontSize(value.fontSize);
  validateFontFamily(value.fontFamily);
  validateCommon(value, true);
  if (value.outputBehavior !== undefined && !OUTPUT_BEHAVIORS.has(value.outputBehavior)) throw new DesktopRequestError('INVALID_REQUEST', 'Unsupported output behavior.');
  if (value.outputSuffix !== undefined && (typeof value.outputSuffix !== 'string' || value.outputSuffix.length > 64)) throw new DesktopRequestError('INVALID_REQUEST', 'Output file suffix must be a string up to 64 characters.');
  if (value.timing !== undefined) validateTiming(value.timing);
  if (value.karaoke !== undefined) validateKaraokeConfig(value.karaoke);
  if (value.editorColumns !== undefined) validateEditorColumns(value.editorColumns);
  return structuredClone(value);
}

export function validateQueueChange(value, moving = false) {
  assertRecord(value, 'Queue change');
  assertKnownFields(value, new Set(moving ? ['queueId', 'itemId', 'beforeId'] : ['queueId', 'requests']));
  const validId = (id) => typeof id === 'string' && /^[a-f0-9-]{36}$/i.test(id);
  if (!validId(value.queueId)) throw new DesktopRequestError('INVALID_REQUEST', 'Invalid queue.');
  if (moving) {
    if (!validId(value.itemId) || (value.beforeId !== null && !validId(value.beforeId))) throw new DesktopRequestError('INVALID_REQUEST', 'Invalid queue item.');
    return structuredClone(value);
  }
  return { queueId: value.queueId, requests: validateBatchRequests(value.requests) };
}

export function validateOutputPath(value) {
  if (typeof value !== 'string' || !isAbsolute(value)) throw new DesktopRequestError('INVALID_REQUEST', 'Output path must be absolute.');
  const ext = extname(value).toLowerCase();
  if (ext !== '.srt' && ext !== '.mp4') throw new DesktopRequestError('INVALID_REQUEST', 'Output path must use the .srt or .mp4 extension.');
  if (value.length > 32000) throw new DesktopRequestError('PATH_TOO_LONG', 'The selected output path is too long.');
  return value;
}

export function serializeError(error) {
  return { name: error?.name ?? 'Error', code: error?.code ?? 'UNKNOWN', message: error?.message ?? 'An unknown error occurred.' };
}
