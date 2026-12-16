import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { DEFAULT_KARAOKE_STYLE, normalizeKaraokeStyle } from '../src/karaoke/templates.js';

const renderer = new URL('../src/desktop/renderer/', import.meta.url);
const [studioSource, appSource] = await Promise.all(['karaoke-studio.js', 'app.js']
  .map(file => readFile(new URL(file, renderer), 'utf8')));
const mountSource = studioSource.slice(studioSource.indexOf('export function mountKaraokeStudio(')).replace('export function', 'function');
const selectionSource = appSource.slice(appSource.indexOf('function selectCompletedResult('), appSource.indexOf('function formatDuration('));

const resultA = { previewToken: 'A', mediaUrl: 'file:///a.mp4', outputPath: 'A.srt', layout: { orientation: '9:16' } };
const resultB = { previewToken: 'B', mediaUrl: 'file:///b.mp4', outputPath: 'B.srt', layout: { orientation: '16:9' } };
const cue = (text) => ({ index: 1, start: 0, end: 600, text, words: [{ start: 0, end: 600, text }] });
const timelineA = { cues: [cue('A')], orientation: '9:16', outputPath: 'A.srt', mediaKind: 'video', suggestedKaraokePath: 'A.mp4' };
const timelineB = { cues: [cue('B')], orientation: '16:9', outputPath: 'B.srt', mediaKind: 'video', suggestedKaraokePath: 'B.mp4' };

function deferred() {
  let release;
  const promise = new Promise(resolve => { release = resolve; });
  return { promise, release };
}

function element() {
  return {
    dataset: {}, style: { setProperty() {} }, options: [], textContent: '', events: new Map(), classList: { toggle() {} },
    addEventListener(name, callback) { this.events.set(name, callback); },
    replaceChildren() { this.options = []; },
    append(...children) { this.options.push(...children); },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    setAttribute() {},
    removeAttribute() {}
  };
}

function harness(getKaraokeTimeline, selectKaraokeOutput) {
  const elements = new Map();
  const $ = selector => {
    if (!elements.has(selector)) elements.set(selector, element());
    return elements.get(selector);
  };
  const requests = [];
  const preview = {};
  let opening;
  const context = {
    $, batchResults: [{ ...resultA }, { ...resultB }], lastResult: null, activeJobSettings: null,
    settings: { karaoke: DEFAULT_KARAOKE_STYLE }, previewOffset: 0, renderPreview() {},
    captionEditor: { open() {} }, DEFAULT_KARAOKE_STYLE, normalizeKaraokeStyle,
    KARAOKE_ANIMATIONS: [], KARAOKE_TEMPLATES: [], KARAOKE_FONTS: [],
    document: { querySelector: $, createElement: element, addEventListener() {}, body: element() },
    createKaraokePreviewController: () => ({ update: patch => Object.assign(preview, patch), setActive() {} }),
    mountColorWheel: () => ({ setValue() {} }), measureCueWordMetrics: () => [],
    window: { caps: {
      getKaraokeTimeline,
      selectKaraokeOutput,
      exportKaraokeMp4: async request => { requests.push(request); return { outputPath: 'exported.mp4' }; }
    } }
  };
  const { studio, selectCompletedResult } = runInNewContext(
    [mountSource, selectionSource, '({ studio: mountKaraokeStudio({}), selectCompletedResult })'].join('\n'), context
  );
  context.karaokeStudio = { ...studio, open: (...args) => { opening = studio.open(...args); } };
  return {
    select(index) { selectCompletedResult(index); return opening; },
    clickExport() { $('#export-karaoke-mp4').events.get('click')(); },
    clickExportAs() { $('#export-karaoke-mp4-as').events.get('click')(); },
    requests, preview, $
  };
}

test('Export keeps result A when its timeline refresh resolves after selecting B', async () => {
  const refresh = deferred();
  const refreshStarted = deferred();
  let aReads = 0;
  const studio = harness(token => {
    if (token === 'B') return timelineB;
    if (++aReads === 1) return timelineA;
    refreshStarted.release();
    return refresh.promise;
  });
  await studio.select(0);
  studio.clickExport();
  await refreshStarted.promise;
  await studio.select(1);
  assert.equal(studio.preview.cues[0].text, 'B');

  const refreshedA = { ...timelineA, cues: [cue('Refreshed A')] };
  refresh.release(refreshedA);
  await new Promise(resolve => setImmediate(resolve));

  assert.equal(studio.requests.length, 1);
  const [request] = studio.requests;
  assert.equal(request.previewToken, 'A');
  assert.equal(request.cues[0].text, 'Refreshed A');
  assert.equal(request.orientation, '9:16');
  assert.equal(studio.preview.cues[0].text, 'B');
  assert.equal(studio.preview.orientation, '16:9');
  assert.equal(studio.$('#karaoke-export-status').textContent, '');
});

test('Export As keeps result A when its save dialog resolves after selecting B', async () => {
  const selection = deferred();
  const asked = deferred();
  const studio = harness(token => token === 'A' ? timelineA : timelineB, suggestedPath => {
    asked.release(suggestedPath);
    return selection.promise;
  });
  await studio.select(0);
  studio.clickExportAs();
  assert.equal(await asked.promise, 'A.mp4');
  await studio.select(1);
  selection.release('chosen-A.mp4');
  await new Promise(resolve => setImmediate(resolve));

  assert.equal(studio.requests.length, 1);
  const [request] = studio.requests;
  assert.equal(request.previewToken, 'A');
  assert.equal(request.outputPath, 'chosen-A.mp4');
  assert.equal(request.cues[0].text, 'A');
  assert.equal(studio.preview.cues[0].text, 'B');
});

test('a late timeline from opening result A cannot overwrite result B', async () => {
  const pendingA = deferred();
  const studio = harness(token => token === 'A' ? pendingA.promise : timelineB);
  const openingA = studio.select(0);
  await studio.select(1);
  assert.equal(studio.preview.cues[0].text, 'B');
  pendingA.release(timelineA);
  await openingA;

  assert.equal(studio.preview.cues[0].text, 'B');
  assert.equal(studio.preview.orientation, '16:9');
});
