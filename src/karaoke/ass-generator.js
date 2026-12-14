// Compiles word-timed caption cues + karaoke style into an ASS (Advanced SubStation Alpha)
// subtitle script rendered natively by FFmpeg's libass filter.

import { ensureCueWords } from '../captions/word-timing.js';
import { estimatedTextWidth } from '../captions/layout.js';
import { karaokeResolution, normalizeKaraokeStyle } from './templates.js';

export function hexToAssColor(hex, alpha = 0) {
  const clean = String(hex ?? '#FFFFFF').trim().replace(/^#/, '');
  const r = clean.slice(0, 2).toUpperCase();
  const g = clean.slice(2, 4).toUpperCase();
  const b = clean.slice(4, 6).toUpperCase();
  const a = Math.max(0, Math.min(255, Math.round(alpha))).toString(16).padStart(2, '0').toUpperCase();
  return `&H${a}${b}${g}${r}`;
}

export function hexToAssOverrideColor(hex) {
  const clean = String(hex ?? '#FFFFFF').trim().replace(/^#/, '');
  const r = clean.slice(0, 2).toUpperCase();
  const g = clean.slice(2, 4).toUpperCase();
  const b = clean.slice(4, 6).toUpperCase();
  return `&H${b}${g}${r}&`;
}

function opacityToAssAlphaTag(opacityPercent) {
  const alpha = Math.max(0, Math.min(255, Math.round((1 - opacityPercent / 100) * 255)));
  return `&H${alpha.toString(16).padStart(2, '0').toUpperCase()}&`;
}

export function msToAssTime(ms) {
  const totalCs = Math.max(0, Math.round(ms / 10));
  const cs = totalCs % 100;
  const totalSec = Math.floor(totalCs / 100);
  const sec = totalSec % 60;
  const totalMin = Math.floor(totalSec / 60);
  const min = totalMin % 60;
  const hrs = Math.floor(totalMin / 60);
  return `${hrs}:${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
}

export function escapeAssText(text) {
  return String(text ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/\{/g, '\\{')
    .replace(/\}/g, '\\}')
    .replace(/\r?\n/g, '\\N');
}

function displayWord(text, uppercase) {
  const raw = String(text ?? '').trim();
  return uppercase ? raw.toUpperCase() : raw;
}

function roundedRectAssPath(width, height, radius) {
  const w = Math.max(4, Math.round(width));
  const h = Math.max(4, Math.round(height));
  const r = Math.max(0, Math.min(Math.round(radius), Math.floor(w / 2), Math.floor(h / 2)));
  const k = Math.round(r * 0.55228475);
  return [
    `m ${r} 0`,
    `l ${w - r} 0`,
    `b ${w - r + k} 0 ${w} ${r - k} ${w} ${r}`,
    `l ${w} ${h - r}`,
    `b ${w} ${h - r + k} ${w - r + k} ${h} ${w - r} ${h}`,
    `l ${r} ${h}`,
    `b ${r - k} ${h} 0 ${h - r + k} 0 ${h - r}`,
    `l 0 ${r}`,
    `b 0 ${r - k} ${r - k} 0 ${r} 0`
  ].join(' ');
}

function fallbackWordWidths(words, style) {
  const extra = style.letterSpacing || 0;
  const spaceWidth = estimatedTextWidth(' ', style.fontSize) + extra;
  return {
    spaceWidth,
    widths: words.map((word) => {
      const text = displayWord(word.text, style.uppercase);
      return estimatedTextWidth(text, style.fontSize) + Math.max(0, text.length - 1) * extra;
    })
  };
}

function alignmentTag(align) {
  if (align === 'left') return 4;
  if (align === 'right') return 6;
  return 5;
}

function computeLineGeometry(words, style, posX, cueMetrics) {
  const metrics = cueMetrics && Array.isArray(cueMetrics.widths) && cueMetrics.widths.length === words.length
    ? cueMetrics
    : fallbackWordWidths(words, style);
  const spaceW = metrics.spaceWidth || style.fontSize * 0.28;
  const totalWidth = metrics.widths.reduce((sum, w) => sum + w, 0) + spaceW * Math.max(0, words.length - 1);
  const startX = style.align === 'left'
    ? posX
    : style.align === 'right'
      ? posX - totalWidth
      : posX - totalWidth / 2;

  const wordOffsets = [];
  let cursorX = startX;
  for (let i = 0; i < words.length; i += 1) {
    wordOffsets.push({ x: cursorX, w: metrics.widths[i] });
    cursorX += metrics.widths[i] + spaceW;
  }
  return { startX, totalWidth, wordOffsets };
}

function buildTextBackgroundEvent(cue, words, style, posX, posY, cueMetrics) {
  if (!style.textBgEnabled || style.textBgOpacity <= 0) return [];
  const { startX, totalWidth } = computeLineGeometry(words, style, posX, cueMetrics);
  const padX = style.textBgPadding;
  const padY = Math.round(style.textBgPadding * 0.72);
  const boxW = Math.round(totalWidth + padX * 2);
  const boxH = Math.round(style.fontSize * 1.12 + padY * 2);
  const boxX = Math.round(startX - padX);
  const boxY = Math.round(posY - boxH / 2);
  const bgAss = hexToAssOverrideColor(style.textBgColor);
  const bgAlpha = opacityToAssAlphaTag(style.textBgOpacity);
  const path = roundedRectAssPath(boxW, boxH, style.textBgRadius);
  return [
    `Dialogue: 0,${msToAssTime(cue.start)},${msToAssTime(cue.end)},KaraokeBox,,0,0,0,,{\\an7\\pos(${boxX},${boxY})\\bord0\\shad0\\1c${bgAss}\\1a${bgAlpha}\\p1}${path}{\\p0}`
  ];
}

function buildKaraokeFillEvents(cue, words, style, posX, posY, an) {
  const parts = [];
  let cursor = cue.start;
  for (let i = 0; i < words.length; i += 1) {
    const word = words[i];
    const gapCs = Math.max(0, Math.round((word.start - cursor) / 10));
    if (gapCs > 0) parts.push(`{\\k${gapCs}}`);
    const durCs = Math.max(1, Math.round((word.end - word.start) / 10));
    const label = escapeAssText(displayWord(word.text, style.uppercase));
    parts.push(`{\\kf${durCs}}${label}${i < words.length - 1 ? ' ' : ''}`);
    cursor = word.end;
  }
  return [
    `Dialogue: 2,${msToAssTime(cue.start)},${msToAssTime(cue.end)},Karaoke,,0,0,0,,{\\an${an}\\pos(${posX},${posY})}${parts.join('')}`
  ];
}

function buildWordSlices(cue, words) {
  const slices = [];
  for (let i = 0; i < words.length; i += 1) {
    const start = i === 0 ? cue.start : Math.max(cue.start, words[i].start);
    const nextStart = i < words.length - 1 ? words[i + 1].start : cue.end;
    const end = Math.min(cue.end, Math.max(start + 10, Math.max(words[i].end, nextStart)));
    if (end > start) {
      slices.push({ activeIndex: i, start, end });
    }
  }
  return slices;
}

function buildWordHighlightEvents(cue, words, style, posX, posY, an) {
  const baseAss = hexToAssOverrideColor(style.baseColor);
  const hiAss = hexToAssOverrideColor(style.highlightColor);
  const slices = buildWordSlices(cue, words);
  return slices.map(({ activeIndex, start, end }) => {
    const line = words.map((word, idx) => {
      const label = escapeAssText(displayWord(word.text, style.uppercase));
      return idx === activeIndex
        ? `{\\1c${hiAss}}${label}{\\1c${baseAss}}`
        : label;
    }).join(' ');
    return `Dialogue: 2,${msToAssTime(start)},${msToAssTime(end)},Karaoke,,0,0,0,,{\\an${an}\\pos(${posX},${posY})}${line}`;
  });
}

function buildPopBounceEvents(cue, words, style, posX, posY, an) {
  const baseAss = hexToAssOverrideColor(style.baseColor);
  const hiAss = hexToAssOverrideColor(style.highlightColor);
  const peak = style.popScale ?? 120;
  const settle = Math.max(100, Math.round(100 + (peak - 100) * 0.3));
  const slices = buildWordSlices(cue, words);
  return slices.map(({ activeIndex, start, end }) => {
    const line = words.map((word, idx) => {
      const label = escapeAssText(displayWord(word.text, style.uppercase));
      if (idx !== activeIndex) return label;
      return `{\\1c${hiAss}\\fscx${peak}\\fscy${peak}\\t(0,110,\\fscx${settle}\\fscy${settle})}${label}{\\1c${baseAss}\\fscx100\\fscy100}`;
    }).join(' ');
    return `Dialogue: 2,${msToAssTime(start)},${msToAssTime(end)},Karaoke,,0,0,0,,{\\an${an}\\pos(${posX},${posY})}${line}`;
  });
}

function buildWordRevealEvents(cue, words, style, posX, posY, an) {
  const baseAss = hexToAssOverrideColor(style.baseColor);
  const hiAss = hexToAssOverrideColor(style.highlightColor);
  const slices = buildWordSlices(cue, words);
  return slices.map(({ activeIndex, start, end }) => {
    const line = words.map((word, idx) => {
      const label = escapeAssText(displayWord(word.text, style.uppercase));
      if (idx < activeIndex) return `{\\1c${baseAss}\\alpha&H00&}${label}`;
      if (idx === activeIndex) return `{\\1c${hiAss}\\alpha&HFF&\\t(0,65,\\alpha&H00&)}${label}{\\1c${baseAss}}`;
      return `{\\alpha&HFF&}${label}`;
    }).join(' ');
    return `Dialogue: 2,${msToAssTime(start)},${msToAssTime(end)},Karaoke,,0,0,0,,{\\an${an}\\pos(${posX},${posY})}${line}`;
  });
}

function buildHighlightBoxEvents(cue, words, style, posX, posY, an, cueMetrics) {
  const baseAss = hexToAssOverrideColor(style.baseColor);
  const hiAss = hexToAssOverrideColor(style.highlightColor);
  const boxAss = hexToAssOverrideColor(style.boxColor);
  const boxAlpha = opacityToAssAlphaTag(style.boxOpacity ?? 100);
  const slices = buildWordSlices(cue, words);
  const { wordOffsets } = computeLineGeometry(words, style, posX, cueMetrics);

  const padX = style.boxPaddingX ?? Math.round(style.fontSize * 0.24);
  const padY = style.boxPaddingY ?? Math.round(style.fontSize * 0.16);
  const glyphH = Number.isFinite(cueMetrics?.glyphHeight) && cueMetrics.glyphHeight > 0
    ? cueMetrics.glyphHeight
    : style.fontSize * 0.78;
  const opticalCenterY = Number.isFinite(cueMetrics?.opticalOffsetY)
    ? cueMetrics.opticalOffsetY
    : -Math.round(style.fontSize * 0.05);
  const pillH = Math.round(glyphH + padY * 2);
  const pillRadius = style.boxRadius ?? Math.round(style.fontSize * 0.24);
  const offsetX = style.boxOffsetX ?? 0;
  const offsetY = style.boxOffsetY ?? 0;

  const events = [];
  for (const { activeIndex, start, end } of slices) {
    if ((style.boxOpacity ?? 100) > 0) {
      const activeBox = wordOffsets[activeIndex];
      const pillW = Math.round(activeBox.w + padX * 2);
      const pillX = Math.round(activeBox.x - padX + offsetX);
      const pillY = Math.round(posY + opticalCenterY - pillH / 2 + offsetY);
      const vectorPath = roundedRectAssPath(pillW, pillH, pillRadius);
      events.push(
        `Dialogue: 1,${msToAssTime(start)},${msToAssTime(end)},KaraokeBox,,0,0,0,,{\\an7\\pos(${pillX},${pillY})\\bord0\\shad0\\1c${boxAss}\\1a${boxAlpha}\\p1}${vectorPath}{\\p0}`
      );
    }

    const line = words.map((word, idx) => {
      const label = escapeAssText(displayWord(word.text, style.uppercase));
      return idx === activeIndex
        ? `{\\1c${hiAss}}${label}{\\1c${baseAss}}`
        : label;
    }).join(' ');
    events.push(
      `Dialogue: 2,${msToAssTime(start)},${msToAssTime(end)},Karaoke,,0,0,0,,{\\an${an}\\pos(${posX},${posY})}${line}`
    );
  }
  return events;
}

export function generateKaraokeAss(cues, rawStyle = {}, options = {}) {
  const style = normalizeKaraokeStyle(rawStyle);
  const { width, height } = options.width && options.height
    ? { width: options.width, height: options.height }
    : karaokeResolution(options.orientation ?? '9:16');

  const posX = Math.round((width * style.positionX) / 100);
  const posY = Math.round((height * style.positionY) / 100);
  const an = alignmentTag(style.align);
  const marginH = Math.round(width * 0.08);
  const boldFlag = style.bold ? -1 : 0;
  const italicFlag = style.italic ? -1 : 0;
  const underlineFlag = style.underline ? -1 : 0;

  // For karaoke-fill, libass sweeps PrimaryColour (highlight) over SecondaryColour (base).
  // For other animations, PrimaryColour is baseColor and active words override \1c.
  const primaryColor = style.animation === 'karaoke-fill'
    ? hexToAssColor(style.highlightColor)
    : hexToAssColor(style.baseColor);
  const secondaryColor = style.animation === 'karaoke-fill'
    ? hexToAssColor(style.baseColor)
    : hexToAssColor(style.highlightColor);
  const outlineColor = hexToAssColor(style.outlineColor);
  const shadowAlpha = style.shadowDepth > 0
    ? Math.round((1 - style.shadowOpacity / 100) * 255)
    : 255;
  const shadowColor = hexToAssColor(style.shadowColor, shadowAlpha);

  const lines = [
    '[Script Info]',
    'ScriptType: v4.00+',
    `PlayResX: ${width}`,
    `PlayResY: ${height}`,
    'ScaledBorderAndShadow: yes',
    'WrapStyle: 2',
    'YCbCr Matrix: TV.709',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: Karaoke,${style.fontFamily},${style.fontSize},${primaryColor},${secondaryColor},${outlineColor},${shadowColor},${boldFlag},${italicFlag},${underlineFlag},0,100,100,${style.letterSpacing},0,1,${style.outlineWidth},${style.shadowDepth},${an},${marginH},${marginH},0,1`,
    `Style: KaraokeBox,${style.fontFamily},${style.fontSize},${hexToAssColor(style.boxColor)},${hexToAssColor(style.boxColor)},&H00000000,&HFF000000,0,0,0,0,100,100,0,0,1,0,0,7,0,0,0,1`,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text'
  ];

  const wordMetricsByCue = Array.isArray(options.wordMetrics) ? options.wordMetrics : [];

  for (let index = 0; index < cues.length; index += 1) {
    const cue = cues[index];
    const words = ensureCueWords(cue);
    if (!words.length) continue;

    lines.push(...buildTextBackgroundEvent(cue, words, style, posX, posY, wordMetricsByCue[index]));

    let cueEvents;
    switch (style.animation) {
      case 'karaoke-fill':
        cueEvents = buildKaraokeFillEvents(cue, words, style, posX, posY, an);
        break;
      case 'word-highlight':
        cueEvents = buildWordHighlightEvents(cue, words, style, posX, posY, an);
        break;
      case 'pop-bounce':
        cueEvents = buildPopBounceEvents(cue, words, style, posX, posY, an);
        break;
      case 'word-reveal':
        cueEvents = buildWordRevealEvents(cue, words, style, posX, posY, an);
        break;
      case 'highlight-box':
        cueEvents = buildHighlightBoxEvents(cue, words, style, posX, posY, an, wordMetricsByCue[index]);
        break;
      default:
        cueEvents = buildKaraokeFillEvents(cue, words, style, posX, posY, an);
        break;
    }
    lines.push(...cueEvents);
  }

  return `${lines.join('\n')}\n`;
}
