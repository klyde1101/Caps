// Browser-safe word-level timing helpers for karaoke captions.
// Preserves aligned WhisperX word timestamps across user edits and falls back
// gracefully when a cue has no aligned word timeline.

export function splitCaptionTokens(text) {
  return String(text ?? '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

export function distributeWordsAcrossCue(text, start, end) {
  const tokens = splitCaptionTokens(text);
  if (!tokens.length) return [];
  const safeStart = Math.max(0, Math.round(start));
  const safeEnd = Math.max(safeStart + tokens.length, Math.round(end));
  const totalDuration = safeEnd - safeStart;
  const weights = tokens.map((token) => Math.max(1, token.replace(/[^a-z0-9]/gi, '').length || token.length));
  const weightSum = weights.reduce((sum, value) => sum + value, 0);

  const words = [];
  let cursor = safeStart;
  for (let i = 0; i < tokens.length; i += 1) {
    const remaining = tokens.length - i - 1;
    const isLast = i === tokens.length - 1;
    const rawEnd = isLast
      ? safeEnd
      : Math.round(cursor + (totalDuration * weights[i]) / weightSum);
    const wordEnd = Math.max(cursor + 1, Math.min(safeEnd - remaining, rawEnd));
    words.push({ text: tokens[i], start: cursor, end: wordEnd });
    cursor = wordEnd;
  }
  return words;
}

function normalizeToken(token) {
  return String(token ?? '').toLowerCase().replace(/^[^a-z0-9]+|[^a-z0-9]+$/gi, '');
}

function scaleWordsToRange(words, oldStart, oldEnd, newStart, newEnd) {
  const safeStart = Math.max(0, Math.round(newStart));
  const safeEnd = Math.max(safeStart + Math.max(1, words.length), Math.round(newEnd));
  const oldSpan = Math.max(1, oldEnd - oldStart);
  const newSpan = safeEnd - safeStart;
  const scaled = [];
  let prevEnd = safeStart;
  for (let i = 0; i < words.length; i += 1) {
    const word = words[i];
    const relStart = (word.start - oldStart) / oldSpan;
    const relEnd = (word.end - oldStart) / oldSpan;
    const remaining = words.length - i - 1;
    const start = Math.max(prevEnd, Math.min(safeEnd - remaining - 1, Math.round(safeStart + relStart * newSpan)));
    const end = i === words.length - 1
      ? Math.max(start + 1, safeEnd)
      : Math.max(start + 1, Math.min(safeEnd - remaining, Math.round(safeStart + relEnd * newSpan)));
    scaled.push({ text: word.text, start, end });
    prevEnd = end;
  }
  return scaled;
}

export function ensureCueWords(cue) {
  if (Array.isArray(cue?.words) && cue.words.length) {
    return cue.words.map((word) => ({
      text: String(word.text),
      start: Math.round(word.start),
      end: Math.max(Math.round(word.start) + 1, Math.round(word.end))
    }));
  }
  return distributeWordsAcrossCue(cue?.text ?? '', cue?.start ?? 0, cue?.end ?? 100);
}

export function reconcileCueWords(cue, nextText = cue.text, nextStart = cue.start, nextEnd = cue.end) {
  const tokens = splitCaptionTokens(nextText);
  if (!tokens.length) return [];

  const hasExisting = Array.isArray(cue?.words) && cue.words.length > 0;
  if (!hasExisting) {
    return distributeWordsAcrossCue(nextText, nextStart, nextEnd);
  }

  const timingChanged = cue.start !== nextStart || cue.end !== nextEnd;
  const baseWords = timingChanged
    ? scaleWordsToRange(cue.words, cue.start, cue.end, nextStart, nextEnd)
    : cue.words.map((word) => ({ text: word.text, start: word.start, end: word.end }));

  // Same word count (e.g. typo fix, casing, punctuation): keep exact word timestamps 1-to-1.
  if (baseWords.length === tokens.length) {
    return baseWords.map((word, i) => ({
      text: tokens[i],
      start: word.start,
      end: word.end
    }));
  }

  // Word count changed: preserve matching prefix and suffix timestamps, distribute middle.
  let prefix = 0;
  while (
    prefix < baseWords.length
    && prefix < tokens.length
    && normalizeToken(baseWords[prefix].text) === normalizeToken(tokens[prefix])
  ) {
    prefix += 1;
  }

  let suffix = 0;
  while (
    suffix < baseWords.length - prefix
    && suffix < tokens.length - prefix
    && normalizeToken(baseWords[baseWords.length - 1 - suffix].text) === normalizeToken(tokens[tokens.length - 1 - suffix])
  ) {
    suffix += 1;
  }

  const head = baseWords.slice(0, prefix).map((word, i) => ({
    text: tokens[i],
    start: word.start,
    end: word.end
  }));
  const tail = suffix > 0
    ? baseWords.slice(baseWords.length - suffix).map((word, i) => ({
      text: tokens[tokens.length - suffix + i],
      start: word.start,
      end: word.end
    }))
    : [];

  const middleTokens = tokens.slice(prefix, tokens.length - suffix);
  if (!middleTokens.length) {
    return [...head, ...tail];
  }

  const middleStart = head.length ? head.at(-1).end : nextStart;
  const middleEnd = tail.length ? tail[0].start : nextEnd;
  const middle = middleEnd > middleStart
    ? distributeWordsAcrossCue(middleTokens.join(' '), middleStart, middleEnd)
    : distributeWordsAcrossCue(middleTokens.join(' '), middleStart, middleStart + middleTokens.length);

  return [...head, ...middle, ...tail];
}
