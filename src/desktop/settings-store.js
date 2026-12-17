import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { DesktopRequestError, validateKaraokeTemplate, validateSettings } from './ipc-contract.js';
import { DEFAULT_ORIENTATION, DEFAULT_FONT_SIZE, DEFAULT_CAPTION_FONT } from '../captions/layout.js';
import { sanitizeOutputSuffix } from '../captions/output-path.js';
import { DEFAULT_KARAOKE_STYLE, normalizeKaraokeStyle } from '../karaoke/templates.js';
import { DEFAULT_MODEL, NO_MODEL, isSupportedModel } from '../model-catalog.js';

export const DEFAULT_EDITOR_COLUMNS = Object.freeze({
  start: true,
  end: true,
  duration: false,
  cps: false,
  cpl: false,
  gap: false
});

export const DEFAULT_SETTINGS = Object.freeze({
  mode: 'social-media',
  orientation: DEFAULT_ORIENTATION,
  fontSize: DEFAULT_FONT_SIZE,
  fontFamily: DEFAULT_CAPTION_FONT,
  language: 'en',
  model: DEFAULT_MODEL,
  whisperxPath: '',
  device: 'auto',
  deviceIndex: 0,
  computeType: 'default',
  outputBehavior: 'beside-input',
  outputSuffix: '',
  timing: { minDurationMs: 100, bridgeGapMs: 80 },
  karaoke: Object.freeze({ enabled: false, ...DEFAULT_KARAOKE_STYLE }),
  editorColumns: DEFAULT_EDITOR_COLUMNS
});

function normalizeSettings(value) {
  const settings = {
    ...DEFAULT_SETTINGS,
    ...value,
    timing: { ...DEFAULT_SETTINGS.timing, ...value.timing },
    karaoke: {
      enabled: Boolean(value?.karaoke?.enabled),
      ...normalizeKaraokeStyle(value?.karaoke)
    },
    editorColumns: {
      ...DEFAULT_EDITOR_COLUMNS,
      ...(value?.editorColumns ?? {})
    },
    fontSize: DEFAULT_FONT_SIZE,
    fontFamily: DEFAULT_CAPTION_FONT,
    language: DEFAULT_SETTINGS.language,
    whisperxPath: DEFAULT_SETTINGS.whisperxPath,
    computeType: DEFAULT_SETTINGS.computeType,
    outputBehavior: DEFAULT_SETTINGS.outputBehavior,
    outputSuffix: sanitizeOutputSuffix(value?.outputSuffix ?? '')
  };
  if (settings.model === 'large-v3') settings.model = 'large-v3-turbo';
  settings.model = isSupportedModel(settings.model) || settings.model === NO_MODEL ? settings.model : DEFAULT_SETTINGS.model;
  settings.mode = 'social-media';
  return settings;
}

async function writeJsonAtomically(path, value) {
  await mkdir(dirname(path), { recursive: true });
  const temporaryPath = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporaryPath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
    await rename(temporaryPath, path);
  } catch (error) {
    await rm(temporaryPath, { force: true }).catch(() => {});
    throw error;
  }
}

export function createSettingsStore(userDataPath) {
  const settingsPath = join(userDataPath, 'settings.json');
  return {
    async read() {
      try {
        const stored = JSON.parse(await readFile(settingsPath, 'utf8'));
        const { dynamic, standard, smartMode, ...migrated } = stored;
        if (['dynamic', 'words', 'standard'].includes(migrated.mode)) migrated.mode = 'social-media';
        return structuredClone(normalizeSettings(validateSettings(migrated)));
      } catch (error) {
        if (error.code === 'ENOENT' || error instanceof SyntaxError || error.code === 'INVALID_REQUEST') return structuredClone(DEFAULT_SETTINGS);
        throw error;
      }
    },
    async save(value) {
      const settings = normalizeSettings(validateSettings(value));
      await writeJsonAtomically(settingsPath, settings);
      return settings;
    }
  };
}

export function createKaraokeTemplateStore(userDataPath) {
  const path = join(userDataPath, 'caption-templates.json');
  let pending = Promise.resolve();

  async function read() {
    try {
      const stored = JSON.parse(await readFile(path, 'utf8'));
      return stored.map(validateKaraokeTemplate);
    } catch (error) {
      if (error.code === 'ENOENT') return [];
      throw error;
    }
  }

  return {
    read,
    async save(value) {
      const template = validateKaraokeTemplate(value);
      const save = pending.then(async () => {
        const templates = await read();
        if (templates.some(({ name }) => name.toLowerCase() === template.name.toLowerCase())) {
          throw new DesktopRequestError('DUPLICATE_TEMPLATE', 'A saved template already has this name.');
        }
        await writeJsonAtomically(path, [...templates, template]);
        return template;
      });
      pending = save.catch(() => {});
      return save;
    }
  };
}
