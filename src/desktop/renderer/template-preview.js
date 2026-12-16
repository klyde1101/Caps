// Renders live styled visual preview chips for TikTok karaoke templates
// (shared between the Import screen visual dropdown and the Review Studio grid).

import { KARAOKE_ANIMATIONS } from '../../karaoke/templates.js';
import { renderKaraokeFrame } from './karaoke-preview.js';

const ANIMATION_SAMPLE = {
  start: 0,
  end: 1950,
  text: 'See it move',
  words: [
    { text: 'See', start: 0, end: 650 },
    { text: 'it', start: 650, end: 1150 },
    { text: 'move', start: 1150, end: 1950 }
  ]
};

export function mountAnimationSample(card, canvas, animation) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return () => {};
  const style = {
    animation, fontFamily: 'Segoe UI', fontSize: 62, uppercase: false,
    positionX: 50, positionY: 50, outlineWidth: 0, shadowDepth: 0,
    highlightColor: animation === 'highlight-box' ? '#FFFFFF' : '#39FF14',
    boxColor: '#7C3AED'
  };
  const resolution = { width: canvas.width, height: canvas.height };
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const stillTime = animation === 'pop-bounce' ? 680 : 900;
  let frame = 0;
  let startTime;
  let hovered = false;
  let focused = false;

  function draw(timeMs) {
    renderKaraokeFrame(ctx, { cues: [ANIMATION_SAMPLE], style, resolution, timeMs });
  }

  if (animation === 'none') {
    draw(stillTime);
    return () => {};
  }

  function stop() {
    cancelAnimationFrame(frame);
    frame = 0;
    startTime = undefined;
    draw(stillTime);
  }

  function tick(timestamp) {
    if (reducedMotion.matches || !canvas.checkVisibility()) {
      stop();
      return;
    }
    startTime ??= timestamp;
    draw((timestamp - startTime) % ANIMATION_SAMPLE.end);
    frame = requestAnimationFrame(tick);
  }

  function updatePlayback() {
    if (hovered || focused) {
      if (!frame && !reducedMotion.matches) frame = requestAnimationFrame(tick);
    } else if (frame) {
      stop();
    }
  }

  card.addEventListener('pointerenter', () => { hovered = true; updatePlayback(); });
  card.addEventListener('pointerleave', () => { hovered = false; updatePlayback(); });
  card.addEventListener('focus', () => { focused = true; updatePlayback(); });
  card.addEventListener('blur', () => { focused = false; updatePlayback(); });
  draw(stillTime);

  return (popScale) => {
    if (style.popScale === popScale) return;
    style.popScale = popScale;
    if (!frame) draw(stillTime);
  };
}

export function buildTemplateSampleElement(template, { fontOverride } = {}) {
  const sampleWrap = document.createElement('span');
  sampleWrap.className = 'karaoke-template-sample';
  const fontFamily = fontOverride || template.fontFamily;
  sampleWrap.style.fontFamily = `"${fontFamily}", sans-serif`;
  sampleWrap.style.fontWeight = template.bold ? '700' : '400';
  sampleWrap.style.fontStyle = template.italic ? 'italic' : 'normal';
  if (template.underline) sampleWrap.style.textDecoration = 'underline';
  if (template.uppercase) sampleWrap.style.textTransform = 'uppercase';

  if (template.textBgEnabled) {
    sampleWrap.classList.add('has-text-bg');
    sampleWrap.style.backgroundColor = template.textBgColor;
    sampleWrap.style.borderRadius = `${Math.min(10, Math.round((template.textBgRadius ?? 10) * 0.5))}px`;
    sampleWrap.style.padding = '2px 7px';
  }

  const [firstText, secondText] = Array.isArray(template.sample) && template.sample.length >= 2
    ? template.sample
    : ['Sing', 'along'];

  const wordA = document.createElement('span');
  wordA.textContent = `${firstText} `;
  wordA.style.color = template.baseColor;

  const wordB = document.createElement('span');
  wordB.textContent = secondText;
  wordB.className = 'karaoke-sample-active';
  wordB.style.color = template.highlightColor;
  if (template.animation === 'highlight-box') {
    wordB.style.backgroundColor = template.boxColor;
    wordB.style.padding = '1px 6px';
    wordB.style.borderRadius = '5px';
  } else if (template.animation === 'pop-bounce') {
    wordB.style.display = 'inline-block';
    wordB.style.transform = 'scale(1.08)';
  }

  if (template.outlineWidth > 0) {
    sampleWrap.style.webkitTextStroke = `${Math.min(1.2, template.outlineWidth * 0.16)}px ${template.outlineColor}`;
  }

  sampleWrap.append(wordA, wordB);
  return sampleWrap;
}

export function animationLabel(animationId) {
  return KARAOKE_ANIMATIONS.find((item) => item.id === animationId)?.label ?? animationId;
}
