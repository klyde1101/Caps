// Renders live styled visual preview chips for TikTok karaoke templates
// (shared between the Import screen visual dropdown and the Review Studio grid).

import { KARAOKE_ANIMATIONS } from '../../karaoke/templates.js';

export function buildTemplateSampleElement(template, { fontOverride } = {}) {
  const sampleWrap = document.createElement('span');
  sampleWrap.className = 'karaoke-template-sample';
  const fontFamily = fontOverride || template.fontFamily;
  sampleWrap.style.fontFamily = `"${fontFamily}", sans-serif`;
  sampleWrap.style.fontWeight = template.bold ? '800' : '500';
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
