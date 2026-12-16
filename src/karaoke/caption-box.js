const PADDING_REFERENCE_FONT_SIZE = 72;

// Word bounds use the left-aligned text origin and middle baseline.
export function captionBox(positions, metrics, style, scale = 1, wordIndex) {
  const isPill = wordIndex !== undefined;
  const first = isPill ? wordIndex : 0;
  const last = isPill ? wordIndex + 1 : positions.length;
  const glyphHeight = metrics?.glyphHeight ?? style.fontSize * 0.78;
  const centerY = metrics?.opticalOffsetY ?? -style.fontSize * 0.05;
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (let i = first; i < last; i += 1) {
    const { x, w } = positions[i];
    const ink = metrics?.inkBounds?.[i];
    left = Math.min(left, x + (ink?.[0] ?? 0) * scale);
    right = Math.max(right, ink ? x + ink[2] * scale : x + w);
    top = Math.min(top, (ink?.[1] ?? centerY - glyphHeight / 2) * scale);
    bottom = Math.max(bottom, (ink?.[3] ?? centerY + glyphHeight / 2) * scale);
  }

  const paddingScale = style.fontSize / PADDING_REFERENCE_FONT_SIZE * scale;
  const outline = style.outlineWidth * scale;
  const padX = (isPill ? style.boxPaddingX : style.textBgPadding) * paddingScale + outline;
  const padY = (isPill ? style.boxPaddingY : style.textBgPadding) * paddingScale + outline;
  const offsetX = isPill ? style.boxOffsetX * scale : 0;
  const offsetY = isPill ? style.boxOffsetY * scale : 0;

  return {
    x: left - padX + offsetX,
    y: top - padY + offsetY,
    width: right - left + padX * 2,
    height: bottom - top + padY * 2,
    radius: (isPill ? style.boxRadius : style.textBgRadius) * paddingScale
  };
}
