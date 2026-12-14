import { lockedCaptionSave } from './locked-caption-save.js';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile, rename, rm } from 'node:fs/promises';
import { extname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { exportSrt } from '../exporters/srt.js';
import { captionTimingError } from '../captions/timing.js';
import { ensureCueWords, reconcileCueWords } from '../captions/word-timing.js';
import { karaokeOutputPath } from '../captions/output-path.js';
import { DEFAULT_ORIENTATION } from '../captions/layout.js';
import { parseSrt } from '../parsers/whisperx-srt.js';
import { DesktopRequestError } from './ipc-contract.js';

const MAX_ENTRIES = 100;
const MAX_TIMESTAMP_MS = 100 * 60 * 60 * 1000 - 1;

export function createPreviewStore(dependencies = {}) {
  const loadFile = dependencies.readFile ?? readFile;
  const entries = new Map();
  const inputs = new Map();
  const timelines = new Map();
  let cachedToken;
  let cachedCues;
  let saving = false;

  return {
    register(result, inputPath) {
      const { cues, ...summary } = result;
      const previewToken = randomUUID();
      entries.set(previewToken, result.outputPath);
      inputs.set(previewToken, inputPath);
      const orientation = result.layout?.orientation ?? DEFAULT_ORIENTATION;
      const extension = inputPath ? extname(inputPath).toLowerCase() : '.srt';
      const mediaKind = extension === '.srt' ? 'subtitle' : ['.mp3', '.wav', '.m4a', '.aac', '.flac', '.ogg'].includes(extension) ? 'audio' : 'video';
      const wordCues = Array.isArray(cues)
        ? cues.map((cue, index) => ({
          index: index + 1,
          start: cue.start,
          end: cue.end,
          text: cue.text,
          words: ensureCueWords(cue)
        }))
        : [];
      timelines.set(previewToken, {
        cues: wordCues,
        orientation,
        inputPath,
        outputPath: result.outputPath,
        mediaKind
      });
      while (entries.size > MAX_ENTRIES) {
        const oldest = entries.keys().next().value;
        entries.delete(oldest);
        inputs.delete(oldest);
        timelines.delete(oldest);
      }
      return {
        ...summary,
        previewToken,
        mediaKind,
        mediaUrl: inputPath && extension !== '.srt' ? pathToFileURL(inputPath).href : null
      };
    },
    input(previewToken) {
      if (!inputs.has(previewToken)) throw new DesktopRequestError('INVALID_REQUEST', 'Unknown media preview.');
      return inputs.get(previewToken);
    },
    karaokeTimeline(previewToken) {
      if (typeof previewToken !== 'string' || !timelines.has(previewToken)) {
        throw new DesktopRequestError('INVALID_REQUEST', 'Unknown karaoke preview.');
      }
      const entry = timelines.get(previewToken);
      return {
        cues: structuredClone(entry.cues),
        orientation: entry.orientation,
        inputPath: entry.inputPath,
        outputPath: entry.outputPath,
        mediaKind: entry.mediaKind,
        suggestedKaraokePath: karaokeOutputPath(entry.inputPath || entry.outputPath, entry.orientation)
      };
    },

    async save({ previewToken, changes, original } = {}) {
      if (saving) throw new DesktopRequestError('SAVE_BUSY', 'A caption save is already in progress.');
      if (!entries.has(previewToken) || !Array.isArray(changes) || changes.length < 1 || changes.length > 100000 || typeof original !== 'string') {
        throw new DesktopRequestError('INVALID_REQUEST', 'Invalid caption corrections.');
      }
      saving = true;
      const outputPath = entries.get(previewToken);
      try {
        const current = await loadFile(outputPath, 'utf8');
        const cues = parseSrt(current);
        if (exportSrt(cues) !== original) throw new DesktopRequestError('OUTPUT_CONFLICT', 'This SRT changed outside CAPS. Reopen the preview before saving corrections.');
        const seen = new Set();
        const deletedIndices = new Set();
        let timingChanged = false;
        for (const change of changes) {
          if (!change || !Number.isInteger(change.index) || change.index < 1 || change.index > cues.length || seen.has(change.index)
            || (change.deleted !== undefined && change.deleted !== true)
            || (!change.deleted && change.text === undefined && change.start === undefined && change.end === undefined)) {
            throw new DesktopRequestError('INVALID_REQUEST', 'Invalid caption corrections.');
          }
          seen.add(change.index);
          if (change.deleted) {
            deletedIndices.add(change.index - 1);
            continue;
          }
          const cue = cues[change.index - 1];
          if (change.text !== undefined) {
            if (typeof change.text !== 'string' || !change.text.trim() || change.text.length > 10000 || /[\u0000-\u0008\u000b-\u001f<>]/u.test(change.text)
              || /\n\s*\n/u.test(change.text.replace(/\r\n?/g, '\n')) || change.text.includes('-->')) {
              throw new DesktopRequestError('INVALID_REQUEST', 'Captions must contain plain text without empty lines, tags, or timestamp arrows.');
            }
            cue.text = change.text.trim().replace(/\r\n?/g, '\n');
          }
          for (const field of ['start', 'end']) {
            if (change[field] === undefined) continue;
            if (!Number.isInteger(change[field]) || change[field] < 0 || change[field] > MAX_TIMESTAMP_MS) {
              throw new DesktopRequestError('INVALID_REQUEST', `Caption ${change.index} has an invalid ${field} time.`);
            }
            timingChanged ||= cue[field] !== change[field];
            cue[field] = change[field];
          }
        }
        const remaining = deletedIndices.size ? cues.filter((_, index) => !deletedIndices.has(index)) : cues;
        if (!remaining.length) {
          throw new DesktopRequestError('INVALID_REQUEST', 'At least one caption must remain in the file.');
        }
        if (timingChanged || deletedIndices.size) {
          const error = captionTimingError(remaining);
          if (error) throw new DesktopRequestError('INVALID_REQUEST', error);
        }
        const content = exportSrt(remaining);
        if (await loadFile(outputPath, 'utf8') !== current) {
          throw new DesktopRequestError('OUTPUT_CONFLICT', 'This SRT changed during saving. Your corrections have been retained.');
        }
        if (process.platform === 'win32') {
          await (dependencies.lockedSave ?? lockedCaptionSave)(outputPath, current, content);
        } else {
          const temporary = `${outputPath}.${randomUUID()}.tmp`;
          try {
            await writeFile(temporary, content, { encoding: 'utf8', flag: 'wx' });
            await rename(temporary, outputPath);
          } finally {
            await rm(temporary, { force: true });
          }
        }
        cachedToken = undefined;
        const timeline = timelines.get(previewToken);
        if (timeline && timeline.cues.length === cues.length) {
          for (const change of changes) {
            if (change.deleted) continue;
            const idx = change.index - 1;
            const prev = timeline.cues[idx];
            const updated = cues[idx];
            if (prev && updated) {
              timeline.cues[idx] = {
                ...prev,
                text: updated.text,
                start: updated.start,
                end: updated.end,
                words: reconcileCueWords(prev, updated.text, updated.start, updated.end)
              };
            }
          }
          if (deletedIndices.size) {
            timeline.cues = timeline.cues
              .filter((_, index) => !deletedIndices.has(index))
              .map((cue, index) => ({ ...cue, index: index + 1 }));
          }
        }
        return { saved: changes.length, original: content };
      } finally {
        saving = false;
      }
    },

    async page({ previewToken, query = '', offset = 0, limit = 200 } = {}) {
      if (typeof previewToken !== 'string' || !entries.has(previewToken)) throw new DesktopRequestError('INVALID_REQUEST', 'Unknown caption preview.');
      if (typeof query !== 'string' || query.length > 200) throw new DesktopRequestError('INVALID_REQUEST', 'Preview search is invalid.');
      if (!Number.isInteger(offset) || offset < 0) throw new DesktopRequestError('INVALID_REQUEST', 'Preview offset is invalid.');
      if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw new DesktopRequestError('INVALID_REQUEST', 'Preview limit is invalid.');

      if (cachedToken !== previewToken || offset === 0) {
        cachedCues = parseSrt(await loadFile(entries.get(previewToken), 'utf8'));
        cachedToken = previewToken;
      }
      const normalized = query.trim().toLowerCase();
      const page = [];
      let matches = 0;
      for (let index = 0; index < cachedCues.length; index += 1) {
        const cue = cachedCues[index];
        if (normalized && !cue.text.toLowerCase().includes(normalized)) continue;
        if (matches >= offset && page.length < limit) page.push({ ...cue, index: index + 1 });
        matches += 1;
      }
      return { cues: page, offset, limit, matches, total: cachedCues.length };
    }
  };
}
