// Pure, browser-safe Subtitle Edit-style caption mutation engine.
// Preserves WhisperX word-level timestamps and stable internal cue IDs across
// Delete, Insert, Split, Assisted Split, Assisted Move, Merge, and Extend/Shorten.

import { msToTimestamp } from '../model.js';
import { captionFits, characterCount, captionLayout } from './layout.js';
import {
  clampWordsToRange,
  distributeWordsAcrossCue,
  ensureCueWords,
  splitCaptionTokens
} from './word-timing.js';

export const DEFAULT_INSERT_MS = 1500;
export const MAX_BORROW_MS = 500;
export const MAX_TIMESTAMP_MS = 100 * 60 * 60 * 1000 - 1;
export const CPS_WARNING_THRESHOLD = 20;

const UNFINISHED_ENDINGS = new Set([
  'a', 'an', 'the', 'and', 'but', 'or', 'to', 'of', 'for', 'in', 'on', 'at', 'with',
  'that', 'this', 'is', 'are', 'was', 'were', 'can', 'could', 'would', 'should',
  'will', 'have', 'has', 'had', 'not'
]);
const UNFINISHED_STARTS = new Set(['and', 'but', 'or', 'because', 'so', 'that', 'which', 'who']);
const SENTENCE_END = /[.!?]["'’”)\]]*$/;
const CLAUSE_END = /[,;:]["'’”)\]]*$/;

let idSequence = 0;

export function createCueId() {
  idSequence += 1;
  return `cue-${idSequence}`;
}

export function cloneWord(word) {
  return {
    text: String(word.text),
    start: Math.round(word.start),
    end: Math.max(Math.round(word.start) + 1, Math.round(word.end))
  };
}

export function cloneCue(cue) {
  return {
    id: cue.id ?? createCueId(),
    index: cue.index,
    start: Math.round(cue.start),
    end: Math.round(cue.end),
    text: String(cue.text ?? ''),
    words: Array.isArray(cue.words) ? cue.words.map(cloneWord) : []
  };
}

export function reindexCues(cues) {
  return cues.map((cue, idx) => ({
    ...cue,
    id: cue.id ?? createCueId(),
    index: idx + 1
  }));
}

export function hydrateWorkingCues(rawCues, baseWordCues = []) {
  const wordMap = new Map(
    (baseWordCues ?? []).map((cue, idx) => [cue.index ?? (idx + 1), cue])
  );
  return reindexCues(
    (rawCues ?? []).map((cue, idx) => {
      const oneBased = cue.index ?? (idx + 1);
      const sourceWords = Array.isArray(cue.words) && cue.words.length
        ? cue.words
        : wordMap.get(oneBased)?.words;
      const text = String(cue.text ?? '').trim().replace(/\r\n?/g, '\n');
      const words = Array.isArray(sourceWords) && sourceWords.length
        ? sourceWords.map(cloneWord)
        : (text ? distributeWordsAcrossCue(text, cue.start, cue.end) : []);
      return {
        id: cue.id ?? createCueId(),
        index: oneBased,
        start: Math.round(cue.start),
        end: Math.round(cue.end),
        text,
        words
      };
    })
  );
}

function normalizedCueWords(cue) {
  if (!String(cue.text ?? '').trim()) return [];
  return ensureCueWords(cue);
}

function clampTimestamp(ms) {
  return Math.max(0, Math.min(MAX_TIMESTAMP_MS, Math.round(ms)));
}

export function computeInsertTiming(cues, targetIndex, direction, timing = {}) {
  const minDurationMs = Math.max(1, Math.round(timing.minDurationMs ?? 100));
  const target = cues[targetIndex];
  if (!target) {
    return { start: 0, end: DEFAULT_INSERT_MS, borrowed: false, targetPatch: null };
  }

  if (direction === 'after') {
    const next = cues[targetIndex + 1];
    const gap = next ? next.start - target.end : DEFAULT_INSERT_MS;
    if (!next || gap >= minDurationMs) {
      const start = clampTimestamp(target.end);
      const desiredEnd = next ? Math.min(target.end + DEFAULT_INSERT_MS, next.start) : target.end + DEFAULT_INSERT_MS;
      const end = clampTimestamp(Math.max(start + 1, desiredEnd));
      return { start, end, borrowed: false, targetPatch: null };
    }

    const targetDur = target.end - target.start;
    if (targetDur >= 2) {
      const borrow = Math.max(1, Math.min(MAX_BORROW_MS, Math.floor(targetDur / 2)));
      const newTargetEnd = target.end - borrow;
      const start = newTargetEnd;
      const end = next ? Math.max(start + 1, next.start) : target.end;
      return {
        start,
        end,
        borrowed: true,
        targetPatch: { start: target.start, end: newTargetEnd }
      };
    }

    // Target is 1ms and gap < minDurationMs: insert flagged overlap rather than ripple-shifting audio sync.
    const start = clampTimestamp(target.end);
    const end = clampTimestamp(start + minDurationMs);
    return { start, end, borrowed: false, overlapFallback: true, targetPatch: null };
  }

  // direction === 'before'
  const prev = cues[targetIndex - 1];
  const gap = prev ? target.start - prev.end : target.start;
  if (gap >= minDurationMs) {
    const end = clampTimestamp(target.start);
    const desiredStart = prev
      ? Math.max(prev.end, target.start - DEFAULT_INSERT_MS)
      : Math.max(0, target.start - DEFAULT_INSERT_MS);
    const start = clampTimestamp(Math.min(end - 1, desiredStart));
    return { start, end, borrowed: false, targetPatch: null };
  }

  const targetDur = target.end - target.start;
  if (targetDur >= 2) {
    const borrow = Math.max(1, Math.min(MAX_BORROW_MS, Math.floor(targetDur / 2)));
    const newTargetStart = target.start + borrow;
    const start = prev ? Math.min(prev.end, target.start) : target.start;
    const end = newTargetStart;
    return {
      start: Math.max(0, Math.min(end - 1, start)),
      end,
      borrowed: true,
      targetPatch: { start: newTargetStart, end: target.end }
    };
  }

  const start = prev ? clampTimestamp(prev.end) : 0;
  const end = clampTimestamp(start + minDurationMs);
  return { start, end, borrowed: false, overlapFallback: true, targetPatch: null };
}

export function insertCueAdjacent(cues, targetId, direction, options = {}) {
  const targetIndex = cues.findIndex((cue) => cue.id === targetId);
  if (targetIndex < 0) return { error: 'Select a caption first.' };
  const slot = computeInsertTiming(cues, targetIndex, direction, options.timing);
  const next = cues.map(cloneCue);
  if (slot.targetPatch) {
    const patched = next[targetIndex];
    patched.start = slot.targetPatch.start;
    patched.end = slot.targetPatch.end;
    if (patched.words.length) {
      patched.words = clampWordsToRange(patched.words, patched.start, patched.end);
    }
  }
  const text = String(options.text ?? '').trim().replace(/\r\n?/g, '\n');
  const start = options.start !== undefined ? clampTimestamp(options.start) : slot.start;
  const end = options.end !== undefined ? clampTimestamp(options.end) : slot.end;
  const inserted = {
    id: options.id ?? createCueId(),
    index: 0,
    start,
    end,
    text,
    words: text ? distributeWordsAcrossCue(text, start, end) : []
  };
  const insertPos = direction === 'before' ? targetIndex : targetIndex + 1;
  next.splice(insertPos, 0, inserted);
  const reindexed = reindexCues(next);
  return {
    cues: reindexed,
    insertedId: inserted.id,
    selectedIds: [inserted.id],
    primaryId: inserted.id
  };
}

export function insertCueBefore(cues, targetId, options = {}) {
  return insertCueAdjacent(cues, targetId, 'before', options);
}

export function insertCueAfter(cues, targetId, options = {}) {
  return insertCueAdjacent(cues, targetId, 'after', options);
}

export function deleteCues(cues, selectedIds) {
  const idSet = selectedIds instanceof Set ? selectedIds : new Set(selectedIds);
  if (!idSet.size) return { error: 'Select a caption to delete.' };
  const surviving = cues.filter((cue) => !idSet.has(cue.id));
  if (!surviving.length) {
    return { error: 'At least one caption must remain in the file.' };
  }
  const firstRemovedIndex = cues.findIndex((cue) => idSet.has(cue.id));
  const reindexed = reindexCues(surviving.map(cloneCue));
  const focusIndex = Math.max(0, Math.min(reindexed.length - 1, firstRemovedIndex));
  const focusId = reindexed[focusIndex].id;
  return {
    cues: reindexed,
    selectedIds: [focusId],
    primaryId: focusId
  };
}

function splitWordBoundaryTimings(cue, words, leftCount) {
  const leftWords = words.slice(0, leftCount).map(cloneWord);
  const rightWords = words.slice(leftCount).map(cloneWord);
  const leftLast = leftWords.at(-1);
  const rightFirst = rightWords[0];

  let leftStart = cue.start;
  let leftEnd = leftLast.end;
  let rightStart = rightFirst.start;
  let rightEnd = cue.end;

  if (leftEnd > rightStart) {
    const mid = Math.max(leftStart + 1, Math.min(rightEnd - 1, Math.round((leftEnd + rightStart) / 2)));
    leftEnd = mid;
    rightStart = mid;
  }
  if (leftEnd <= leftStart) {
    leftEnd = Math.min(cue.end - 1, leftStart + 1);
    rightStart = Math.max(rightStart, leftEnd);
  }
  if (rightEnd <= rightStart) {
    rightStart = Math.max(leftEnd, rightEnd - 1);
  }

  return {
    left: {
      start: leftStart,
      end: leftEnd,
      text: leftWords.map((w) => w.text).join(' '),
      words: clampWordsToRange(leftWords, leftStart, leftEnd)
    },
    right: {
      start: rightStart,
      end: rightEnd,
      text: rightWords.map((w) => w.text).join(' '),
      words: clampWordsToRange(rightWords, rightStart, rightEnd)
    }
  };
}

export function splitCueAtWordIndex(cues, cueId, splitAfterWordIndex) {
  const idx = cues.findIndex((cue) => cue.id === cueId);
  if (idx < 0) return { error: 'Select a caption to split.' };
  const cue = cues[idx];
  const words = normalizedCueWords(cue);
  if (words.length < 2) return { error: 'Need at least two words to split at a word boundary.' };
  const leftCount = Math.max(1, Math.min(words.length - 1, splitAfterWordIndex));
  const { left, right } = splitWordBoundaryTimings(cue, words, leftCount);

  const next = cues.map(cloneCue);
  const leftCue = { id: cue.id, index: 0, ...left };
  const rightCue = { id: createCueId(), index: 0, ...right };
  next.splice(idx, 1, leftCue, rightCue);
  const reindexed = reindexCues(next);
  return {
    cues: reindexed,
    leftId: leftCue.id,
    rightId: rightCue.id,
    selectedIds: [leftCue.id],
    primaryId: leftCue.id
  };
}

function locateTokensInText(text) {
  const spans = [];
  const regex = /\S+/g;
  let match;
  while ((match = regex.exec(text)) !== null) {
    spans.push({ text: match[0], start: match.index, end: match.index + match[0].length });
  }
  return spans;
}

export function splitCueAtOffset(cues, cueId, charOffset, layout = captionLayout()) {
  const idx = cues.findIndex((cue) => cue.id === cueId);
  if (idx < 0) return { error: 'Select a caption to split.' };
  const cue = cues[idx];
  const rawText = String(cue.text ?? '');
  const trimmed = rawText.trim();
  if (characterCount(trimmed) < 2) {
    return { error: 'Caption is too short to split.' };
  }

  // If no valid interior caret offset is provided, fall back to the top-scored smart split (or midpoint).
  if (!Number.isInteger(charOffset) || charOffset <= 0 || charOffset >= rawText.length) {
    const candidates = scoreSplitCandidates(cue, layout);
    if (candidates.length) {
      return splitCueAtWordIndex(cues, cueId, candidates[0].splitAfterWordIndex);
    }
    charOffset = Math.floor(trimmed.length / 2);
  }

  const leftRaw = rawText.slice(0, charOffset).trim();
  const rightRaw = rawText.slice(charOffset).trim();
  if (!leftRaw || !rightRaw) {
    const candidates = scoreSplitCandidates(cue, layout);
    if (candidates.length) {
      return splitCueAtWordIndex(cues, cueId, candidates[0].splitAfterWordIndex);
    }
    return { error: 'Place the cursor inside the caption text to split.' };
  }

  const spans = locateTokensInText(rawText);
  const words = normalizedCueWords(cue);

  // Check if caret is strictly inside a single token (mid-word split).
  const insideIndex = spans.findIndex((span) => charOffset > span.start && charOffset < span.end);
  if (insideIndex >= 0 && words.length === spans.length) {
    const span = spans[insideIndex];
    const word = words[insideIndex];
    const leftPart = rawText.slice(span.start, charOffset);
    const rightPart = rawText.slice(charOffset, span.end);
    const totalChars = Math.max(2, leftPart.length + rightPart.length);
    const wordDur = Math.max(2, word.end - word.start);
    const splitTime = Math.max(
      word.start + 1,
      Math.min(word.end - 1, Math.round(word.start + (wordDur * leftPart.length) / totalChars))
    );

    const leftWords = [
      ...words.slice(0, insideIndex).map(cloneWord),
      { text: leftPart, start: word.start, end: splitTime }
    ];
    const rightWords = [
      { text: rightPart, start: splitTime, end: Math.max(splitTime + 1, word.end) },
      ...words.slice(insideIndex + 1).map(cloneWord)
    ];

    const leftEnd = Math.max(cue.start + 1, splitTime);
    const rightStart = Math.min(cue.end - 1, leftEnd);
    const leftCue = {
      id: cue.id,
      index: 0,
      start: cue.start,
      end: leftEnd,
      text: leftRaw,
      words: clampWordsToRange(leftWords, cue.start, leftEnd)
    };
    const rightCue = {
      id: createCueId(),
      index: 0,
      start: rightStart,
      end: Math.max(rightStart + 1, cue.end),
      text: rightRaw,
      words: clampWordsToRange(rightWords, rightStart, Math.max(rightStart + 1, cue.end))
    };

    const next = cues.map(cloneCue);
    next.splice(idx, 1, leftCue, rightCue);
    const reindexed = reindexCues(next);
    return {
      cues: reindexed,
      leftId: leftCue.id,
      rightId: rightCue.id,
      selectedIds: [leftCue.id],
      primaryId: leftCue.id
    };
  }

  // Word-boundary split: count tokens completely before charOffset.
  const leftCount = spans.filter((span) => span.end <= charOffset).length;
  if (leftCount >= 1 && leftCount < words.length && words.length === spans.length) {
    return splitCueAtWordIndex(cues, cueId, leftCount);
  }

  // Fallback proportional split when token alignment differs.
  const totalChars = Math.max(2, characterCount(leftRaw) + characterCount(rightRaw));
  const dur = Math.max(2, cue.end - cue.start);
  const mid = Math.max(cue.start + 1, Math.min(cue.end - 1, Math.round(cue.start + (dur * characterCount(leftRaw)) / totalChars)));
  const leftCue = {
    id: cue.id,
    index: 0,
    start: cue.start,
    end: mid,
    text: leftRaw,
    words: distributeWordsAcrossCue(leftRaw, cue.start, mid)
  };
  const rightCue = {
    id: createCueId(),
    index: 0,
    start: mid,
    end: Math.max(mid + 1, cue.end),
    text: rightRaw,
    words: distributeWordsAcrossCue(rightRaw, mid, Math.max(mid + 1, cue.end))
  };
  const next = cues.map(cloneCue);
  next.splice(idx, 1, leftCue, rightCue);
  const reindexed = reindexCues(next);
  return {
    cues: reindexed,
    leftId: leftCue.id,
    rightId: rightCue.id,
    selectedIds: [leftCue.id],
    primaryId: leftCue.id
  };
}

export function scoreSplitCandidates(cue, layout = captionLayout()) {
  const words = normalizedCueWords(cue);
  if (words.length < 2) return [];
  const candidates = [];

  for (let i = 1; i < words.length; i += 1) {
    const { left, right } = splitWordBoundaryTimings(cue, words, i);
    const leftLastWord = words[i - 1];
    const rightFirstWord = words[i];
    const leftKey = leftLastWord.text.toLowerCase().replace(/[^a-z']/g, '');
    const rightKey = rightFirstWord.text.toLowerCase().replace(/[^a-z']/g, '');
    const pauseGapMs = Math.max(0, rightFirstWord.start - leftLastWord.end);

    const leftCpl = characterCount(left.text);
    const rightCpl = characterCount(right.text);
    const totalChars = Math.max(1, leftCpl + rightCpl);
    const balanceRatio = 1 - Math.abs(leftCpl - rightCpl) / totalChars;

    let score = balanceRatio * 20;
    if (SENTENCE_END.test(leftLastWord.text)) score += 30;
    else if (CLAUSE_END.test(leftLastWord.text)) score += 16;
    if (pauseGapMs >= 450) score += 22;
    else if (pauseGapMs >= 180) score += 10;
    else if (pauseGapMs >= 80) score += 4;
    if (UNFINISHED_ENDINGS.has(leftKey)) score -= 18;
    if (UNFINISHED_STARTS.has(rightKey)) score -= 7;
    if (captionFits(left.text, layout)) score += 10;
    if (captionFits(right.text, layout)) score += 10;

    const leftDurSec = Math.max(0.001, (left.end - left.start) / 1000);
    const rightDurSec = Math.max(0.001, (right.end - right.start) / 1000);

    candidates.push({
      splitAfterWordIndex: i,
      score: Math.round(score * 10) / 10,
      pauseGapMs,
      leftText: left.text,
      rightText: right.text,
      leftStart: left.start,
      leftEnd: left.end,
      rightStart: right.start,
      rightEnd: right.end,
      leftCpl,
      rightCpl,
      leftCps: Math.round((leftCpl / leftDurSec) * 10) / 10,
      rightCps: Math.round((rightCpl / rightDurSec) * 10) / 10,
      leftFits: captionFits(left.text, layout),
      rightFits: captionFits(right.text, layout)
    });
  }

  return candidates.sort((a, b) => b.score - a.score || a.splitAfterWordIndex - b.splitAfterWordIndex);
}

export function assistedSplitCue(cues, cueId, splitAfterWordIndex, layout = captionLayout()) {
  const idx = cues.findIndex((cue) => cue.id === cueId);
  if (idx < 0) return { error: 'Select a caption to split.' };
  const chosen = Number.isInteger(splitAfterWordIndex)
    ? splitAfterWordIndex
    : scoreSplitCandidates(cues[idx], layout)[0]?.splitAfterWordIndex;
  if (!Number.isInteger(chosen)) return { error: 'Need at least two words for assisted split.' };
  return splitCueAtWordIndex(cues, cueId, chosen);
}

export function assistedMoveWords(cues, leftId, rightId, direction, count = 1) {
  const leftIdx = cues.findIndex((cue) => cue.id === leftId);
  const rightIdx = cues.findIndex((cue) => cue.id === rightId);
  if (leftIdx < 0 || rightIdx !== leftIdx + 1) {
    return { error: 'Select two adjacent captions to move words between them.' };
  }

  const leftCue = cloneCue(cues[leftIdx]);
  const rightCue = cloneCue(cues[rightIdx]);
  const leftWords = normalizedCueWords(leftCue);
  const rightWords = normalizedCueWords(rightCue);
  const moveCount = Math.max(1, Math.round(count));

  let nextLeftWords;
  let nextRightWords;

  if (direction === 'right') {
    if (leftWords.length - moveCount < 1) {
      return { error: 'Cannot move the last remaining word out of a caption. Use Merge instead.' };
    }
    const moved = leftWords.slice(leftWords.length - moveCount);
    nextLeftWords = leftWords.slice(0, leftWords.length - moveCount);
    nextRightWords = [...moved, ...rightWords];
  } else if (direction === 'left') {
    if (rightWords.length - moveCount < 1) {
      return { error: 'Cannot move the last remaining word out of a caption. Use Merge instead.' };
    }
    const moved = rightWords.slice(0, moveCount);
    nextLeftWords = [...leftWords, ...moved];
    nextRightWords = rightWords.slice(moveCount);
  } else {
    return { error: 'Invalid move direction.' };
  }

  const nextLeftStart = Math.min(leftCue.start, nextLeftWords[0].start);
  const nextRightEnd = Math.max(rightCue.end, nextRightWords.at(-1).end);
  let nextLeftEnd = nextLeftWords.at(-1).end;
  let nextRightStart = nextRightWords[0].start;

  if (nextLeftEnd > nextRightStart) {
    const mid = Math.max(nextLeftStart + 1, Math.min(nextRightEnd - 1, Math.round((nextLeftEnd + nextRightStart) / 2)));
    nextLeftEnd = mid;
    nextRightStart = mid;
  }
  if (nextLeftEnd <= nextLeftStart) {
    nextLeftEnd = Math.min(nextRightEnd - 1, nextLeftStart + 1);
    nextRightStart = Math.max(nextRightStart, nextLeftEnd);
  }
  if (nextRightEnd <= nextRightStart) {
    nextRightStart = Math.max(nextLeftEnd, nextRightEnd - 1);
  }

  const updatedLeft = {
    ...leftCue,
    start: nextLeftStart,
    end: nextLeftEnd,
    text: nextLeftWords.map((w) => w.text).join(' '),
    words: clampWordsToRange(nextLeftWords, nextLeftStart, nextLeftEnd)
  };
  const updatedRight = {
    ...rightCue,
    start: nextRightStart,
    end: nextRightEnd,
    text: nextRightWords.map((w) => w.text).join(' '),
    words: clampWordsToRange(nextRightWords, nextRightStart, nextRightEnd)
  };

  const next = cues.map(cloneCue);
  next[leftIdx] = updatedLeft;
  next[rightIdx] = updatedRight;
  return {
    cues: reindexCues(next),
    selectedIds: [updatedLeft.id, updatedRight.id],
    primaryId: updatedLeft.id
  };
}

export function mergeCues(cues, cueIds) {
  const idSet = new Set(cueIds);
  const indices = [];
  for (let i = 0; i < cues.length; i += 1) {
    if (idSet.has(cues[i].id)) indices.push(i);
  }
  if (indices.length < 2) return { error: 'Select at least two adjacent captions to merge.' };
  for (let i = 1; i < indices.length; i += 1) {
    if (indices[i] !== indices[i - 1] + 1) {
      return { error: 'Only contiguous captions can be merged.' };
    }
  }

  const startIdx = indices[0];
  const endIdx = indices.at(-1);
  const group = cues.slice(startIdx, endIdx + 1);
  const first = group[0];
  const last = group.at(-1);
  const mergedStart = Math.min(...group.map((c) => c.start));
  const mergedEnd = Math.max(mergedStart + 1, ...group.map((c) => c.end));
  const mergedText = group.map((c) => String(c.text ?? '').trim()).filter(Boolean).join(' ');
  const mergedWords = [];
  for (const item of group) {
    const itemWords = normalizedCueWords(item);
    for (const w of itemWords) mergedWords.push(cloneWord(w));
  }

  const mergedCue = {
    id: first.id,
    index: 0,
    start: mergedStart,
    end: mergedEnd,
    text: mergedText,
    words: mergedWords.length ? clampWordsToRange(mergedWords, mergedStart, mergedEnd) : []
  };

  const next = cues.map(cloneCue);
  next.splice(startIdx, group.length, mergedCue);
  const reindexed = reindexCues(next);
  return {
    cues: reindexed,
    selectedIds: [mergedCue.id],
    primaryId: mergedCue.id
  };
}

export function canExtendOrShorten(cues, cueId, direction) {
  const idx = cues.findIndex((cue) => cue.id === cueId);
  if (idx < 0) return false;
  const cue = cues[idx];
  if (direction === 'before') {
    if (idx === 0) return false;
    const prev = cues[idx - 1];
    return prev.end !== cue.start && prev.end < cue.end;
  }
  if (direction === 'after') {
    if (idx >= cues.length - 1) return false;
    const next = cues[idx + 1];
    return next.start !== cue.end && next.start > cue.start;
  }
  return false;
}

export function extendOrShortenCue(cues, cueId, direction) {
  if (!canExtendOrShorten(cues, cueId, direction)) {
    return { error: `Cannot extend or shorten to line ${direction}.` };
  }
  const idx = cues.findIndex((cue) => cue.id === cueId);
  const next = cues.map(cloneCue);
  const cue = next[idx];
  if (direction === 'before') {
    cue.start = next[idx - 1].end;
  } else {
    cue.end = next[idx + 1].start;
  }
  if (cue.words.length) {
    cue.words = clampWordsToRange(cue.words, cue.start, cue.end);
  }
  return {
    cues: reindexCues(next),
    selectedIds: [cue.id],
    primaryId: cue.id
  };
}

export function computeCueMetrics(cue, nextCue, layout = captionLayout()) {
  const durationMs = Math.max(0, cue.end - cue.start);
  const durationSec = durationMs / 1000;
  const text = String(cue.text ?? '');
  const singleLineText = text.replace(/\r?\n/g, '');
  const totalChars = characterCount(singleLineText);
  const lines = text.split(/\r?\n/);
  const cpl = lines.reduce((max, line) => Math.max(max, characterCount(line)), 0);
  const cps = durationMs > 0 ? Math.round((totalChars / durationSec) * 10) / 10 : 0;
  const gapMs = nextCue ? nextCue.start - cue.end : null;

  return {
    durationMs,
    durationLabel: `${durationSec.toFixed(2)}s`,
    cps,
    cpsLabel: durationMs > 0 ? cps.toFixed(1) : '—',
    cpsWarning: cps > CPS_WARNING_THRESHOLD,
    cpl,
    cplLimit: layout.maxCharacters,
    cplLabel: `${cpl}`,
    cplWarning: text.trim().length > 0 && !captionFits(text.trim(), layout),
    gapMs,
    gapLabel: gapMs === null
      ? '—'
      : Math.abs(gapMs) >= 1000
        ? `${(gapMs / 1000).toFixed(2)}s`
        : `${Math.round(gapMs)}ms`,
    gapWarning: gapMs !== null && gapMs < 0
  };
}

export function formatCuesAsSrtBlocks(selectedCues) {
  return (selectedCues ?? [])
    .map((cue, idx) => `${cue.index ?? (idx + 1)}\n${msToTimestamp(cue.start)} --> ${msToTimestamp(cue.end)}\n${cue.text}`)
    .join('\n\n');
}

export function formatCuesAsPlainText(selectedCues) {
  return (selectedCues ?? []).map((cue) => String(cue.text ?? '')).join('\n');
}

export function isContiguousSelection(cues, selectedIds) {
  const idSet = selectedIds instanceof Set ? selectedIds : new Set(selectedIds);
  if (idSet.size < 2) return false;
  const indices = [];
  for (let i = 0; i < cues.length; i += 1) {
    if (idSet.has(cues[i].id)) indices.push(i);
  }
  if (indices.length !== idSet.size) return false;
  for (let i = 1; i < indices.length; i += 1) {
    if (indices[i] !== indices[i - 1] + 1) return false;
  }
  return true;
}

export function emptyCueIndex(cues) {
  const idx = cues.findIndex((cue) => !String(cue.text ?? '').trim());
  return idx >= 0 ? idx + 1 : 0;
}

export function splitTokenCount(text) {
  return splitCaptionTokens(text).length;
}
