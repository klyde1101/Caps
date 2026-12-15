// Live Canvas 2D karaoke preview renderer for the Review screen.
// Supports all 5 Kapwing-style animations, Premiere Pro text formatting
// (PC fonts, Bold/Italic/Underline, tracking, alignment, X/Y position,
// text background plate, shadow color/opacity), Over-Video vs Export-Background
// preview, and exact DirectWrite word-width measurement for MP4 export.

import { ensureCueWords } from '../../captions/word-timing.js';
import { karaokeResolution, normalizeKaraokeStyle } from '../../karaoke/templates.js';

function displayText(text, uppercase) {
  const raw = String(text ?? '').trim();
  return uppercase ? raw.toUpperCase() : raw;
}

function buildFontString(style, sizePx) {
  const slant = style.italic ? 'italic ' : '';
  const weight = style.bold ? '700' : '400';
  return `${slant}${weight} ${sizePx.toFixed(2)}px "${style.fontFamily}", sans-serif`;
}

// libass sizes ASS Fontsize to the font's GDI line box (ascent + descent),
// whereas CSS/Canvas 2D sizes to the em-square (~15-25% larger). Measuring the
// font's actual bounding box aligns preview and exported MP4 sizes 1:1.
function resolveCanvasFontSize(ctx, style) {
  ctx.font = buildFontString(style, style.fontSize);
  const metrics = ctx.measureText('Hg');
  const lineBox = (metrics.fontBoundingBoxAscent ?? 0) + (metrics.fontBoundingBoxDescent ?? 0);
  if (Number.isFinite(lineBox) && lineBox > 4) {
    return (style.fontSize * style.fontSize) / lineBox;
  }
  return style.fontSize * 0.85;
}

function applyLetterSpacing(ctx, style) {
  if ('letterSpacing' in ctx) {
    ctx.letterSpacing = `${style.letterSpacing || 0}px`;
  }
}

function hexToRgba(hex, opacityPercent) {
  const clean = String(hex ?? '#000000').trim().replace(/^#/, '');
  const r = parseInt(clean.slice(0, 2), 16) || 0;
  const g = parseInt(clean.slice(2, 4), 16) || 0;
  const b = parseInt(clean.slice(4, 6), 16) || 0;
  const a = Math.max(0, Math.min(1, (opacityPercent ?? 100) / 100));
  return `rgba(${r}, ${g}, ${b}, ${a})`;
}

function findActiveCue(cues, timeMs) {
  if (!cues?.length) return null;
  let low = 0;
  let high = cues.length - 1;
  let found = -1;
  while (low <= high) {
    const mid = (low + high) >>> 1;
    if (cues[mid].start <= timeMs) {
      found = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  const cue = cues[found];
  return cue && timeMs < cue.end ? cue : null;
}

function findActiveWordIndex(words, timeMs) {
  let active = 0;
  for (let i = 0; i < words.length; i += 1) {
    if (timeMs >= words[i].start) active = i;
    else break;
  }
  return active;
}

function drawRoundedRect(ctx, x, y, w, h, r) {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  if (typeof ctx.roundRect === 'function') {
    ctx.roundRect(x, y, w, h, radius);
  } else {
    ctx.moveTo(x + radius, y);
    ctx.lineTo(x + w - radius, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
    ctx.lineTo(x + w, y + h - radius);
    ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
    ctx.lineTo(x + radius, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
    ctx.lineTo(x, y + radius);
    ctx.quadraticCurveTo(x, y, x + radius, y);
  }
  ctx.closePath();
}

function drawStyledWord(ctx, label, x, y, wordWidth, fillColor, style, canvasFontSize = style.fontSize) {
  ctx.save();
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  if (style.shadowDepth > 0 && style.shadowOpacity > 0) {
    ctx.shadowColor = hexToRgba(style.shadowColor, style.shadowOpacity);
    ctx.shadowOffsetX = style.shadowDepth;
    ctx.shadowOffsetY = style.shadowDepth;
    ctx.shadowBlur = 0;
  }
  if (style.outlineWidth > 0) {
    ctx.lineJoin = 'round';
    ctx.miterLimit = 2;
    ctx.lineWidth = style.outlineWidth * 2;
    ctx.strokeStyle = style.outlineColor;
    ctx.strokeText(label, x, y);
    ctx.shadowColor = 'transparent';
  }
  ctx.fillStyle = fillColor;
  ctx.fillText(label, x, y);
  ctx.shadowColor = 'transparent';

  if (style.underline) {
    const thickness = Math.max(2, Math.round(canvasFontSize * 0.065));
    const underlineY = y + canvasFontSize * 0.44;
    if (style.outlineWidth > 0) {
      ctx.fillStyle = style.outlineColor;
      ctx.fillRect(
        x - style.outlineWidth * 0.5,
        underlineY - style.outlineWidth * 0.5,
        wordWidth + style.outlineWidth,
        thickness + style.outlineWidth
      );
    }
    ctx.fillStyle = fillColor;
    ctx.fillRect(x, underlineY, wordWidth, thickness);
  }
  ctx.restore();
}

function measureOpticalVerticalBounds(ctx, labels, fontSize) {
  ctx.save();
  ctx.textBaseline = 'middle';
  let maxAscent = 0;
  let maxDescent = 0;
  for (const label of labels) {
    const m = ctx.measureText(label);
    if (Number.isFinite(m.actualBoundingBoxAscent) && m.actualBoundingBoxAscent > maxAscent) {
      maxAscent = m.actualBoundingBoxAscent;
    }
    if (Number.isFinite(m.actualBoundingBoxDescent) && m.actualBoundingBoxDescent > maxDescent) {
      maxDescent = m.actualBoundingBoxDescent;
    }
  }
  ctx.restore();
  if (maxAscent + maxDescent > 4) {
    return {
      glyphHeight: maxAscent + maxDescent,
      opticalCenterY: (maxDescent - maxAscent) / 2
    };
  }
  return {
    glyphHeight: fontSize * 0.78,
    opticalCenterY: -fontSize * 0.05
  };
}

export function measureCueWordMetrics(cues, rawStyle) {
  const style = normalizeKaraokeStyle(rawStyle);
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) return [];
  const canvasFontSize = resolveCanvasFontSize(ctx, style);
  ctx.font = buildFontString(style, canvasFontSize);
  applyLetterSpacing(ctx, style);
  const spaceWidth = ctx.measureText(' ').width;
  return (cues ?? []).map((cue) => {
    const words = ensureCueWords(cue);
    const labels = words.map((word) => displayText(word.text, style.uppercase));
    const { glyphHeight, opticalCenterY } = measureOpticalVerticalBounds(ctx, labels, canvasFontSize);
    return {
      spaceWidth,
      glyphHeight,
      opticalOffsetY: opticalCenterY,
      widths: labels.map((label) => ctx.measureText(label).width)
    };
  });
}

const frameMetricsCache = new WeakMap();

export function renderKaraokeFrame(ctx, { cues, style: rawStyle, orientation = '9:16', timeMs = 0, backdrop = 'video' }) {
  const style = normalizeKaraokeStyle(rawStyle);
  const { width, height } = karaokeResolution(orientation);
  if (ctx.canvas.width !== width || ctx.canvas.height !== height) {
    ctx.canvas.width = width;
    ctx.canvas.height = height;
  }

  ctx.clearRect(0, 0, width, height);
  if (backdrop === 'background') {
    ctx.fillStyle = style.backgroundColor;
    ctx.fillRect(0, 0, width, height);
  }

  const cue = findActiveCue(cues, timeMs);
  if (!cue) return;
  const words = ensureCueWords(cue);
  if (!words.length) return;

  ctx.save();
  const canvasFontSize = resolveCanvasFontSize(ctx, style);
  const fontString = buildFontString(style, canvasFontSize);
  ctx.font = fontString;
  applyLetterSpacing(ctx, style);
  const metricsKey = `${fontString}|${style.letterSpacing}|${style.uppercase ? 1 : 0}|${cue.text}`;
  const cached = frameMetricsCache.get(ctx);
  let labels, spaceW, widths, totalW;
  if (cached && cached.cue === cue && cached.key === metricsKey && cached.wordCount === words.length) {
    ({ labels, spaceW, widths, totalW } = cached);
  } else {
    labels = words.map((word) => displayText(word.text, style.uppercase));
    spaceW = ctx.measureText(' ').width;
    widths = labels.map((label) => ctx.measureText(label).width);
    totalW = widths.reduce((sum, w) => sum + w, 0) + spaceW * Math.max(0, words.length - 1);
    frameMetricsCache.set(ctx, { cue, key: metricsKey, wordCount: words.length, labels, spaceW, widths, totalW });
  }

  const anchorX = (width * style.positionX) / 100;
  const anchorY = (height * style.positionY) / 100;
  const maxSafeWidth = width * 0.88;
  const fitScale = totalW > maxSafeWidth ? maxSafeWidth / totalW : 1;

  ctx.translate(anchorX, anchorY);
  if (fitScale < 1) ctx.scale(fitScale, fitScale);

  const startX = style.align === 'left'
    ? 0
    : style.align === 'right'
      ? -totalW
      : -totalW / 2;

  const positions = [];
  let cursor = startX;
  for (let i = 0; i < words.length; i += 1) {
    positions.push({ x: cursor, w: widths[i] });
    cursor += widths[i] + spaceW;
  }

  const { glyphHeight, opticalCenterY } = measureOpticalVerticalBounds(ctx, labels, canvasFontSize);

  // Layer 0: Premiere-style Text Background Plate behind the entire caption line
  if (style.textBgEnabled && style.textBgOpacity > 0) {
    const padX = style.textBgPadding;
    const padY = style.textBgPadding * 0.72;
    const boxH = glyphHeight + padY * 2;
    ctx.save();
    ctx.fillStyle = hexToRgba(style.textBgColor, style.textBgOpacity);
    drawRoundedRect(ctx, startX - padX, opticalCenterY - boxH / 2, totalW + padX * 2, boxH, style.textBgRadius);
    ctx.fill();
    ctx.restore();
  }

  const activeIndex = findActiveWordIndex(words, timeMs);

  if (style.animation === 'highlight-box') {
    const activeBox = positions[activeIndex];
    const padX = style.boxPaddingX ?? style.fontSize * 0.24;
    const padY = style.boxPaddingY ?? style.fontSize * 0.16;
    const pillH = glyphHeight + padY * 2;
    const pillR = style.boxRadius ?? style.fontSize * 0.24;
    const offsetX = style.boxOffsetX ?? 0;
    const offsetY = style.boxOffsetY ?? 0;
    if ((style.boxOpacity ?? 100) > 0) {
      ctx.save();
      ctx.fillStyle = hexToRgba(style.boxColor, style.boxOpacity ?? 100);
      drawRoundedRect(
        ctx,
        activeBox.x - padX + offsetX,
        opticalCenterY - pillH / 2 + offsetY,
        activeBox.w + padX * 2,
        pillH,
        pillR
      );
      ctx.fill();
      ctx.restore();
    }

    for (let i = 0; i < words.length; i += 1) {
      const color = i === activeIndex ? style.highlightColor : style.baseColor;
      drawStyledWord(ctx, labels[i], positions[i].x, 0, positions[i].w, color, style, canvasFontSize);
    }
  } else if (style.animation === 'karaoke-fill') {
    for (let i = 0; i < words.length; i += 1) {
      const word = words[i];
      const pos = positions[i];
      if (timeMs >= word.end) {
        drawStyledWord(ctx, labels[i], pos.x, 0, pos.w, style.highlightColor, style, canvasFontSize);
      } else if (timeMs <= word.start) {
        drawStyledWord(ctx, labels[i], pos.x, 0, pos.w, style.baseColor, style, canvasFontSize);
      } else {
        const progress = Math.max(0, Math.min(1, (timeMs - word.start) / Math.max(1, word.end - word.start)));
        drawStyledWord(ctx, labels[i], pos.x, 0, pos.w, style.baseColor, style, canvasFontSize);
        ctx.save();
        ctx.beginPath();
        ctx.rect(pos.x - style.outlineWidth - 2, -canvasFontSize, (pos.w + style.outlineWidth + 4) * progress, canvasFontSize * 2);
        ctx.clip();
        drawStyledWord(ctx, labels[i], pos.x, 0, pos.w, style.highlightColor, style, canvasFontSize);
        ctx.restore();
      }
    }
  } else if (style.animation === 'pop-bounce') {
    for (let i = 0; i < words.length; i += 1) {
      const pos = positions[i];
      if (i !== activeIndex) {
        drawStyledWord(ctx, labels[i], pos.x, 0, pos.w, style.baseColor, style, canvasFontSize);
      } else {
        const elapsed = Math.max(0, timeMs - words[i].start);
        const t = Math.min(1, elapsed / 110);
        const peak = (style.popScale ?? 120) / 100;
        const settle = 1 + (peak - 1) * 0.3;
        const scale = peak - (peak - settle) * t;
        ctx.save();
        ctx.translate(pos.x + pos.w / 2, 0);
        ctx.scale(scale, scale);
        drawStyledWord(ctx, labels[i], -pos.w / 2, 0, pos.w, style.highlightColor, style, canvasFontSize);
        ctx.restore();
      }
    }
  } else if (style.animation === 'word-reveal') {
    for (let i = 0; i <= activeIndex && i < words.length; i += 1) {
      const pos = positions[i];
      const isCurrent = i === activeIndex;
      const alpha = isCurrent ? Math.min(1, Math.max(0.15, (timeMs - words[i].start) / 65)) : 1;
      ctx.save();
      ctx.globalAlpha = alpha;
      drawStyledWord(ctx, labels[i], pos.x, 0, pos.w, isCurrent ? style.highlightColor : style.baseColor, style, canvasFontSize);
      ctx.restore();
    }
  } else {
    // word-highlight
    for (let i = 0; i < words.length; i += 1) {
      const color = i === activeIndex ? style.highlightColor : style.baseColor;
      drawStyledWord(ctx, labels[i], positions[i].x, 0, positions[i].w, color, style, canvasFontSize);
    }
  }

  ctx.restore();
}

export function createKaraokePreviewController({ canvas, video }) {
  const ctx = canvas?.getContext('2d');
  let state = {
    active: false,
    cues: [],
    style: normalizeKaraokeStyle(),
    orientation: '9:16',
    backdrop: 'video'
  };
  let rafId = 0;

  function readCurrentTimeMs() {
    if (video && Number.isFinite(video.duration) && video.duration > 0) {
      return (video.currentTime || 0) * 1000;
    }
    const virtualSec = Number(video?.dataset?.virtualTime);
    if (Number.isFinite(virtualSec) && virtualSec >= 0) return virtualSec * 1000;
    return state.cues?.[0]?.start ?? 0;
  }

  function drawNow() {
    if (!ctx || !state.active) return;
    const timeMs = readCurrentTimeMs();
    renderKaraokeFrame(ctx, {
      cues: state.cues,
      style: state.style,
      orientation: state.orientation,
      timeMs,
      backdrop: state.backdrop
    });
  }

  function tick() {
    if (!state.active || !video || video.paused || video.ended) {
      rafId = 0;
      return;
    }
    drawNow();
    rafId = requestAnimationFrame(tick);
  }

  function startLoop() {
    if (!state.active || rafId) return;
    rafId = requestAnimationFrame(tick);
  }

  function stopLoop() {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
  }

  video?.addEventListener('play', () => { drawNow(); startLoop(); });
  video?.addEventListener('pause', () => { stopLoop(); drawNow(); });
  video?.addEventListener('ended', () => { stopLoop(); drawNow(); });
  video?.addEventListener('seeked', drawNow);
  video?.addEventListener('timeupdate', () => { if (!rafId) drawNow(); });
  video?.addEventListener('caps-virtual-time', drawNow);

  return {
    setActive(active) {
      state.active = Boolean(active);
      if (canvas) canvas.hidden = !state.active;
      if (state.active) {
        drawNow();
        if (video && !video.paused && !video.ended) startLoop();
      } else {
        stopLoop();
      }
    },
    update(patch) {
      state = { ...state, ...patch };
      if (state.active) drawNow();
    },
    render: drawNow,
    getState() { return state; }
  };
}
