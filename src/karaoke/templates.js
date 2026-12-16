// Browser-safe TikTok & Kapwing-inspired karaoke templates, animation definitions,
// background presets, and style validation/normalization.

export const KARAOKE_ANIMATIONS = Object.freeze([
  Object.freeze({ id: 'none', label: 'No animation', description: 'Shows the full caption in its base style' }),
  Object.freeze({ id: 'karaoke-fill', label: 'Karaoke Fill', description: 'Left-to-right color sweep across each word' }),
  Object.freeze({ id: 'word-highlight', label: 'Word Highlight', description: 'Active spoken word switches color' }),
  Object.freeze({ id: 'pop-bounce', label: 'Pop / Bounce', description: 'Active word scales up with highlight color' }),
  Object.freeze({ id: 'highlight-box', label: 'Highlight Pill', description: 'Colored rounded pill jumps behind active word' }),
  Object.freeze({ id: 'word-reveal', label: 'Word Reveal', description: 'Words appear progressively as spoken' })
]);

export const KARAOKE_ANIMATION_IDS = Object.freeze(KARAOKE_ANIMATIONS.map((item) => item.id));

export const KARAOKE_BACKGROUNDS = Object.freeze([
  Object.freeze({ id: 'green-screen', label: 'Green Screen', color: '#00FF00' }),
  Object.freeze({ id: 'blue-screen', label: 'Blue Screen', color: '#0000FF' }),
  Object.freeze({ id: 'black', label: 'Black', color: '#000000' }),
  Object.freeze({ id: 'white', label: 'White', color: '#FFFFFF' }),
  Object.freeze({ id: 'magenta-key', label: 'Magenta', color: '#FF00FF' }),
  Object.freeze({ id: 'slate', label: 'Dark Slate', color: '#111827' })
]);

export const KARAOKE_FONTS = Object.freeze([
  'Arial Black',
  'Impact',
  'Bahnschrift',
  'Segoe UI',
  'Trebuchet MS',
  'Verdana',
  'Franklin Gothic Heavy',
  'Montserrat',
  'Proxima Nova',
  'Georgia',
  'Consolas'
]);

export const KARAOKE_RESOLUTIONS = Object.freeze({
  '9:16': Object.freeze({ width: 1080, height: 1920 }),
  '4:5': Object.freeze({ width: 1080, height: 1350 }),
  '16:9': Object.freeze({ width: 1920, height: 1080 })
});

export const KARAOKE_FPS_OPTIONS = Object.freeze([30, 60]);
export const KARAOKE_ALIGNMENTS = Object.freeze(['left', 'center', 'right']);

// Most-used TikTok / Reels / Shorts caption templates (all fully adjustable).
export const KARAOKE_TEMPLATES = Object.freeze([
  Object.freeze({
    id: 'hormozi-viral',
    name: 'Hormozi Viral',
    sample: ['MAKE IT', 'VIRAL'],
    animation: 'pop-bounce',
    fontFamily: 'Impact',
    fontSize: 86,
    bold: true,
    italic: false,
    underline: false,
    uppercase: true,
    letterSpacing: 1,
    align: 'center',
    baseColor: '#FFFFFF',
    highlightColor: '#39FF14',
    boxColor: '#16A34A',
    outlineColor: '#000000',
    outlineWidth: 7,
    shadowDepth: 4,
    shadowColor: '#000000',
    shadowOpacity: 80,
    textBgEnabled: false,
    textBgColor: '#000000',
    textBgOpacity: 70,
    textBgPadding: 18,
    textBgRadius: 12,
    positionX: 50,
    positionY: 74
  }),
  Object.freeze({
    id: 'mrbeast-bold',
    name: 'MrBeast Bold',
    sample: ['WAIT FOR', 'THIS'],
    animation: 'pop-bounce',
    fontFamily: 'Arial Black',
    fontSize: 82,
    bold: true,
    italic: false,
    underline: false,
    uppercase: true,
    letterSpacing: 0,
    align: 'center',
    baseColor: '#FFFFFF',
    highlightColor: '#FFE135',
    boxColor: '#EAB308',
    outlineColor: '#000000',
    outlineWidth: 8,
    shadowDepth: 5,
    shadowColor: '#000000',
    shadowOpacity: 85,
    textBgEnabled: false,
    textBgColor: '#000000',
    textBgOpacity: 70,
    textBgPadding: 18,
    textBgRadius: 12,
    positionX: 50,
    positionY: 74
  }),
  Object.freeze({
    id: 'tiktok-classic',
    name: 'TikTok Classic',
    sample: ['Watch till', 'the end'],
    animation: 'word-highlight',
    fontFamily: 'Segoe UI',
    fontSize: 66,
    bold: true,
    italic: false,
    underline: false,
    uppercase: false,
    letterSpacing: 0,
    align: 'center',
    baseColor: '#FFFFFF',
    highlightColor: '#FFE135',
    boxColor: '#111827',
    outlineColor: '#000000',
    outlineWidth: 2,
    shadowDepth: 0,
    shadowColor: '#000000',
    shadowOpacity: 60,
    textBgEnabled: true,
    textBgColor: '#000000',
    textBgOpacity: 75,
    textBgPadding: 20,
    textBgRadius: 14,
    positionX: 50,
    positionY: 78
  }),
  Object.freeze({
    id: 'capcut-pill',
    name: 'CapCut Purple Pill',
    sample: ['STOP', 'SCROLLING'],
    animation: 'highlight-box',
    fontFamily: 'Arial Black',
    fontSize: 68,
    bold: true,
    italic: false,
    underline: false,
    uppercase: true,
    letterSpacing: 0,
    align: 'center',
    baseColor: '#FFFFFF',
    highlightColor: '#FFFFFF',
    boxColor: '#7C3AED',
    outlineColor: '#000000',
    outlineWidth: 4,
    shadowDepth: 2,
    shadowColor: '#000000',
    shadowOpacity: 65,
    textBgEnabled: false,
    textBgColor: '#000000',
    textBgOpacity: 70,
    textBgPadding: 18,
    textBgRadius: 12,
    positionX: 50,
    positionY: 76
  }),
  Object.freeze({
    id: 'capcut-yellow-box',
    name: 'CapCut Yellow Box',
    sample: ['BIG', 'SECRET'],
    animation: 'highlight-box',
    fontFamily: 'Franklin Gothic Heavy',
    fontSize: 70,
    bold: true,
    italic: false,
    underline: false,
    uppercase: true,
    letterSpacing: 0,
    align: 'center',
    baseColor: '#FFFFFF',
    highlightColor: '#111827',
    boxColor: '#FACC15',
    outlineColor: '#000000',
    outlineWidth: 4,
    shadowDepth: 2,
    shadowColor: '#000000',
    shadowOpacity: 60,
    textBgEnabled: false,
    textBgColor: '#000000',
    textBgOpacity: 70,
    textBgPadding: 18,
    textBgRadius: 12,
    positionX: 50,
    positionY: 76
  }),
  Object.freeze({
    id: 'red-alert-hook',
    name: 'Red Alert Hook',
    sample: ['DO NOT', 'SKIP'],
    animation: 'highlight-box',
    fontFamily: 'Impact',
    fontSize: 74,
    bold: true,
    italic: false,
    underline: false,
    uppercase: true,
    letterSpacing: 1,
    align: 'center',
    baseColor: '#FFFFFF',
    highlightColor: '#FFFFFF',
    boxColor: '#EF4444',
    outlineColor: '#000000',
    outlineWidth: 5,
    shadowDepth: 3,
    shadowColor: '#000000',
    shadowOpacity: 70,
    textBgEnabled: false,
    textBgColor: '#000000',
    textBgOpacity: 70,
    textBgPadding: 18,
    textBgRadius: 12,
    positionX: 50,
    positionY: 75
  }),
  Object.freeze({
    id: 'ali-clean',
    name: 'Ali Clean Card',
    sample: ['Here is', 'why'],
    animation: 'word-highlight',
    fontFamily: 'Segoe UI',
    fontSize: 64,
    bold: true,
    italic: false,
    underline: false,
    uppercase: false,
    letterSpacing: 0,
    align: 'center',
    baseColor: '#F8FAFC',
    highlightColor: '#FBBF24',
    boxColor: '#1E293B',
    outlineColor: '#000000',
    outlineWidth: 0,
    shadowDepth: 2,
    shadowColor: '#000000',
    shadowOpacity: 40,
    textBgEnabled: true,
    textBgColor: '#111827',
    textBgOpacity: 82,
    textBgPadding: 22,
    textBgRadius: 18,
    positionX: 50,
    positionY: 80
  }),
  Object.freeze({
    id: 'podcast-cyan',
    name: 'Podcast Cyan',
    sample: ['Real talk', 'today'],
    animation: 'word-highlight',
    fontFamily: 'Bahnschrift',
    fontSize: 74,
    bold: true,
    italic: false,
    underline: false,
    uppercase: false,
    letterSpacing: 0,
    align: 'center',
    baseColor: '#F1F5F9',
    highlightColor: '#38BDF8',
    boxColor: '#0284C7',
    outlineColor: '#09090B',
    outlineWidth: 5,
    shadowDepth: 3,
    shadowColor: '#000000',
    shadowOpacity: 65,
    textBgEnabled: false,
    textBgColor: '#000000',
    textBgOpacity: 70,
    textBgPadding: 18,
    textBgRadius: 12,
    positionX: 50,
    positionY: 78
  }),
  Object.freeze({
    id: 'tiktok-karaoke',
    name: 'TikTok Karaoke',
    sample: ['Sing', 'along'],
    animation: 'karaoke-fill',
    fontFamily: 'Arial Black',
    fontSize: 72,
    bold: true,
    italic: false,
    underline: false,
    uppercase: false,
    letterSpacing: 0,
    align: 'center',
    baseColor: '#FFFFFF',
    highlightColor: '#FFE135',
    boxColor: '#7C3AED',
    outlineColor: '#000000',
    outlineWidth: 6,
    shadowDepth: 3,
    shadowColor: '#000000',
    shadowOpacity: 65,
    textBgEnabled: false,
    textBgColor: '#000000',
    textBgOpacity: 70,
    textBgPadding: 18,
    textBgRadius: 12,
    positionX: 50,
    positionY: 78
  }),
  Object.freeze({
    id: 'iman-minimal',
    name: 'Iman Minimal',
    sample: ['stay', 'focused'],
    animation: 'word-reveal',
    fontFamily: 'Segoe UI',
    fontSize: 64,
    bold: true,
    italic: true,
    underline: false,
    uppercase: false,
    letterSpacing: 1,
    align: 'center',
    baseColor: '#F8FAFC',
    highlightColor: '#FFFFFF',
    boxColor: '#000000',
    outlineColor: '#000000',
    outlineWidth: 2,
    shadowDepth: 4,
    shadowColor: '#000000',
    shadowOpacity: 75,
    textBgEnabled: false,
    textBgColor: '#000000',
    textBgOpacity: 70,
    textBgPadding: 18,
    textBgRadius: 12,
    positionX: 50,
    positionY: 78
  }),
  Object.freeze({
    id: 'neon-pink-pop',
    name: 'Neon Pink Pop',
    sample: ['SO', 'CLEAN'],
    animation: 'pop-bounce',
    fontFamily: 'Bahnschrift',
    fontSize: 78,
    bold: true,
    italic: false,
    underline: false,
    uppercase: true,
    letterSpacing: 1,
    align: 'center',
    baseColor: '#FFFFFF',
    highlightColor: '#FF2E93',
    boxColor: '#DB2777',
    outlineColor: '#0F172A',
    outlineWidth: 6,
    shadowDepth: 4,
    shadowColor: '#000000',
    shadowOpacity: 75,
    textBgEnabled: false,
    textBgColor: '#000000',
    textBgOpacity: 70,
    textBgPadding: 18,
    textBgRadius: 12,
    positionX: 50,
    positionY: 75
  }),
  Object.freeze({
    id: 'sunset-sweep',
    name: 'Sunset Sweep',
    sample: ['Golden', 'hour'],
    animation: 'karaoke-fill',
    fontFamily: 'Trebuchet MS',
    fontSize: 74,
    bold: true,
    italic: false,
    underline: false,
    uppercase: false,
    letterSpacing: 0,
    align: 'center',
    baseColor: '#FFF7ED',
    highlightColor: '#FF6B35',
    boxColor: '#EA580C',
    outlineColor: '#1C1917',
    outlineWidth: 5,
    shadowDepth: 3,
    shadowColor: '#000000',
    shadowOpacity: 65,
    textBgEnabled: false,
    textBgColor: '#000000',
    textBgOpacity: 70,
    textBgPadding: 18,
    textBgRadius: 12,
    positionX: 50,
    positionY: 78
  }),
  Object.freeze({
    id: 'subtitle-bar',
    name: 'Editorial Bar',
    sample: ['Breaking', 'story'],
    animation: 'karaoke-fill',
    fontFamily: 'Segoe UI',
    fontSize: 62,
    bold: true,
    italic: false,
    underline: false,
    uppercase: false,
    letterSpacing: 0,
    align: 'center',
    baseColor: '#E2E8F0',
    highlightColor: '#60A5FA',
    boxColor: '#1D4ED8',
    outlineColor: '#020617',
    outlineWidth: 2,
    shadowDepth: 0,
    shadowColor: '#000000',
    shadowOpacity: 50,
    textBgEnabled: true,
    textBgColor: '#09090B',
    textBgOpacity: 85,
    textBgPadding: 20,
    textBgRadius: 10,
    positionX: 50,
    positionY: 84
  }),
  Object.freeze({
    id: 'typewriter-hook',
    name: 'Typewriter Hook',
    sample: ['DAY 01', 'LOG'],
    animation: 'word-reveal',
    fontFamily: 'Consolas',
    fontSize: 64,
    bold: true,
    italic: false,
    underline: false,
    uppercase: true,
    letterSpacing: 2,
    align: 'center',
    baseColor: '#F8FAFC',
    highlightColor: '#4ADE80',
    boxColor: '#15803D',
    outlineColor: '#09090B',
    outlineWidth: 3,
    shadowDepth: 2,
    shadowColor: '#000000',
    shadowOpacity: 60,
    textBgEnabled: true,
    textBgColor: '#09090B',
    textBgOpacity: 80,
    textBgPadding: 18,
    textBgRadius: 8,
    positionX: 50,
    positionY: 76
  })
]);

const LEGACY_TEMPLATE_ALIASES = Object.freeze({
  'classic-karaoke': 'tiktok-karaoke',
  'hormozi-bold': 'hormozi-viral',
  'viral-pill': 'capcut-pill',
  'neon-pop': 'neon-pink-pop',
  'punchy-box': 'capcut-yellow-box',
  'studio-highlight': 'podcast-cyan',
  'coral-highlight': 'red-alert-hook',
  'minimal-reveal': 'iman-minimal',
  'typewriter-punch': 'typewriter-hook',
  'broadcast-clean': 'subtitle-bar',
  'comic-bounce': 'mrbeast-bold'
});

export const DEFAULT_KARAOKE_TEMPLATE_ID = 'hormozi-viral';
export const DEFAULT_KARAOKE_BACKGROUND = '#00FF00';

export const DEFAULT_KARAOKE_STYLE = Object.freeze({
  templateId: DEFAULT_KARAOKE_TEMPLATE_ID,
  animation: KARAOKE_TEMPLATES[0].animation,
  fontFamily: KARAOKE_TEMPLATES[0].fontFamily,
  fontSize: KARAOKE_TEMPLATES[0].fontSize,
  bold: KARAOKE_TEMPLATES[0].bold,
  italic: KARAOKE_TEMPLATES[0].italic,
  underline: KARAOKE_TEMPLATES[0].underline,
  uppercase: KARAOKE_TEMPLATES[0].uppercase,
  letterSpacing: KARAOKE_TEMPLATES[0].letterSpacing,
  align: KARAOKE_TEMPLATES[0].align,
  baseColor: KARAOKE_TEMPLATES[0].baseColor,
  highlightColor: KARAOKE_TEMPLATES[0].highlightColor,
  boxColor: KARAOKE_TEMPLATES[0].boxColor,
  boxOpacity: 100,
  boxPaddingX: 16,
  boxPaddingY: 12,
  boxRadius: 16,
  boxOffsetX: 0,
  boxOffsetY: 0,
  popScale: 120,
  outlineColor: KARAOKE_TEMPLATES[0].outlineColor,
  outlineWidth: KARAOKE_TEMPLATES[0].outlineWidth,
  shadowDepth: KARAOKE_TEMPLATES[0].shadowDepth,
  shadowColor: KARAOKE_TEMPLATES[0].shadowColor,
  shadowOpacity: KARAOKE_TEMPLATES[0].shadowOpacity,
  textBgEnabled: KARAOKE_TEMPLATES[0].textBgEnabled,
  textBgColor: KARAOKE_TEMPLATES[0].textBgColor,
  textBgOpacity: KARAOKE_TEMPLATES[0].textBgOpacity,
  textBgPadding: KARAOKE_TEMPLATES[0].textBgPadding,
  textBgRadius: KARAOKE_TEMPLATES[0].textBgRadius,
  positionX: KARAOKE_TEMPLATES[0].positionX,
  positionY: KARAOKE_TEMPLATES[0].positionY,
  backgroundColor: DEFAULT_KARAOKE_BACKGROUND,
  fps: 30,
  includeAudio: false
});

const HEX_COLOR = /^#[0-9a-f]{6}$/i;
const SAFE_FONT_NAME = /^[^\r\n,{};]{1,100}$/;

export function isValidFontFamily(value) {
  return typeof value === 'string' && SAFE_FONT_NAME.test(value.trim());
}

export function getKaraokeTemplate(templateId) {
  const resolvedId = LEGACY_TEMPLATE_ALIASES[templateId] ?? templateId;
  return KARAOKE_TEMPLATES.find((template) => template.id === resolvedId) ?? KARAOKE_TEMPLATES[0];
}

export function styleFromTemplate(templateId, overrides = {}) {
  const template = getKaraokeTemplate(templateId);
  return normalizeKaraokeStyle({
    ...DEFAULT_KARAOKE_STYLE,
    ...template,
    templateId: template.id,
    ...overrides
  });
}

export function isValidHexColor(value) {
  return typeof value === 'string' && HEX_COLOR.test(value.trim());
}

export function normalizeKaraokeStyle(input = {}) {
  const template = getKaraokeTemplate(input?.templateId);
  const merged = { ...DEFAULT_KARAOKE_STYLE, ...template, templateId: template.id, ...(input && typeof input === 'object' ? input : {}) };
  const hex = (value, fallback) => (isValidHexColor(value) ? value.trim().toUpperCase() : fallback);
  const clamp = (value, min, max, fallback) => {
    const num = Number(value);
    if (!Number.isFinite(num)) return fallback;
    return Math.max(min, Math.min(max, Math.round(num)));
  };

  return {
    templateId: template.id,
    animation: KARAOKE_ANIMATION_IDS.includes(merged.animation) ? merged.animation : template.animation,
    fontFamily: isValidFontFamily(merged.fontFamily) ? merged.fontFamily.trim() : template.fontFamily,
    fontSize: clamp(merged.fontSize, 28, 140, template.fontSize),
    bold: Boolean(merged.bold),
    italic: Boolean(merged.italic),
    underline: Boolean(merged.underline),
    uppercase: Boolean(merged.uppercase),
    letterSpacing: clamp(merged.letterSpacing, -5, 30, template.letterSpacing ?? 0),
    align: KARAOKE_ALIGNMENTS.includes(merged.align) ? merged.align : 'center',
    baseColor: hex(merged.baseColor, template.baseColor),
    highlightColor: hex(merged.highlightColor, template.highlightColor),
    boxColor: hex(merged.boxColor, template.boxColor),
    boxOpacity: clamp(merged.boxOpacity, 0, 100, 100),
    boxPaddingX: clamp(merged.boxPaddingX, 0, 48, 16),
    boxPaddingY: clamp(merged.boxPaddingY, 0, 40, 12),
    boxRadius: clamp(merged.boxRadius, 0, 40, 16),
    boxOffsetX: clamp(merged.boxOffsetX, -30, 30, 0),
    boxOffsetY: clamp(merged.boxOffsetY, -30, 30, 0),
    popScale: clamp(merged.popScale, 100, 150, 120),
    outlineColor: hex(merged.outlineColor, template.outlineColor),
    outlineWidth: clamp(merged.outlineWidth, 0, 14, template.outlineWidth),
    shadowDepth: clamp(merged.shadowDepth, 0, 10, template.shadowDepth),
    shadowColor: hex(merged.shadowColor, template.shadowColor ?? '#000000'),
    shadowOpacity: clamp(merged.shadowOpacity, 0, 100, template.shadowOpacity ?? 60),
    textBgEnabled: Boolean(merged.textBgEnabled),
    textBgColor: hex(merged.textBgColor, template.textBgColor ?? '#000000'),
    textBgOpacity: clamp(merged.textBgOpacity, 0, 100, template.textBgOpacity ?? 70),
    textBgPadding: clamp(merged.textBgPadding, 4, 48, template.textBgPadding ?? 18),
    textBgRadius: clamp(merged.textBgRadius, 0, 40, template.textBgRadius ?? 12),
    positionX: clamp(merged.positionX, 10, 90, template.positionX ?? 50),
    positionY: clamp(merged.positionY, 12, 92, template.positionY),
    backgroundColor: hex(merged.backgroundColor, DEFAULT_KARAOKE_BACKGROUND),
    fps: KARAOKE_FPS_OPTIONS.includes(Number(merged.fps)) ? Number(merged.fps) : 30,
    includeAudio: Boolean(merged.includeAudio)
  };
}

const KARAOKE_STYLE_FIELDS = new Set(Object.keys(DEFAULT_KARAOKE_STYLE));
const KARAOKE_BOOLEAN_FIELDS = Object.freeze(['bold', 'italic', 'underline', 'uppercase', 'textBgEnabled', 'includeAudio']);

export function validateKaraokeStyle(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Karaoke style must be an object.');
  }
  const unknown = Object.keys(input).find((key) => !KARAOKE_STYLE_FIELDS.has(key));
  if (unknown) {
    throw new Error(`Unknown karaoke style field: ${unknown}`);
  }
  if (input.templateId !== undefined && (typeof input.templateId !== 'string' || !input.templateId.trim())) {
    throw new Error('Karaoke templateId must be a non-empty string.');
  }
  for (const field of KARAOKE_BOOLEAN_FIELDS) {
    if (input[field] !== undefined && typeof input[field] !== 'boolean') {
      throw new Error(`Karaoke ${field} must be a boolean.`);
    }
  }
  if (input.animation !== undefined && !KARAOKE_ANIMATION_IDS.includes(input.animation)) {
    throw new Error('Choose a supported karaoke animation style.');
  }
  if (input.fontFamily !== undefined && !isValidFontFamily(input.fontFamily)) {
    throw new Error('Choose a valid font family name.');
  }
  if (input.fontSize !== undefined && (!Number.isFinite(input.fontSize) || input.fontSize < 28 || input.fontSize > 140)) {
    throw new Error('Karaoke font size must be between 28 and 140.');
  }
  if (input.letterSpacing !== undefined && (!Number.isFinite(input.letterSpacing) || input.letterSpacing < -5 || input.letterSpacing > 30)) {
    throw new Error('Letter spacing must be between -5 and 30.');
  }
  if (input.align !== undefined && !KARAOKE_ALIGNMENTS.includes(input.align)) {
    throw new Error('Choose left, center, or right alignment.');
  }
  for (const field of ['baseColor', 'highlightColor', 'boxColor', 'outlineColor', 'shadowColor', 'textBgColor', 'backgroundColor']) {
    if (input[field] !== undefined && !isValidHexColor(input[field])) {
      throw new Error(`Invalid hex color for ${field}.`);
    }
  }
  if (input.outlineWidth !== undefined && (!Number.isFinite(input.outlineWidth) || input.outlineWidth < 0 || input.outlineWidth > 14)) {
    throw new Error('Outline width must be between 0 and 14.');
  }
  if (input.boxOpacity !== undefined && (!Number.isFinite(input.boxOpacity) || input.boxOpacity < 0 || input.boxOpacity > 100)) {
    throw new Error('Highlight pill opacity must be between 0% and 100%.');
  }
  if (input.boxPaddingX !== undefined && (!Number.isFinite(input.boxPaddingX) || input.boxPaddingX < 0 || input.boxPaddingX > 48)) {
    throw new Error('Highlight pill horizontal padding must be between 0 and 48.');
  }
  if (input.boxPaddingY !== undefined && (!Number.isFinite(input.boxPaddingY) || input.boxPaddingY < 0 || input.boxPaddingY > 40)) {
    throw new Error('Highlight pill vertical padding must be between 0 and 40.');
  }
  if (input.boxRadius !== undefined && (!Number.isFinite(input.boxRadius) || input.boxRadius < 0 || input.boxRadius > 40)) {
    throw new Error('Highlight pill corner radius must be between 0 and 40.');
  }
  if (input.boxOffsetX !== undefined && (!Number.isFinite(input.boxOffsetX) || input.boxOffsetX < -30 || input.boxOffsetX > 30)) {
    throw new Error('Highlight pill X offset must be between -30 and 30.');
  }
  if (input.boxOffsetY !== undefined && (!Number.isFinite(input.boxOffsetY) || input.boxOffsetY < -30 || input.boxOffsetY > 30)) {
    throw new Error('Highlight pill Y offset must be between -30 and 30.');
  }
  if (input.popScale !== undefined && (!Number.isFinite(input.popScale) || input.popScale < 100 || input.popScale > 150)) {
    throw new Error('Pop scale must be between 100% and 150%.');
  }
  if (input.shadowDepth !== undefined && (!Number.isFinite(input.shadowDepth) || input.shadowDepth < 0 || input.shadowDepth > 10)) {
    throw new Error('Shadow depth must be between 0 and 10.');
  }
  if (input.shadowOpacity !== undefined && (!Number.isFinite(input.shadowOpacity) || input.shadowOpacity < 0 || input.shadowOpacity > 100)) {
    throw new Error('Shadow opacity must be between 0% and 100%.');
  }
  if (input.textBgOpacity !== undefined && (!Number.isFinite(input.textBgOpacity) || input.textBgOpacity < 0 || input.textBgOpacity > 100)) {
    throw new Error('Text background opacity must be between 0% and 100%.');
  }
  if (input.textBgPadding !== undefined && (!Number.isFinite(input.textBgPadding) || input.textBgPadding < 4 || input.textBgPadding > 48)) {
    throw new Error('Text background padding must be between 4 and 48.');
  }
  if (input.textBgRadius !== undefined && (!Number.isFinite(input.textBgRadius) || input.textBgRadius < 0 || input.textBgRadius > 40)) {
    throw new Error('Text background radius must be between 0 and 40.');
  }
  if (input.positionX !== undefined && (!Number.isFinite(input.positionX) || input.positionX < 10 || input.positionX > 90)) {
    throw new Error('Horizontal position must be between 10% and 90%.');
  }
  if (input.positionY !== undefined && (!Number.isFinite(input.positionY) || input.positionY < 12 || input.positionY > 92)) {
    throw new Error('Vertical position must be between 12% and 92%.');
  }
  if (input.fps !== undefined && !KARAOKE_FPS_OPTIONS.includes(Number(input.fps))) {
    throw new Error('Frame rate must be 30 or 60 FPS.');
  }
  return normalizeKaraokeStyle(input);
}

export function karaokeResolution(orientation = '9:16') {
  return KARAOKE_RESOLUTIONS[orientation] ?? KARAOKE_RESOLUTIONS['9:16'];
}
