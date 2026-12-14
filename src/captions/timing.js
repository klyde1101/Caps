export function optimizeCueTiming(cues, options = {}) {
  const { minDurationMs = 100, bridgeGapMs = 80 } = options;
  return cues.map((cue, index) => {
    const next = cues[index + 1];
    let end = Math.max(cue.end, cue.start + minDurationMs);
    if (next) {
      const gap = next.start - end;
      if (gap >= 0 && gap <= bridgeGapMs) end = next.start;
      end = Math.min(end, next.start);
    }
    if (end <= cue.start) throw new Error(`Cannot create positive duration for cue ${index + 1}`);
    if (!Array.isArray(cue.words) || !cue.words.length) return { ...cue, end };
    const words = cue.words.map((word, wordIndex) => {
      const start = Math.max(cue.start, Math.min(end - 1, word.start));
      let wordEnd = Math.max(start + 1, Math.min(end, word.end));
      if (wordIndex === cue.words.length - 1 && wordEnd > end) wordEnd = end;
      return { text: word.text, start, end: wordEnd };
    });
    return { ...cue, end, words };
  });
}

export function captionTimingError(cues) {
  for (const [index, cue] of cues.entries()) {
    if (cue.end <= cue.start) return `Caption ${index + 1} must end after it starts.`;
    if (index > 0 && cue.start < cues[index - 1].end) return `Caption ${index + 1} overlaps caption ${index}.`;
  }
}
