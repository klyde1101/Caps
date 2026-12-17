import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { exportSrt } from '../src/exporters/srt.js';
import { captionTimingError } from '../src/captions/timing.js';
import { captionFits, captionLayout, characterCount } from '../src/captions/layout.js';
import { clampWordsToRange, reconcileCueWords } from '../src/captions/word-timing.js';
import {
  assistedMoveWords,
  assistedSplitCue,
  canExtendOrShorten,
  cloneCue,
  computeCueMetrics,
  computeInsertTiming,
  deleteCues,
  emptyCueIndex,
  extendOrShortenCue,
  formatCuesAsPlainText,
  formatCuesAsSrtBlocks,
  hydrateWorkingCues,
  insertCueAfter,
  insertCueBefore,
  isContiguousSelection,
  mergeCues,
  splitCueAtOffset,
  splitTokenCount
} from '../src/captions/cue-mutations.js';
import { msToTimestamp, timestampToMs } from '../src/model.js';
import { createCaptionContextMenu } from '../src/desktop/renderer/caption-context-menu.js';
import { createEditorHistory } from '../src/desktop/renderer/editor-history.js';
import { createPlaybackFollower } from '../src/desktop/renderer/playback-follow.js';

const source = (await readFile(new URL('../src/desktop/renderer/caption-editor.js', import.meta.url), 'utf8'))
  .replace(/^import[^\n]+\n/gm, '')
  .replace(/export const /g, 'const ')
  .replace(/export function /g, 'function ');

class Element {
  constructor(tag = 'div') {
    this.tagName = tag.toUpperCase();
    this.events = {};
    this.textContent = '';
    this.value = '';
    this.dataset = {};
    this.children = [];
    this.paused = true;
    this.style = {};
    this.scrollHeight = 26;
    this.attributes = {};
    this.classes = new Set();
    this.classList = {
      toggle: (name, force) => {
        if (force === undefined) {
          if (this.classes.has(name)) this.classes.delete(name);
          else this.classes.add(name);
        } else if (force) this.classes.add(name);
        else this.classes.delete(name);
      },
      contains: (name) => this.classes.has(name),
      add: (name) => this.classes.add(name),
      remove: (name) => this.classes.delete(name)
    };
  }
  addEventListener(name, fn) { (this.events[name] ??= []).push(fn); }
  dispatch(name, event = {}) { return Promise.all((this.events[name] ?? []).map((fn) => fn(event))); }
  setAttribute(name, value) { this.attributes[name] = value; }
  removeAttribute(name) { delete this.attributes[name]; delete this[name]; }
  replaceChildren(...children) { this.children = children; }
  append(...children) { this.children.push(...children); }
  load() {}
  pause() { this.paused = true; }
  focus() {}
  select() {}
  closest() { return null; }
  get lastElementChild() { return this.children.at(-1); }
  querySelector(selector) {
    if (selector === '[data-save-label]') return this.label ??= new Element('span');
    if (selector?.startsWith('td[data-col="')) {
      const col = selector.slice(13, -2);
      return this.children.find((c) => c.dataset?.col === col) ?? null;
    }
    if (selector?.startsWith('.cue-seek[data-field="')) {
      const field = selector.slice(22, -2);
      return this.children.flatMap((c) => c.children).find((el) => el.className === 'cue-seek' && el.dataset?.field === field) ?? null;
    }
    if (selector?.startsWith('.cue-time[data-field="')) {
      const field = selector.slice(22, -2);
      return this.children.flatMap((c) => c.children).find((el) => el.className === 'cue-time' && el.dataset?.field === field) ?? null;
    }
    if (selector === 'textarea' || selector === 'textarea.caption-text') {
      return this.children.flatMap((c) => c.children).find((el) => el.tagName === 'TEXTAREA') ?? null;
    }
    if (selector === '.cue-delete') {
      return this.children.flatMap((c) => c.children).find((el) => el.className === 'ghost cue-delete') ?? null;
    }
    return null;
  }
  querySelectorAll(selector) {
    if (selector === '.cue-time') {
      return this.children.flatMap((c) => c.children).filter((el) => el.className === 'cue-time');
    }
    return [];
  }
}

async function harness() {
  const selectors = ['#caption-video', '#video-caption', '#save-captions', '#editor-status', '#reload-captions', '#media-status', '.playback-panel', '#caption-player', '#audio-placeholder'];
  const elements = new Map(selectors.map(s => [s, new Element()]));
  const timelines = new Map([
    ['first', [
      {
        index: 1,
        start: 0,
        end: 900,
        text: 'First caption',
        words: [{ text: 'First', start: 100, end: 350 }, { text: 'caption', start: 500, end: 850 }]
      },
      {
        index: 2,
        start: 1000,
        end: 1900,
        text: 'Next caption here',
        words: [{ text: 'Next', start: 1000, end: 1250 }, { text: 'caption', start: 1300, end: 1550 }, { text: 'here', start: 1600, end: 1900 }]
      }
    ]],
    ['second', [
      { index: 1, start: 0, end: 900, text: 'Different file', words: [{ text: 'Different', start: 0, end: 400 }, { text: 'file', start: 450, end: 900 }] }
    ]]
  ]);
  let refreshed = 0;
  let failSave = false;
  let saveGate;
  let saved;
  let copied = '';
  const previewRequests = [];
  const events = {};
  const docEvents = {};

  const context = vm.createContext({
    exportSrt, captionTimingError, captionFits, captionLayout, characterCount,
    clampWordsToRange, reconcileCueWords,
    assistedMoveWords, assistedSplitCue, canExtendOrShorten, cloneCue, computeCueMetrics,
    computeInsertTiming, deleteCues, emptyCueIndex, extendOrShortenCue, formatCuesAsPlainText,
    formatCuesAsSrtBlocks, hydrateWorkingCues, insertCueAfter, insertCueBefore, isContiguousSelection,
    mergeCues, splitCueAtOffset, splitTokenCount,
    msToTimestamp, timestampToMs, createCaptionContextMenu, createEditorHistory, createPlaybackFollower,
    openAssistedMoveDialog: async () => null,
    openAssistedSplitDialog: async () => null,
    openInsertSubtitleDialog: async () => null,
    Map, Set, JSON,
    getComputedStyle: () => ({ borderTopWidth: '1', borderBottomWidth: '2' }),
    setTimeout: () => 0,
    clearTimeout() {},
    reviewDecision: async () => 'cancel',
    document: {
      activeElement: null,
      body: { classList: { contains: () => false } },
      addEventListener: (name, fn) => { (docEvents[name] ??= []).push(fn); },
      querySelector: s => elements.get(s) ?? null,
      querySelectorAll: () => [],
      createElement: (tag) => new Element(tag)
    },
    window: {
      addEventListener: (name, fn) => { events[name] = fn; },
      confirm: () => false,
      caps: {
        getPreview: async (request) => {
          previewRequests.push(request);
          const cues = timelines.get(request.previewToken);
          return { cues: cues.map(({ words: _w, ...c }) => ({ ...c })), total: cues.length };
        },
        getKaraokeTimeline: async (token) => {
          const cues = timelines.get(token);
          return { cues: cues.map((c) => structuredClone(c)) };
        },
        copyText: async (text) => { copied = text; return true; },
        saveCaptions: async request => {
          await saveGate;
          if (failSave) throw new Error('Disk is read-only');
          saved = request;
          const next = request.cues.map((c, idx) => ({ ...c, index: idx + 1 }));
          timelines.set(request.previewToken, next);
          return { original: exportSrt(next) };
        }
      }
    }
  });
  vm.runInContext(source + '\nglobalThis.editor = createCaptionEditor(() => refreshed());', Object.assign(context, { refreshed: () => { refreshed++; } }));
  const result = token => ({ previewToken: token, mediaUrl: 'file:///source.mp4' });
  const row = (token, index = 0) => {
    const cue = context.editor.getDisplayCues('', token).cues[index];
    const tr = new Element('tr');
    for (const col of ['index', 'start', 'end', 'duration', 'cps', 'cpl', 'gap', 'caption']) {
      const td = new Element('td');
      td.dataset.col = col;
      tr.children.push(td);
    }
    context.editor.decorate(tr, cue, result(token));
    return {
      cue,
      tr,
      input: tr.querySelector('textarea'),
      deleteButton: tr.querySelector('.cue-delete'),
      seek: tr.querySelector('.cue-seek[data-field="start"]'),
      endSeek: tr.querySelector('.cue-seek[data-field="end"]'),
      startTime: tr.querySelector('.cue-time[data-field="start"]'),
      endTime: tr.querySelector('.cue-time[data-field="end"]')
    };
  };
  await context.editor.open(result('first'));
  return {
    editor: context.editor, elements, events, docEvents, row, result, context, timelines, previewRequests,
    get saved() { return saved; },
    get copied() { return copied; },
    get refreshed() { return refreshed; },
    set failSave(value) { failSave = value; },
    deferSave() { return new Promise(resolve => { saveGate = new Promise(release => resolve(release)); }); }
  };
}

test('editing synchronizes playback text, preserves drafts across files, seeks and saves the correct SRT', async () => {
  const h = await harness();
  const { input, seek, endSeek } = h.row('first');
  assert.equal(h.elements.get('#editor-status').dataset.state, 'saved');
  input.value = 'Corrected caption'; input.dispatch('input');
  assert.equal(h.elements.get('#editor-status').dataset.state, 'unsaved');
  assert.match(h.elements.get('#editor-status').textContent, /1 unsaved change/);
  const video = h.elements.get('#caption-video'); video.currentTime = 0.4; video.dispatch('timeupdate');
  assert.equal(h.elements.get('#video-caption').textContent, 'Corrected caption');
  assert.equal(h.elements.get('#save-captions').disabled, false);
  await h.editor.open(h.result('second'));
  assert.equal(h.row('second').input.value, 'Different file');
  await h.editor.open(h.result('first'));
  assert.equal(h.row('first').input.value, 'Corrected caption');
  seek.dispatch('click', { stopPropagation() {} }); assert.equal(video.currentTime, 0);
  endSeek.dispatch('click', { stopPropagation() {} }); assert.equal(video.currentTime, 0.9);
  await h.elements.get('#save-captions').dispatch('click');
  assert.equal(h.saved.previewToken, 'first');
  assert.equal(h.saved.cues[0].text, 'Corrected caption');
  // Unchanged word timing preserved on typo fix!
  assert.deepEqual(JSON.parse(JSON.stringify(h.saved.cues[0].words[0])), { text: 'Corrected', start: 100, end: 350 });
  assert.equal(h.elements.get('#save-captions').disabled, true);
  assert.equal(h.elements.get('#editor-status').textContent, 'Saved');
  assert.equal(h.refreshed, 1);
  assert.equal(await h.editor.reset(), true);
});

test('failed saves preserve corrections and unsaved work prevents closing or resetting', async () => {
  const h = await harness();
  const { input } = h.row('first'); input.value = 'Unsaved'; input.dispatch('input');
  h.failSave = true;
  await h.elements.get('#save-captions').dispatch('click');
  assert.match(h.elements.get('#editor-status').textContent, /Disk is read-only/);
  assert.equal(h.elements.get('#editor-status').dataset.state, 'error');
  assert.equal(h.elements.get('#save-captions').querySelector('[data-save-label]').textContent, 'Retry save');
  assert.equal(h.row('first').input.value, 'Unsaved');
  assert.equal(await h.editor.reset(), false);
  let prevented = false;
  h.events.beforeunload({ preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
});

test('karaoke cues preserve live aligned word timings across file switches', async () => {
  const h = await harness();
  const { input } = h.row('first');
  input.value = 'Edited caption';
  input.dispatch('input');
  await h.editor.open(h.result('second'));

  const [cue] = h.editor.getWorkingCues([], 'first');
  assert.equal(cue.text, 'Edited caption');
  assert.equal(cue.words[0].text, 'Edited');
  assert.equal(cue.words[0].start, 100);
  assert.equal(h.editor.getWorkingCues()[0].text, 'Different file');
});

test('timing drafts survive switching files, update playback, and save with text edits', async () => {
  const h = await harness();
  const { input, startTime, endTime, endSeek } = h.row('first');
  const video = h.elements.get('#caption-video');
  input.value = 'Retimed caption'; input.dispatch('input');
  startTime.value = '00:00:00.250'; startTime.dispatch('input');
  endTime.value = '00:00:01.001'; endTime.dispatch('input');
  assert.match(h.elements.get('#editor-status').textContent, /overlaps/);
  await h.elements.get('#save-captions').dispatch('click');
  assert.equal(h.saved, undefined);
  endTime.value = '00:00:00.500'; endTime.dispatch('input');
  endSeek.dispatch('click', { stopPropagation() {} }); assert.equal(video.currentTime, .5);
  assert.equal(h.elements.get('#video-caption').textContent, '');
  video.currentTime = .3; video.dispatch('timeupdate');
  assert.equal(h.elements.get('#video-caption').textContent, 'Retimed caption');
  await h.editor.open(h.result('second'));
  await h.editor.open(h.result('first'));
  assert.equal(h.row('first').startTime.value, '00:00:00.250');
  await h.elements.get('#save-captions').dispatch('click');
  assert.equal(h.saved.cues[0].start, 250);
  assert.equal(h.saved.cues[0].end, 500);
  assert.equal(h.saved.cues[0].text, 'Retimed caption');
  assert.equal(h.elements.get('#save-captions').disabled, true);
});

test('immediate delete re-indexes, blocks deleting last cue, and restores cleanly via Undo/Redo', async () => {
  const h = await harness();
  const first = h.row('first', 0);
  first.deleteButton.dispatch('click', { stopPropagation() {} });
  assert.equal(h.editor.getDisplayCues('', 'first').total, 1);
  assert.equal(h.editor.getDisplayCues('', 'first').cues[0].index, 1);
  assert.equal(h.editor.getDisplayCues('', 'first').cues[0].text, 'Next caption here');

  // Deleting the last remaining cue is blocked.
  const only = h.row('first', 0);
  only.deleteButton.dispatch('click', { stopPropagation() {} });
  assert.equal(h.editor.getDisplayCues('', 'first').total, 1);
  assert.match(h.elements.get('#editor-status').textContent, /At least one caption must remain/);

  // Undo restores the deleted caption cleanly.
  assert.equal(h.editor.undo(), true);
  assert.equal(h.editor.getDisplayCues('', 'first').total, 2);
  assert.equal(h.editor.getDisplayCues('', 'first').cues[0].text, 'First caption');

  // Redo deletes it again and saves cleanly.
  assert.equal(h.editor.redo(), true);
  assert.equal(h.editor.getDisplayCues('', 'first').total, 1);
  await h.elements.get('#save-captions').dispatch('click');
  assert.equal(h.saved.cues.length, 1);
  assert.equal(h.saved.cues[0].text, 'Next caption here');
});

test('Subtitle Edit actions (Insert, Split, Merge, Extend, Shuttle, Copy) maintain word timings and disabled states', async () => {
  const h = await harness();
  const firstId = h.editor.getDisplayCues('', 'first').cues[0].id;
  h.editor.selectCue(firstId);

  // Line 1 boundary states.
  let state = h.editor.getMenuState();
  assert.equal(state.canMergeBefore, false);
  assert.equal(state.canMergeAfter, true);
  assert.equal(state.canExtendBefore, false);
  assert.equal(state.canExtendAfter, true);

  // Extend to line after preserves spoken word timings without stretching.
  await h.editor.runAction('extend-after');
  let working = h.editor.getWorkingCues([], 'first');
  assert.equal(working[0].end, 1000);
  assert.deepEqual(JSON.parse(JSON.stringify(working[0].words)), [{ text: 'First', start: 100, end: 350 }, { text: 'caption', start: 500, end: 850 }]);

  // Insert after creates empty cue -> blocks save until typed -> typing synthesizes proportional words.
  await h.editor.runAction('insert-after');
  assert.equal(h.editor.getDisplayCues('', 'first').total, 3);
  assert.equal(h.elements.get('#save-captions').disabled, true);
  assert.match(h.elements.get('#editor-status').textContent, /cannot be empty/i);
  const insertedRow = h.row('first', 1);
  insertedRow.input.value = 'Brand new';
  insertedRow.input.dispatch('input');
  assert.equal(h.elements.get('#save-captions').disabled, false);
  working = h.editor.getWorkingCues([], 'first');
  assert.equal(working[1].words.length, 2);
  assert.equal(working[1].words[0].text, 'Brand');
  assert.equal(working[1].words[1].text, 'new');

  // Copy SRT vs Copy text.
  await h.editor.runAction('copy-srt');
  assert.match(h.copied, /^2\n00:00:00,500 --> 00:00:01,000\nBrand new$/);
  await h.editor.runAction('copy-text');
  assert.equal(h.copied, 'Brand new');

  // Merge with line after preserves all word timings.
  await h.editor.runAction('merge-after');
  assert.equal(h.editor.getDisplayCues('', 'first').total, 2);
  working = h.editor.getWorkingCues([], 'first');
  assert.equal(working[1].text, 'Brand new Next caption here');
  assert.equal(working[1].words.length, 5);
  assert.deepEqual(JSON.parse(JSON.stringify(working[1].words[2])), { text: 'Next', start: 1000, end: 1250 });

  // Undo restores pre-merge state atomically.
  assert.equal(h.editor.undo(), true);
  assert.equal(h.editor.getDisplayCues('', 'first').total, 3);
});
