import test from 'node:test';
import assert from 'node:assert/strict';
import { createEditorHistory } from '../src/desktop/renderer/editor-history.js';

const snap = (text, id = 'cue-1') => ({
  cues: [{ id, index: 1, start: 0, end: 1000, text, words: [] }],
  selectedIds: [id],
  primaryId: id,
  anchorId: id
});

test('atomic commits support undo/redo and respect maxEntries cap', () => {
  const history = createEditorHistory(snap('v0'), { maxEntries: 3 });
  history.commit(snap('v1'));
  history.commit(snap('v2'));
  history.commit(snap('v3'));
  history.commit(snap('v4'));

  assert.equal(history.size().past, 3);
  assert.equal(history.undo().cues[0].text, 'v3');
  assert.equal(history.undo().cues[0].text, 'v2');
  assert.equal(history.undo().cues[0].text, 'v1');
  assert.equal(history.undo(), null);

  assert.equal(history.redo().cues[0].text, 'v2');
  // New commit clears redo branch.
  history.commit(snap('v2-branch'));
  assert.equal(history.canRedo(), false);
  assert.equal(history.redo(), null);
});

test('Ctrl+Z before 500ms coalescing timer fires flushes pending edit cleanly and allows Ctrl+Y redo', () => {
  let scheduledFn = null;
  let timerId = 0;
  let cleared = 0;
  const history = createEditorHistory(snap('Initial'), {
    coalesceMs: 500,
    setTimer: (fn) => { scheduledFn = fn; timerId += 1; return timerId; },
    clearTimer: () => { cleared += 1; scheduledFn = null; }
  });

  // Simulate rapid inline typing within < 500ms.
  history.stageInline(snap('Initial a'));
  history.stageInline(snap('Initial ab'));
  history.stageInline(snap('Initial abc'));
  assert.equal(history.hasPending(), true);
  assert.equal(history.canUndo(), true);
  assert.equal(history.size().past, 0);

  // User presses Ctrl+Z BEFORE the 500ms timer fires.
  const undone = history.undo();
  assert.equal(undone.cues[0].text, 'Initial');
  assert.equal(history.hasPending(), false);
  assert.equal(scheduledFn, null);
  assert.ok(cleared >= 1);

  // User presses Ctrl+Y -> restores the coalesced typed edit.
  assert.equal(history.canRedo(), true);
  const redone = history.redo();
  assert.equal(redone.cues[0].text, 'Initial abc');
});

test('inline typing after undo clears redo branch immediately', () => {
  let scheduledFn = null;
  const history = createEditorHistory(snap('v0'), {
    coalesceMs: 500,
    setTimer: (fn) => { scheduledFn = fn; return 1; },
    clearTimer: () => { scheduledFn = null; }
  });
  history.commit(snap('v1'));
  assert.equal(history.undo().cues[0].text, 'v0');
  assert.equal(history.canRedo(), true);

  history.stageInline(snap('v0 edited'));
  assert.equal(history.canRedo(), false);
  assert.equal(history.redo(), null);

  // Let timer fire -> commits cleanly as 1 past entry.
  scheduledFn?.();
  assert.equal(history.hasPending(), false);
  assert.equal(history.size().past, 1);
});
