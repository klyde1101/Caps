import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { exportSrt } from '../src/exporters/srt.js';
import { captionTimingError } from '../src/captions/timing.js';
import { reconcileCueWords } from '../src/captions/word-timing.js';
import { msToTimestamp, timestampToMs } from '../src/model.js';
import { createPlaybackFollower } from '../src/desktop/renderer/playback-follow.js';

const source = (await readFile(new URL('../src/desktop/renderer/caption-editor.js', import.meta.url), 'utf8'))
  .replace(/^import[^\n]+\n/gm, '').replace('export function', 'function');

class Element {
  constructor() { this.events = {}; this.textContent = ''; this.value = ''; this.dataset = {}; this.children = []; this.paused = true; this.style = {}; this.scrollHeight = 26;
    this.classList = { toggle() {} }; }
  addEventListener(name, fn) { this.events[name] = fn; }
  setAttribute() {}
  removeAttribute(name) { delete this[name]; }
  replaceChildren(...children) { this.children = children; }
  load() {}
  pause() { this.paused = true; }
  get lastElementChild() { return this.children.at(-1); }
  querySelector() { return this.label ??= new Element(); }
}

async function harness() {
  const selectors = ['#caption-video', '#video-caption', '#save-captions', '#editor-status', '#reload-captions', '#media-status', '.playback-panel', '#caption-player', '#audio-placeholder'];
  const elements = new Map(selectors.map(s => [s, new Element()]));
  const timelines = new Map([
    ['first', [{ index: 1, start: 0, end: 900, text: 'First caption' }, { index: 2, start: 1000, end: 1900, text: 'Next caption' }]],
    ['second', [{ index: 1, start: 0, end: 900, text: 'Different file' }]]
  ]);
  let refreshed = 0;
  let failSave = false;
  let saveGate;
  let saved;
  const previewRequests = [];
  const events = {};
  const context = vm.createContext({ exportSrt, captionTimingError, reconcileCueWords, msToTimestamp, timestampToMs, createPlaybackFollower, Map, Set, getComputedStyle: () => ({ borderTopWidth: '1', borderBottomWidth: '2' }), setTimeout: () => 0, clearTimeout() {}, reviewDecision: async () => 'cancel',
    document: { addEventListener() {}, querySelector: s => elements.get(s), querySelectorAll: () => [], createElement: () => new Element() },
    window: { addEventListener: (name, fn) => { events[name] = fn; }, confirm: () => false,
      caps: { getPreview: async (request) => {
          previewRequests.push(request);
          const cues = timelines.get(request.previewToken);
          return { cues: cues.map(c => ({ ...c })), total: cues.length };
        },
        saveCaptions: async request => {
          await saveGate;
          if (failSave) throw new Error('Disk is read-only');
          saved = request;
          const cues = timelines.get(request.previewToken);
          const deleted = new Set();
          for (const { index, deleted: isDeleted, ...fields } of request.changes) {
            if (isDeleted) deleted.add(index - 1);
            else Object.assign(cues[index - 1], fields);
          }
          if (deleted.size) {
            timelines.set(request.previewToken, cues.filter((_, idx) => !deleted.has(idx)).map((cue, idx) => ({ ...cue, index: idx + 1 })));
          }
          return { original: exportSrt(timelines.get(request.previewToken)) };
        } } }
  });
  vm.runInContext(source + '\nglobalThis.editor = createCaptionEditor(() => refreshed());', Object.assign(context, { refreshed: () => { refreshed++; } }));
  const result = token => ({ previewToken: token, mediaUrl: 'file:///source.mp4' });
  const row = (token, index = 0) => {
    const cue = timelines.get(token)[index];
    const tr = new Element(); tr.children = Array.from({ length: 4 }, () => new Element());
    tr.children[1].textContent = '00:00:00,000';
    context.editor.decorate(tr, cue, result(token));
    return { input: tr.lastElementChild.children[0], deleteButton: tr.lastElementChild.children[1], seek: tr.children[1].children[0], endSeek: tr.children[2].children[0],
      startTime: tr.children[1].children[1], endTime: tr.children[2].children[1] };
  };
  await context.editor.open(result('first'));
  return { editor: context.editor, elements, events, row, result, context, timelines, previewRequests,
    get saved() { return saved; }, get refreshed() { return refreshed; }, set failSave(value) { failSave = value; },
    deferSave() { return new Promise(resolve => { saveGate = new Promise(release => resolve(release)); }); } };
}

test('editing synchronizes playback text, preserves drafts across files, seeks and saves the correct SRT', async () => {
  const h = await harness();
  const { input, seek, endSeek } = h.row('first');
  assert.equal(h.elements.get('#editor-status').dataset.state, 'saved');
  input.value = 'Corrected caption'; input.events.input();
  assert.equal(h.elements.get('#editor-status').dataset.state, 'unsaved');
  assert.match(h.elements.get('#editor-status').textContent, /1 unsaved change/);
  const video = h.elements.get('#caption-video'); video.currentTime = 0.4; video.events.timeupdate();
  assert.equal(h.elements.get('#video-caption').textContent, 'Corrected caption');
  assert.equal(h.elements.get('#save-captions').disabled, false);
  await h.editor.open(h.result('second'));
  assert.equal(h.row('second').input.value, 'Different file');
  await h.editor.open(h.result('first'));
  assert.equal(h.row('first').input.value, 'Corrected caption');
  seek.events.click(); assert.equal(video.currentTime, 0);
  endSeek.events.click(); assert.equal(video.currentTime, 0.9);
  await h.elements.get('#save-captions').events.click();
  assert.equal(h.saved.previewToken, 'first');
  assert.equal(h.saved.changes[0].text, 'Corrected caption');
  assert.equal(h.elements.get('#save-captions').disabled, true);
  assert.equal(h.elements.get('#editor-status').textContent, 'Saved');
  assert.equal(h.refreshed, 1);
  assert.equal(await h.editor.reset(), true);
});

test('failed saves preserve corrections and unsaved work prevents closing or resetting', async () => {
  const h = await harness();
  const { input } = h.row('first'); input.value = 'Unsaved'; input.events.input();
  h.failSave = true;
  await h.elements.get('#save-captions').events.click();
  assert.match(h.elements.get('#editor-status').textContent, /Disk is read-only/);
  assert.equal(h.elements.get('#editor-status').dataset.state, 'error');
  assert.equal(h.elements.get('#save-captions').querySelector('[data-save-label]').textContent, 'Retry save');
  assert.equal(h.row('first').input.value, 'Unsaved');
  assert.equal(await h.editor.reset(), false);
  let prevented = false;
  h.events.beforeunload({ preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
});

test('karaoke cues use drafts for the requested result after switching files', async () => {
  const h = await harness();
  const { input } = h.row('first');
  input.value = 'Edited caption';
  input.events.input();
  await h.editor.open(h.result('second'));

  const refreshed = [{
    index: 1, start: 0, end: 900, text: 'First caption',
    words: [{ text: 'First', start: 100, end: 350 }, { text: 'caption', start: 500, end: 850 }]
  }];
  const [cue] = h.editor.getWorkingCues(refreshed, 'first');
  assert.equal(cue.text, 'Edited caption');
  assert.equal(cue.words[0].text, 'Edited');
  assert.equal(cue.words[0].start, 100);
  assert.equal(h.editor.getWorkingCues()[0].text, 'Different file');
});

test('timing drafts survive switching files, update playback, and save with text edits', async () => {
  const h = await harness();
  const { input, startTime, endTime, endSeek } = h.row('first');
  const video = h.elements.get('#caption-video');
  input.value = 'Retimed caption'; input.events.input();
  startTime.value = '00:00:00.250'; startTime.events.input();
  endTime.value = '00:00:01.001'; endTime.events.input();
  assert.match(h.elements.get('#editor-status').textContent, /overlaps/);
  await h.elements.get('#save-captions').events.click();
  assert.equal(h.saved, undefined);
  endTime.value = '00:00:00.500'; endTime.events.input();
  endSeek.events.click(); assert.equal(video.currentTime, .5);
  assert.equal(h.elements.get('#video-caption').textContent, '');
  video.currentTime = .3; video.events.timeupdate();
  assert.equal(h.elements.get('#video-caption').textContent, 'Retimed caption');
  await h.editor.open(h.result('second'));
  await h.editor.open(h.result('first'));
  assert.equal(h.row('first').startTime.value, '00:00:00.250');
  await h.elements.get('#save-captions').events.click();
  assert.equal(h.saved.changes[0].start, 250);
  assert.equal(h.saved.changes[0].end, 500);
  assert.equal(h.saved.changes[0].text, 'Retimed caption');
  assert.equal(h.elements.get('#save-captions').disabled, true);
});

test('changing a time back while a save is in flight keeps the newer edit', async () => {
  const h = await harness();
  const { endTime } = h.row('first');
  const save = h.elements.get('#save-captions');
  endTime.value = '00:00:00.750'; endTime.events.input();
  const release = await h.deferSave();
  const inFlight = save.events.click();
  endTime.value = '00:00:00.900'; endTime.events.input();
  release();
  await inFlight;
  assert.equal(h.saved.changes[0].end, 750);
  assert.equal(save.disabled, false);
  assert.equal(h.row('first').endTime.value, '00:00:00.900');
  await save.events.click();
  assert.equal(h.saved.changes[0].end, 900);
  assert.equal(save.disabled, true);
});

test('Reload SRT refreshes external corrections without changing caption times', async () => {
  const h = await harness();
  const reload = h.elements.get('#reload-captions');
  assert.equal(reload.hidden, false);
  assert.equal(reload.textContent, 'Reload SRT');
  h.timelines.get('first')[0].text = 'External correction';
  await reload.events.click();
  const request = h.previewRequests.at(-1);
  assert.equal(request.previewToken, 'first');
  assert.equal(request.offset, 0);
  assert.equal(request.reload, true);
  assert.equal(h.refreshed, 1);
  assert.equal(h.row('first').input.value, 'External correction');
  h.row('first').endSeek.events.click();
  assert.equal(h.elements.get('#caption-video').currentTime, .9);
  assert.equal(h.elements.get('#save-captions').disabled, true);
});

test('flexible timestamp formats normalize on blur and save exact milliseconds', async () => {
  const h = await harness();
  const { startTime, endTime } = h.row('first');
  startTime.value = '0:00.25'; startTime.events.input();
  startTime.events.blur();
  assert.equal(startTime.value, '00:00:00.250');
  endTime.value = '0:00.8'; endTime.events.input();
  endTime.events.blur();
  assert.equal(endTime.value, '00:00:00.800');
  await h.elements.get('#save-captions').events.click();
  assert.equal(h.saved.changes[0].start, 250);
  assert.equal(h.saved.changes[0].end, 800);
});

test('caption lines can be deleted, undone before save, and saved with re-indexing while keeping at least one caption', async () => {
  const h = await harness();
  const first = h.row('first', 0);
  const second = h.row('first', 1);
  first.deleteButton.events.click({ stopPropagation() {} });
  assert.equal(first.deleteButton.textContent, 'Undo');
  assert.equal(h.elements.get('#save-captions').disabled, false);
  // Attempting to delete the last remaining caption is blocked.
  second.deleteButton.events.click({ stopPropagation() {} });
  assert.equal(second.deleteButton.textContent, 'Delete');
  assert.match(h.elements.get('#editor-status').textContent, /At least one caption must remain/);
  // Undo restores the first caption cleanly.
  first.deleteButton.events.click({ stopPropagation() {} });
  assert.equal(first.deleteButton.textContent, 'Delete');
  assert.equal(h.elements.get('#save-captions').disabled, true);
  // Delete and save removes the cue and re-indexes remaining captions.
  first.deleteButton.events.click({ stopPropagation() {} });
  await h.elements.get('#save-captions').events.click();
  assert.equal(h.saved.changes.length, 1);
  assert.equal(h.saved.changes[0].index, 1);
  assert.equal(h.saved.changes[0].deleted, true);
  assert.equal(h.timelines.get('first').length, 1);
  assert.equal(h.timelines.get('first')[0].text, 'Next caption');
});
