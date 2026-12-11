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
    return { ...cue, end };
  });
}

export function captionTimingError(cues) {
  for (const [index, cue] of cues.entries()) {
    if (cue.end <= cue.start) return `Caption ${index + 1} must end after it starts.`;
    if (index > 0 && cue.start < cues[index - 1].end) return `Caption ${index + 1} overlaps caption ${index}.`;
  }
}
