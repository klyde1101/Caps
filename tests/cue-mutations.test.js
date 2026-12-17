import test from 'node:test';
import assert from 'node:assert/strict';
import { captionLayout } from '../src/captions/layout.js';
import { clampWordsToRange, reconcileCueWords } from '../src/captions/word-timing.js';
import {
  assistedMoveWords,
  assistedSplitCue,
  canExtendOrShorten,
  computeCueMetrics,
  deleteCues,
  extendOrShortenCue,
  formatCuesAsPlainText,
  formatCuesAsSrtBlocks,
  hydrateWorkingCues,
  insertCueAfter,
  insertCueBefore,
  mergeCues,
  scoreSplitCandidates,
  splitCueAtOffset,
  splitCueAtWordIndex
} from '../src/captions/cue-mutations.js';

function sampleCues() {
  return hydrateWorkingCues([
    {
      index: 1,
      start: 1000,
      end: 2400,
      text: 'Hello world. This is great',
      words: [
        { text: 'Hello', start: 1000, end: 1250 },
        { text: 'world.', start: 1300, end: 1600 },
        { text: 'This', start: 2050, end: 2150 },
        { text: 'is', start: 2170, end: 2250 },
        { text: 'great', start: 2270, end: 2400 }
      ]
    },
    {
      index: 2,
      start: 3000,
      end: 4000,
      text: 'Next line here',
      words: [
        { text: 'Next', start: 3000, end: 3300 },
        { text: 'line', start: 3350, end: 3650 },
        { text: 'here', start: 3700, end: 4000 }
      ]
    },
    {
      index: 3,
      start: 4000,
      end: 5000,
      text: 'Final cue',
      words: [
        { text: 'Final', start: 4000, end: 4450 },
        { text: 'cue', start: 4500, end: 5000 }
      ]
    }
  ]);
}

test('split at word boundary preserves exact WhisperX word timestamps and natural silence gap', () => {
  const cues = sampleCues();
  const res = splitCueAtWordIndex(cues, cues[0].id, 2);
  assert.equal(res.error, undefined);
  assert.equal(res.cues.length, 4);
  assert.equal(res.cues[0].text, 'Hello world.');
  assert.equal(res.cues[0].start, 1000);
  assert.equal(res.cues[0].end, 1600);
  assert.deepEqual(res.cues[0].words, [
    { text: 'Hello', start: 1000, end: 1250 },
    { text: 'world.', start: 1300, end: 1600 }
  ]);
  assert.equal(res.cues[1].text, 'This is great');
  assert.equal(res.cues[1].start, 2050);
  assert.equal(res.cues[1].end, 2400);
  assert.deepEqual(res.cues[1].words, [
    { text: 'This', start: 2050, end: 2150 },
    { text: 'is', start: 2170, end: 2250 },
    { text: 'great', start: 2270, end: 2400 }
  ]);
  // Stable ID preserved on left half, new ID on right half, indices 1..4.
  assert.equal(res.cues[0].id, cues[0].id);
  assert.notEqual(res.cues[1].id, cues[0].id);
  assert.deepEqual(res.cues.map((c) => c.index), [1, 2, 3, 4]);
});

test('split mid-word splits only that word proportionally while keeping other word timestamps untouched', () => {
  const cues = sampleCues();
  // Caret inside "Hello" (index 2: "He" | "llo world. This is great")
  const res = splitCueAtOffset(cues, cues[0].id, 2);
  assert.equal(res.error, undefined);
  assert.equal(res.cues[0].text, 'He');
  assert.equal(res.cues[1].text, 'llo world. This is great');
  assert.equal(res.cues[0].words.length, 1);
  assert.equal(res.cues[0].words[0].start, 1000);
  assert.equal(res.cues[0].words[0].end, 1100);
  assert.equal(res.cues[1].words[0].text, 'llo');
  assert.equal(res.cues[1].words[0].start, 1100);
  assert.equal(res.cues[1].words[0].end, 1250);
  assert.deepEqual(res.cues[1].words[1], { text: 'world.', start: 1300, end: 1600 });
});

test('scoreSplitCandidates and assistedSplitCue prefer sentence end + natural pause', () => {
  const cues = sampleCues();
  const candidates = scoreSplitCandidates(cues[0], captionLayout('9:16'));
  assert.equal(candidates[0].splitAfterWordIndex, 2);
  assert.equal(candidates[0].leftText, 'Hello world.');
  assert.equal(candidates[0].rightText, 'This is great');
  assert.equal(candidates[0].pauseGapMs, 450);

  const split = assistedSplitCue(cues, cues[0].id, undefined, captionLayout('9:16'));
  assert.equal(split.cues[0].text, 'Hello world.');
  assert.equal(split.cues[1].text, 'This is great');
});

test('assistedMoveWords transfers exact word objects, snaps outer bounds, and refuses to empty a 1-word cue', () => {
  const cues = sampleCues();
  const movedRight = assistedMoveWords(cues, cues[1].id, cues[2].id, 'right', 1);
  assert.equal(movedRight.error, undefined);
  assert.equal(movedRight.cues[1].text, 'Next line');
  assert.equal(movedRight.cues[1].end, 3650);
  assert.equal(movedRight.cues[2].text, 'here Final cue');
  assert.equal(movedRight.cues[2].start, 3700);
  assert.deepEqual(movedRight.cues[2].words[0], { text: 'here', start: 3700, end: 4000 });

  // Moving both remaining words from cue[1] (length 2) must be blocked.
  const blocked = assistedMoveWords(movedRight.cues, movedRight.cues[1].id, movedRight.cues[2].id, 'right', 2);
  assert.match(blocked.error, /last remaining word/i);
});

test('mergeCues joins text with space, preserves all word timings, and rejects non-contiguous selection', () => {
  const cues = sampleCues();
  const nonContiguous = mergeCues(cues, [cues[0].id, cues[2].id]);
  assert.match(nonContiguous.error, /contiguous/i);

  const merged = mergeCues(cues, [cues[1].id, cues[2].id]);
  assert.equal(merged.error, undefined);
  assert.equal(merged.cues.length, 2);
  assert.equal(merged.cues[1].id, cues[1].id);
  assert.equal(merged.cues[1].text, 'Next line here Final cue');
  assert.equal(merged.cues[1].start, 3000);
  assert.equal(merged.cues[1].end, 5000);
  assert.equal(merged.cues[1].words.length, 5);
  assert.deepEqual(merged.cues[1].words[2], { text: 'here', start: 3700, end: 4000 });
  assert.deepEqual(merged.cues[1].words[3], { text: 'Final', start: 4000, end: 4450 });
});

test('extendOrShortenCue preserves spoken word timestamps when expanding into silence and trims overlaps when shortening', () => {
  const cues = sampleCues();
  assert.equal(canExtendOrShorten(cues, cues[0].id, 'before'), false);
  assert.equal(canExtendOrShorten(cues, cues[2].id, 'after'), false);
  // Cue 2 and Cue 3 already touch at 4000ms -> disabled.
  assert.equal(canExtendOrShorten(cues, cues[1].id, 'after'), false);
  assert.equal(canExtendOrShorten(cues, cues[2].id, 'before'), false);

  // Extending Cue 1 (1000..2400) to Cue 2 (3000..4000) keeps spoken word timings anchored in place!
  const extended = extendOrShortenCue(cues, cues[0].id, 'after');
  assert.equal(extended.cues[0].end, 3000);
  assert.deepEqual(extended.cues[0].words, cues[0].words);

  // Shortening an overlapping cue clamps only overflowing words.
  const overlapping = hydrateWorkingCues([
    { index: 1, start: 1000, end: 2500, text: 'First cue' },
    {
      index: 2,
      start: 2000,
      end: 3500,
      text: 'One two three',
      words: [
        { text: 'One', start: 2000, end: 2300 },
        { text: 'two', start: 2600, end: 2900 },
        { text: 'three', start: 3000, end: 3500 }
      ]
    }
  ]);
  const shortened = extendOrShortenCue(overlapping, overlapping[1].id, 'before');
  assert.equal(shortened.cues[1].start, 2500);
  assert.ok(shortened.cues[1].words[0].start >= 2500);
  // Interior unaffected words keep their exact spoken timestamps.
  assert.deepEqual(shortened.cues[1].words[1], { text: 'two', start: 2600, end: 2900 });
  assert.deepEqual(shortened.cues[1].words[2], { text: 'three', start: 3000, end: 3500 });
});

test('insertCueBefore / insertCueAfter fill gaps, locally borrow on zero-gap without ripple shift, and synthesize words once typed', () => {
  const cues = sampleCues();
  // Gap between Cue 1 (2400) and Cue 2 (3000) is 600ms -> fills 2400..3000 without touching neighbors.
  const inGap = insertCueAfter(cues, cues[0].id, { timing: { minDurationMs: 100 } });
  assert.equal(inGap.cues.length, 4);
  assert.equal(inGap.cues[1].start, 2400);
  assert.equal(inGap.cues[1].end, 3000);
  assert.equal(inGap.cues[1].text, '');
  assert.deepEqual(inGap.cues[1].words, []);
  assert.equal(inGap.cues[0].end, 2400);
  assert.equal(inGap.cues[2].start, 3000);

  // Typing text into the newly inserted empty cue synthesizes proportional word timings.
  const typedWords = reconcileCueWords(inGap.cues[1], 'Inserted words', inGap.cues[1].start, inGap.cues[1].end);
  assert.equal(typedWords.length, 2);
  assert.equal(typedWords[0].start, 2400);
  assert.equal(typedWords[1].end, 3000);

  // Zero gap between Cue 2 (3000..4000) and Cue 3 (4000..5000) -> borrows 500ms from Cue 2, Cue 3 stays at 4000..5000!
  const zeroGap = insertCueAfter(cues, cues[1].id, { timing: { minDurationMs: 100 } });
  assert.equal(zeroGap.cues[1].end, 3500);
  assert.equal(zeroGap.cues[2].start, 3500);
  assert.equal(zeroGap.cues[2].end, 4000);
  assert.equal(zeroGap.cues[3].start, 4000);
  assert.equal(zeroGap.cues[3].end, 5000);

  // Zero gap before Cue 1 at 0ms -> borrows from Cue 1 start without shifting Cue 2.
  const atZero = hydrateWorkingCues([
    { index: 1, start: 0, end: 1000, text: 'Starts at zero' },
    { index: 2, start: 1000, end: 2000, text: 'Second cue' }
  ]);
  const beforeZero = insertCueBefore(atZero, atZero[0].id, { timing: { minDurationMs: 100 } });
  assert.equal(beforeZero.cues[0].start, 0);
  assert.equal(beforeZero.cues[0].end, 500);
  assert.equal(beforeZero.cues[1].start, 500);
  assert.equal(beforeZero.cues[1].end, 1000);
  assert.equal(beforeZero.cues[2].start, 1000);
});

test('deleteCues removes immediately, re-indexes, and blocks deleting the last remaining cue', () => {
  const cues = sampleCues();
  const res = deleteCues(cues, [cues[0].id, cues[1].id]);
  assert.equal(res.cues.length, 1);
  assert.equal(res.cues[0].index, 1);
  assert.equal(res.cues[0].text, 'Final cue');

  const blocked = deleteCues(res.cues, [res.cues[0].id]);
  assert.match(blocked.error, /At least one caption must remain/);
});

test('computeCueMetrics, clipboard formatting, and clampWordsToRange handle edge cases', () => {
  const cues = sampleCues();
  const m = computeCueMetrics(cues[0], cues[1], captionLayout('9:16'));
  assert.equal(m.durationMs, 1400);
  assert.equal(m.durationLabel, '1.40s');
  assert.equal(m.gapMs, 600);
  assert.equal(m.gapLabel, '600ms');
  assert.equal(m.cplLimit, 24);
  assert.equal(m.cplWarning, true);

  const srt = formatCuesAsSrtBlocks([cues[1], cues[2]]);
  assert.match(srt, /^2\n00:00:03,000 --> 00:00:04,000\nNext line here\n\n3\n00:00:04,000 --> 00:00:05,000\nFinal cue$/);
  assert.equal(formatCuesAsPlainText([cues[1], cues[2]]), 'Next line here\nFinal cue');

  // clampWordsToRange preserves words when expanding.
  const expanded = clampWordsToRange(cues[1].words, 2500, 4500);
  assert.deepEqual(expanded, cues[1].words);
});
