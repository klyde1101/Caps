import test from 'node:test';
import assert from 'node:assert/strict';
import {
  KARAOKE_ANIMATION_IDS,
  KARAOKE_BACKGROUNDS,
  KARAOKE_TEMPLATES,
  normalizeKaraokeStyle,
  styleFromTemplate,
  validateKaraokeStyle
} from '../src/karaoke/templates.js';
import { generateKaraokeAss, hexToAssColor, msToAssTime } from '../src/karaoke/ass-generator.js';
import { captionBox } from '../src/karaoke/caption-box.js';
import { parseFontList } from '../src/desktop/system-fonts.js';

const SAMPLE_CUES = [
  {
    start: 0,
    end: 1800,
    text: 'Never gonna give you up',
    words: [
      { text: 'Never', start: 0, end: 350 },
      { text: 'gonna', start: 360, end: 700 },
      { text: 'give', start: 720, end: 1050 },
      { text: 'you', start: 1080, end: 1380 },
      { text: 'up', start: 1400, end: 1800 }
    ]
  }
];

test('templates cover all motion effects and validate cleanly', () => {
  assert.ok(KARAOKE_TEMPLATES.length >= 12);
  assert.ok(KARAOKE_BACKGROUNDS.some((bg) => bg.color === '#00FF00'));
  for (const animationId of KARAOKE_ANIMATION_IDS.filter(id => id !== 'none')) {
    assert.ok(KARAOKE_TEMPLATES.some((tpl) => tpl.animation === animationId), `Missing template for ${animationId}`);
  }
  for (const tpl of KARAOKE_TEMPLATES) {
    const style = styleFromTemplate(tpl.id);
    assert.equal(style.templateId, tpl.id);
    assert.doesNotThrow(() => validateKaraokeStyle(style));
  }
  assert.throws(() => validateKaraokeStyle({ animation: 'invalid-anim' }));
  assert.throws(() => validateKaraokeStyle({ backgroundColor: 'not-a-hex' }));
  assert.throws(() => validateKaraokeStyle({ fps: 24 }));
});

test('hexToAssColor and msToAssTime format ASS values properly', () => {
  assert.equal(hexToAssColor('#FF8800'), '&H000088FF');
  assert.equal(hexToAssColor('#00FF00', 128), '&H8000FF00');
  assert.equal(msToAssTime(0), '0:00:00.00');
  assert.equal(msToAssTime(65430), '0:01:05.43');
});

test('generateKaraokeAss compiles valid ASS scripts for all animation options', () => {
  for (const animation of KARAOKE_ANIMATION_IDS) {
    const style = normalizeKaraokeStyle({ animation, uppercase: animation === 'pop-bounce' });
    const ass = generateKaraokeAss(SAMPLE_CUES, style, { orientation: '9:16' });
    assert.match(ass, /\[Script Info\]/);
    assert.match(ass, /PlayResX: 1080/);
    assert.match(ass, /PlayResY: 1920/);
    assert.match(ass, /Dialogue:/);
    if (animation === 'karaoke-fill') assert.match(ass, /\\kf\d+/);
    if (animation === 'word-highlight') assert.match(ass, /\\1c&H[0-9A-F]{6}&/);
    if (animation === 'pop-bounce') {
      assert.match(ass, /\\fscx\d+\\fscy\d+\\t\(0,110,\\fscx\d+\\fscy\d+\)/);
      assert.match(ass, /NEVER/);
    }
    if (animation === 'word-reveal') assert.match(ass, /\\alpha&HFF&/);
    if (animation === 'highlight-box') {
      assert.match(ass, /Dialogue: 1,/);
      assert.match(ass, /\\p1\}m /);
      assert.match(ass, /Dialogue: 2,/);
    }
  }
});

test('No animation exports the full cue in its base color for the entire cue', () => {
  const style = validateKaraokeStyle({ animation: 'none', uppercase: false, baseColor: '#112233', fontSize: 60 });
  const ass = generateKaraokeAss(SAMPLE_CUES, style);
  const events = ass.split('\n').filter(line => line.startsWith('Dialogue:'));
  assert.match(ass, /Style: Karaoke,.*,&H00332211,/);
  assert.deepEqual(events, [
    'Dialogue: 2,0:00:00.00,0:00:01.80,Karaoke,,0,0,0,,{\\an5\\pos(540,1421)}Never gonna give you up'
  ]);
});

test('Premiere-style text controls and PC-installed fonts compile into ASS and validate cleanly', () => {
  const style = validateKaraokeStyle({
    fontFamily: 'Bebas Neue',
    fontSize: 88,
    bold: true,
    italic: true,
    underline: true,
    letterSpacing: 6,
    align: 'left',
    positionX: 25,
    positionY: 80,
    textBgEnabled: true,
    textBgColor: '#112233',
    textBgOpacity: 75,
    textBgPadding: 24,
    textBgRadius: 14,
    shadowColor: '#220044',
    shadowDepth: 5,
    shadowOpacity: 80
  });
  assert.equal(style.fontFamily, 'Bebas Neue');
  assert.throws(() => validateKaraokeStyle({ fontFamily: 'Bad,Font' }));

  const ass = generateKaraokeAss(SAMPLE_CUES, style, { orientation: '9:16' });
  assert.match(ass, /Style: Karaoke,Bebas Neue,88,.*,-1,-1,-1,0,100,100,6,0,1,/);
  assert.match(ass, /Dialogue: 0,.*\\1c&H332211&\\1a&H40&\\p1\}m /);
  assert.match(ass, /\\an4\\pos\(270,1536\)/);

  const parsed = parseFontList('Bebas Neue\r\nArial\r\narial\r\nBad,Name\r\nMontserrat\r\n');
  assert.deepEqual(parsed, ['Arial', 'Bebas Neue', 'Montserrat']);
});

test('validateKaraokeStyle rejects unknown keys and non-boolean flags', () => {
  assert.throws(() => validateKaraokeStyle({ unknownStyleKey: true }), /Unknown karaoke style field/);
  assert.throws(() => validateKaraokeStyle({ bold: 'true' }), /must be a boolean/);
  assert.throws(() => validateKaraokeStyle({ italic: 1 }), /must be a boolean/);
  assert.throws(() => validateKaraokeStyle({ underline: 'yes' }), /must be a boolean/);
  assert.throws(() => validateKaraokeStyle({ uppercase: 0 }), /must be a boolean/);
  assert.throws(() => validateKaraokeStyle({ textBgEnabled: '1' }), /must be a boolean/);
  assert.throws(() => validateKaraokeStyle({ includeAudio: 'no' }), /must be a boolean/);
});

test('generateKaraokeAss applies fitScale to long lines and aligns text background box to glyph metrics', () => {
  const longCue = [{
    start: 0,
    end: 2000,
    text: 'Supercalifragilisticexpialidocious extraordinary captions',
    words: [
      { text: 'Supercalifragilisticexpialidocious', start: 0, end: 800 },
      { text: 'extraordinary', start: 850, end: 1400 },
      { text: 'captions', start: 1450, end: 2000 }
    ]
  }];
  const style = normalizeKaraokeStyle({
    animation: 'word-highlight',
    fontSize: 96,
    textBgEnabled: true,
    textBgPadding: 20
  });
  const wordMetrics = [{
    spaceWidth: 24,
    glyphHeight: 62,
    opticalOffsetY: -4,
    widths: [780, 380, 240]
  }];
  const ass = generateKaraokeAss(longCue, style, { orientation: '9:16', wordMetrics });
  // Total raw width = 780 + 380 + 240 + 48 = 1448 > 1080 * 0.88 (950.4) -> scalePct = 66
  assert.match(ass, /\\fscx66\\fscy66/);
  assert.match(ass, /Dialogue: 0,.*\\p1\}m /);
});

test('background padding scales evenly around the ink bounds in preview and ASS', () => {
  const [cue] = SAMPLE_CUES;
  const word = cue.words[0];
  const cues = [{ ...cue, text: word.text, words: [word] }];
  const style = normalizeKaraokeStyle({
    animation: 'word-highlight', fontSize: 108, outlineWidth: 0,
    textBgEnabled: true, textBgPadding: 16, textBgRadius: 0
  });
  const metrics = { widths: [100], spaceWidth: 20, baselineOffset: 10, inkBounds: [[-8, -30, 96, 4]] };
  const box = captionBox([{ x: 490, w: 100 }], metrics, style);
  assert.deepEqual(box, { x: 458, y: -54, width: 152, height: 82, radius: 0 });
  const ass = generateKaraokeAss(cues, style, { wordMetrics: [metrics] });
  assert.match(ass, /Dialogue: 0,.*\\pos\(458,1367\).*\\p1\}m 0 0 l 152 0 .* l 152 82 /);
  assert.match(ass, /Dialogue: 2,.*\\pos\(540,1411\)/);
});
