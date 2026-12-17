import { lockedCaptionSave } from './locked-caption-save.js';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { readFile, writeFile, rename, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { deserialize, serialize } from 'node:v8';
import { exportSrt } from '../exporters/srt.js';
import { captionTimingError } from '../captions/timing.js';
import { ensureCueWords, reconcileCueWords } from '../captions/word-timing.js';
import { karaokeOutputPath } from '../captions/output-path.js';
import { DEFAULT_ORIENTATION } from '../captions/layout.js';
import { parseSrt } from '../parsers/whisperx-srt.js';
import { DesktopRequestError } from './ipc-contract.js';

const MAX_ENTRIES = 100;
const DEFAULT_MAX_MEMORY_BYTES = 64 * 1024 * 1024;
const MAX_TIMESTAMP_MS = 100 * 60 * 60 * 1000 - 1;

function buildWordCues(cues) {
  return cues.map((cue, index) => ({
    index: index + 1,
    start: cue.start,
    end: cue.end,
    text: cue.text,
    words: ensureCueWords(cue)
  }));
}

function estimateTimelineBytes(cues) {
  let bytes = 0;
  for (const cue of cues) {
    bytes += 128 + (cue.text?.length ?? 0) * 2;
    if (Array.isArray(cue.words)) {
      for (const word of cue.words) {
        bytes += 96 + (word.text?.length ?? 0) * 2;
      }
    }
  }
  return bytes;
}

function updateWordCues(wordCues, cues, remaining, changes, deletedIndices) {
  if (wordCues.length !== cues.length) return buildWordCues(remaining);
  const updated = wordCues.slice();
  for (const { index, deleted } of changes) {
    if (deleted) continue;
    const previous = wordCues[index - 1];
    const { text, start, end } = cues[index - 1];
    updated[index - 1] = { index, text, start, end, words: reconcileCueWords(previous, text, start, end) };
  }
  if (!deletedIndices.size) return updated;
  return updated.filter((_, index) => !deletedIndices.has(index))
    .map((cue, index) => ({ ...cue, index: index + 1 }));
}

async function readSnapshot(path) {
  return deserialize(await readFile(path));
}

function removeSnapshot(path) {
  if (path) void rm(path, { force: true }).catch(() => {});
}

function captionSignature(cues) {
  const hash = createHash('sha256');
  for (const { start, end, text } of cues) hash.update(JSON.stringify([start, end, text]));
  return hash.digest('hex');
}

export function createPreviewStore(dependencies = {}) {
  const loadFile = dependencies.readFile ?? readFile;
  const maxMemoryBytes = dependencies.maxMemoryBytes ?? DEFAULT_MAX_MEMORY_BYTES;
  const entries = new Map();
  const inputs = new Map();
  const timelines = new Map();
  let totalTimelineBytes = 0;
  let pageCache;
  let saving;
  let closing;
  let snapshotDirectory;

  function nextSnapshotPath() {
    snapshotDirectory ??= mkdtempSync(join(tmpdir(), 'caps-karaoke-timelines-'));
    return join(snapshotDirectory, `${randomUUID()}.bin`);
  }

  function setCachedCues(entry, cues, bytes = 0) {
    totalTimelineBytes += bytes - entry.bytes;
    entry.cues = cues;
    entry.bytes = bytes;
  }

  function observeSrt(entry, cues) {
    const signature = captionSignature(cues);
    if (entry.srtSignature === signature) return;
    if (entry.srtSignature !== undefined) {
      setCachedCues(entry, null);
      removeSnapshot(entry.snapshotPath);
      entry.snapshotPath = undefined;
      entry.hasAlignment = false;
    }
    entry.srtSignature = signature;
    entry.srtRevision++;
    if (pageCache?.entry === entry) pageCache = undefined;
  }

  async function readPage(entry, offset, reload) {
    if (!reload && offset > 0 && pageCache?.entry === entry) return pageCache;
    for (;;) {
      const revision = entry.srtRevision;
      // Check the file at page zero while keeping later pages on the same parsed copy.
      const details = await stat(entry.outputPath).catch(() => null);
      const stamp = details && `${details.dev}:${details.ino}:${details.size}:${details.mtimeMs}:${details.ctimeMs}`;
      if (entry.srtRevision !== revision) continue;
      if (!reload && stamp && pageCache?.entry === entry && pageCache.stamp === stamp) return pageCache;

      const content = await loadFile(entry.outputPath, 'utf8');
      if (entry.srtRevision !== revision) continue;
      const cues = parseSrt(content);
      observeSrt(entry, cues);
      pageCache = { entry, stamp, cues };
      return pageCache;
    }
  }

  function evictTimelines(keepToken, incomingBytes) {
    if (totalTimelineBytes + incomingBytes <= maxMemoryBytes) return;
    for (const [token, entry] of timelines) {
      if (totalTimelineBytes + incomingBytes <= maxMemoryBytes) break;
      if (token === keepToken || entry.cues === null) continue;
      if (entry.hasAlignment && !entry.snapshotPath) {
        // Register is synchronous. Write the snapshot before releasing the only copy.
        const path = nextSnapshotPath();
        try {
          writeFileSync(path, serialize(entry.cues), { flag: 'wx' });
        } catch (error) {
          removeSnapshot(path);
          throw error;
        }
        entry.snapshotPath = path;
      }
      setCachedCues(entry, null);
    }
  }

  function touchTimeline(token, entry) {
    timelines.delete(token);
    timelines.set(token, entry);
  }

  function formatTimeline(entry) {
    return {
      cues: structuredClone(entry.cues),
      orientation: entry.orientation,
      inputPath: entry.inputPath,
      outputPath: entry.outputPath,
      mediaKind: entry.mediaKind,
      suggestedKaraokePath: karaokeOutputPath(entry.inputPath || entry.outputPath, entry.orientation)
    };
  }

  async function reloadTimeline(previewToken, entry) {
    while (entry.cues === null) {
      const snapshot = entry.snapshotPath;
      const revision = entry.srtRevision;
      let wordCues, srtCues;
      try {
        if (snapshot) wordCues = await readSnapshot(snapshot);
        else srtCues = parseSrt(await loadFile(entry.outputPath, 'utf8'));
      } catch (error) {
        if (entry.snapshotPath !== snapshot || entry.srtRevision !== revision) continue;
        throw error;
      }
      if (entry.snapshotPath !== snapshot || entry.srtRevision !== revision) continue;
      if (entry.cues !== null) return entry.cues;
      if (srtCues) {
        observeSrt(entry, srtCues);
        wordCues = buildWordCues(srtCues);
      }
      if (!closing && timelines.get(previewToken) === entry) {
        const bytes = estimateTimelineBytes(wordCues);
        evictTimelines(previewToken, bytes);
        setCachedCues(entry, wordCues, bytes);
        touchTimeline(previewToken, entry);
      }
      return wordCues;
    }
    return entry.cues;
  }

  function checkOpen() {
    if (closing) throw new DesktopRequestError('INVALID_REQUEST', 'The caption preview store is shutting down.');
  }

  return {
    close() {
      if (!closing) {
        const reads = [...timelines.values()].filter(entry => entry.snapshotPath).map(entry => entry.loading);
        closing = Promise.allSettled([saving, ...reads]).then(() => {
          if (snapshotDirectory) return rm(snapshotDirectory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
        });
      }
      return closing;
    },
    register(result, inputPath) {
      checkOpen();
      const { cues, ...summary } = result;
      const previewToken = randomUUID();
      const orientation = result.layout?.orientation ?? DEFAULT_ORIENTATION;
      const extension = inputPath ? extname(inputPath).toLowerCase() : '.srt';
      const mediaKind = extension === '.srt' ? 'subtitle' : ['.mp3', '.wav', '.m4a', '.aac', '.flac', '.ogg'].includes(extension) ? 'audio' : 'video';
      const wordCues = Array.isArray(cues) ? buildWordCues(cues) : null;
      const bytes = wordCues ? estimateTimelineBytes(wordCues) : 0;
      evictTimelines(previewToken, bytes);
      entries.set(previewToken, result.outputPath);
      inputs.set(previewToken, inputPath);
      totalTimelineBytes += bytes;
      timelines.set(previewToken, {
        cues: wordCues,
        bytes,
        srtSignature: Array.isArray(cues) ? captionSignature(cues) : undefined,
        srtRevision: 0,
        hasAlignment: Array.isArray(cues) && cues.some(cue => Array.isArray(cue.words) && cue.words.length > 0),
        orientation,
        inputPath,
        outputPath: result.outputPath,
        mediaKind
      });
      while (entries.size > MAX_ENTRIES) {
        const oldest = entries.keys().next().value;
        entries.delete(oldest);
        inputs.delete(oldest);
        const removed = timelines.get(oldest);
        if (removed) {
          setCachedCues(removed, null);
          timelines.delete(oldest);
          removeSnapshot(removed.snapshotPath);
        }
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
      checkOpen();
      if (typeof previewToken !== 'string' || !timelines.has(previewToken)) {
        throw new DesktopRequestError('INVALID_REQUEST', 'Unknown karaoke preview.');
      }
      const entry = timelines.get(previewToken);
      touchTimeline(previewToken, entry);
      if (entry.cues !== null) return formatTimeline(entry);
      entry.loading ??= reloadTimeline(previewToken, entry).finally(() => { entry.loading = undefined; });
      return entry.loading.then(cues => formatTimeline({ ...entry, cues }));
    },

    async save({ previewToken, changes, cues: nextCues, original } = {}) {
      checkOpen();
      if (saving) throw new DesktopRequestError('SAVE_BUSY', 'A caption save is already in progress.');
      const hasFullCues = Array.isArray(nextCues);
      const hasChanges = Array.isArray(changes);
      if (!entries.has(previewToken) || typeof original !== 'string'
        || (!hasFullCues && !hasChanges)
        || (hasFullCues && (nextCues.length < 1 || nextCues.length > 100000))
        || (!hasFullCues && (changes.length < 1 || changes.length > 100000))) {
        throw new DesktopRequestError('INVALID_REQUEST', 'Invalid caption corrections.');
      }
      let finishSaving;
      saving = new Promise(resolve => { finishSaving = resolve; });
      const outputPath = entries.get(previewToken);
      let nextSnapshot;
      try {
        const current = await loadFile(outputPath, 'utf8');
        const cues = parseSrt(current);
        const timeline = timelines.get(previewToken);
        if (timeline) observeSrt(timeline, cues);
        if (exportSrt(cues) !== original) throw new DesktopRequestError('OUTPUT_CONFLICT', 'This SRT changed outside CAPS. Reopen the preview before saving corrections.');

        let remaining;
        let updated;
        let savedCount;

        if (hasFullCues) {
          remaining = [];
          const normalizedWordCues = [];
          for (let idx = 0; idx < nextCues.length; idx += 1) {
            const item = nextCues[idx];
            if (!item || typeof item !== 'object' || Array.isArray(item)) {
              throw new DesktopRequestError('INVALID_REQUEST', 'Invalid caption corrections.');
            }
            if (typeof item.text !== 'string' || !item.text.trim() || item.text.length > 10000
              || /[\u0000-\u0008\u000b-\u001f<>]/u.test(item.text)
              || /\n\s*\n/u.test(item.text.replace(/\r\n?/g, '\n')) || item.text.includes('-->')) {
              throw new DesktopRequestError('INVALID_REQUEST', 'Captions must contain plain text without empty lines, tags, or timestamp arrows.');
            }
            for (const field of ['start', 'end']) {
              if (!Number.isInteger(item[field]) || item[field] < 0 || item[field] > MAX_TIMESTAMP_MS) {
                throw new DesktopRequestError('INVALID_REQUEST', `Caption ${idx + 1} has an invalid ${field} time.`);
              }
            }
            let validatedWords;
            if (item.words !== undefined) {
              if (!Array.isArray(item.words) || item.words.length > 500) {
                throw new DesktopRequestError('INVALID_REQUEST', 'Invalid word timing in caption.');
              }
              validatedWords = item.words.map((word) => {
                if (!word || typeof word !== 'object' || Array.isArray(word)
                  || typeof word.text !== 'string' || !word.text.trim() || word.text.length > 500
                  || !Number.isFinite(word.start) || !Number.isFinite(word.end)
                  || word.start < 0 || word.end < word.start) {
                  throw new DesktopRequestError('INVALID_REQUEST', 'Invalid word timing in caption.');
                }
                const wStart = Math.round(word.start);
                return {
                  text: word.text.trim(),
                  start: wStart,
                  end: Math.max(wStart + 1, Math.round(word.end))
                };
              });
            }
            const cleanText = item.text.trim().replace(/\r\n?/g, '\n');
            const cueRecord = { index: idx + 1, start: item.start, end: item.end, text: cleanText };
            remaining.push(cueRecord);
            normalizedWordCues.push({
              ...cueRecord,
              words: validatedWords?.length ? validatedWords : ensureCueWords(cueRecord)
            });
          }
          const error = captionTimingError(remaining);
          if (error) throw new DesktopRequestError('INVALID_REQUEST', error);
          updated = normalizedWordCues;
          savedCount = remaining.length;
        } else {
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
          remaining = deletedIndices.size ? cues.filter((_, index) => !deletedIndices.has(index)) : cues;
          if (!remaining.length) {
            throw new DesktopRequestError('INVALID_REQUEST', 'At least one caption must remain in the file.');
          }
          if (timingChanged || deletedIndices.size) {
            const error = captionTimingError(remaining);
            if (error) throw new DesktopRequestError('INVALID_REQUEST', error);
          }
          const snapshot = timeline?.snapshotPath;
          const wordCues = timeline?.cues ?? (snapshot ? await readSnapshot(snapshot) : null);
          updated = wordCues ? updateWordCues(wordCues, cues, remaining, changes, deletedIndices) : null;
          savedCount = changes.length;
        }

        const content = exportSrt(remaining);
        const bytes = updated ? estimateTimelineBytes(updated) : 0;
        const shouldPersistAlignment = Boolean(updated && (timeline?.hasAlignment || (hasFullCues && nextCues.some((cue) => Array.isArray(cue.words) && cue.words.length > 0))));
        if (shouldPersistAlignment) {
          // Stage the updated alignment before committing the SRT. A failed save keeps the previous snapshot.
          nextSnapshot = nextSnapshotPath();
          await writeFile(nextSnapshot, serialize(updated), { flag: 'wx' });
        }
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
        pageCache = undefined;
        if (timeline && timelines.get(previewToken) === timeline) {
          timeline.srtSignature = captionSignature(remaining);
          timeline.srtRevision++;
          if (nextSnapshot) {
            removeSnapshot(timeline.snapshotPath);
            timeline.snapshotPath = nextSnapshot;
            timeline.hasAlignment = true;
            nextSnapshot = undefined;
          }
          if (timeline.cues !== null || hasFullCues) {
            const otherBytes = totalTimelineBytes - timeline.bytes;
            if (updated && (otherBytes === 0 || otherBytes + bytes <= maxMemoryBytes)) {
              setCachedCues(timeline, updated, bytes);
              touchTimeline(previewToken, timeline);
            } else {
              setCachedCues(timeline, null);
            }
          }
        }
        return { saved: savedCount, original: content };
      } finally {
        removeSnapshot(nextSnapshot);
        saving = undefined;
        finishSaving();
      }
    },

    async page({ previewToken, query = '', offset = 0, limit = 200, reload = false } = {}) {
      const entry = timelines.get(previewToken);
      if (!entry) throw new DesktopRequestError('INVALID_REQUEST', 'Unknown caption preview.');
      if (typeof query !== 'string' || query.length > 200) throw new DesktopRequestError('INVALID_REQUEST', 'Preview search is invalid.');
      if (!Number.isInteger(offset) || offset < 0) throw new DesktopRequestError('INVALID_REQUEST', 'Preview offset is invalid.');
      if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw new DesktopRequestError('INVALID_REQUEST', 'Preview limit is invalid.');
      if (typeof reload !== 'boolean') throw new DesktopRequestError('INVALID_REQUEST', 'Preview reload is invalid.');

      const cache = await readPage(entry, offset, reload);
      const { cues } = cache;
      const normalized = query.trim().toLowerCase();
      if (!normalized) {
        const end = Math.min(cues.length, offset + limit);
        const page = [];
        for (let index = offset; index < end; index += 1) {
          page.push({ ...cues[index], index: index + 1 });
        }
        return { cues: page, offset, limit, matches: cues.length, total: cues.length };
      }
      if (cache.query !== normalized) {
        cache.query = normalized;
        cache.indices = [];
        for (let index = 0; index < cues.length; index += 1) {
          if (cues[index].text.toLowerCase().includes(normalized)) cache.indices.push(index);
        }
      }
      const indices = cache.indices;
      const end = Math.min(indices.length, offset + limit);
      const page = [];
      for (let i = offset; i < end; i += 1) {
        const cueIndex = indices[i];
        page.push({ ...cues[cueIndex], index: cueIndex + 1 });
      }
      return { cues: page, offset, limit, matches: indices.length, total: cues.length };
    }
  };
}
