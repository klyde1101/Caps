import test from 'node:test';
import assert from 'node:assert/strict';
import { socialMediaGroups } from '../src/captions/grouping.js';
import { optimizeCueTiming } from '../src/captions/timing.js';
import { distributeWordsAcrossCue, ensureCueWords, reconcileCueWords } from '../src/captions/word-timing.js';
import { karaokeOutputPath } from '../src/captions/output-path.js';

test('socialMediaGroups and optimizeCueTiming preserve word-level timestamps', () => {
  const words = [
    { text: 'Never', start: 0, end: 300 },
    { text: 'gonna', start: 320, end: 600 },
    { text: 'give', start: 620, end: 900 },
    { text: 'you', start: 920, end: 1150 },
    { text: 'up.', start: 1160, end: 1500 }
  ];
  const grouped = socialMediaGroups(words, { maxCharacters: 42 });
  assert.equal(grouped.length, 1);
  assert.equal(grouped[0].words.length, 5);
  assert.deepEqual(grouped[0].words[0], { text: 'Never', start: 0, end: 300 });

  const optimized = optimizeCueTiming(grouped);
  assert.equal(optimized[0].words.length, 5);
  assert.equal(optimized[0].words[0].start, 0);
  assert.ok(optimized[0].words[4].end <= optimized[0].end);
});

test('reconcileCueWords preserves timestamps on typo edits and scales on timing edits', () => {
  const cue = {
    start: 1000,
    end: 2000,
    text: 'teh quick fox',
    words: [
      { text: 'teh', start: 1000, end: 1200 },
      { text: 'quick', start: 1250, end: 1600 },
      { text: 'fox', start: 1650, end: 2000 }
    ]
  };

  // Same word count typo fix keeps exact timestamps
  const fixed = reconcileCueWords(cue, 'the quick fox', 1000, 2000);
  assert.deepEqual(fixed, [
    { text: 'the', start: 1000, end: 1200 },
    { text: 'quick', start: 1250, end: 1600 },
    { text: 'fox', start: 1650, end: 2000 }
  ]);

  // Timing shift scales proportionally
  const shifted = reconcileCueWords(cue, 'the quick fox', 2000, 4000);
  assert.equal(shifted[0].start, 2000);
  assert.equal(shifted.at(-1).end, 4000);
  assert.ok(shifted[1].start > 2000 && shifted[1].end < 4000);

  // Word insertion preserves matching prefix & suffix
  const inserted = reconcileCueWords(cue, 'teh very quick fox', 1000, 2000);
  assert.equal(inserted.length, 4);
  assert.deepEqual(inserted[0], { text: 'teh', start: 1000, end: 1200 });
  assert.deepEqual(inserted[3], { text: 'fox', start: 1650, end: 2000 });
});

test('distributeWordsAcrossCue and ensureCueWords handle plain SRT cues without words', () => {
  const words = distributeWordsAcrossCue('Hello karaoke world', 500, 2000);
  assert.equal(words.length, 3);
  assert.equal(words[0].start, 500);
  assert.equal(words.at(-1).end, 2000);

  const ensured = ensureCueWords({ start: 100, end: 900, text: 'Two words' });
  assert.equal(ensured.length, 2);
});

test('karaokeOutputPath appends orientation and _custom.mp4 and supports custom suffixes', () => {
  assert.equal(karaokeOutputPath('C:\\clips\\demo.mp4', '9:16'), 'C:\\clips\\demo_9X16_custom.mp4');
  assert.equal(karaokeOutputPath('C:\\clips\\demo.wav', '16:9'), 'C:\\clips\\demo_16X9_custom.mp4');
  assert.equal(karaokeOutputPath('C:\\clips\\demo.srt', '4:5'), 'C:\\clips\\demo_4X5_custom.mp4');
  assert.equal(karaokeOutputPath('C:\\clips\\demo.mp4', '9:16', 'final'), 'C:\\clips\\demo_final_custom.mp4');
});
