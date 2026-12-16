// Reusable HSV Color Wheel picker (HTML5 Canvas wheel + brightness slider + hex input + presets).
// Zero external dependencies, CSP-safe.

import { KARAOKE_BACKGROUNDS, isValidHexColor } from '../../karaoke/templates.js';

function mountHexInput(input, onChange) {
  let currentHex = '';
  function setValue(hex) {
    currentHex = hex;
    input.value = hex.slice(1);
  }
  function applyValue() {
    const raw = input.value;
    const code = raw.trimStart().replace(/^#/, '');
    const clean = code.trimEnd().toUpperCase();
    if (raw !== clean) {
      const removed = raw.length - code.length;
      const start = Math.max(0, input.selectionStart - removed);
      const end = Math.max(0, input.selectionEnd - removed);
      input.value = clean;
      input.setSelectionRange(start, end);
    }
    const hex = `#${clean}`;
    if (isValidHexColor(hex) && hex !== currentHex) {
      currentHex = hex;
      onChange(hex);
    }
  }

  input.maxLength = 6;
  input.spellcheck = false;
  input.autocomplete = 'off';
  input.addEventListener('input', applyValue);
  input.addEventListener('paste', (event) => {
    const pasted = event.clipboardData?.getData('text/plain').trim().replace(/^#/, '');
    if (!isValidHexColor(`#${pasted}`)) return;
    event.preventDefault();
    input.value = pasted;
    applyValue();
  });
  input.addEventListener('blur', () => setValue(currentHex));
  return setValue;
}

export function hexToRgb(hex) {
  const clean = String(hex ?? '#00FF00').trim().replace(/^#/, '');
  return {
    r: parseInt(clean.slice(0, 2), 16) || 0,
    g: parseInt(clean.slice(2, 4), 16) || 0,
    b: parseInt(clean.slice(4, 6), 16) || 0
  };
}

export function rgbToHex(r, g, b) {
  const clamp = (n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0').toUpperCase();
  return `#${clamp(r)}${clamp(g)}${clamp(b)}`;
}

export function rgbToHsv(r, g, b) {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;
  let h = 0;
  if (d !== 0) {
    if (max === rn) h = ((gn - bn) / d) % 6;
    else if (max === gn) h = (bn - rn) / d + 2;
    else h = (rn - gn) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  const s = max === 0 ? 0 : d / max;
  const v = max;
  return { h, s, v };
}

export function hsvToRgb(h, s, v) {
  const hue = ((h % 360) + 360) % 360;
  const c = v * s;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = v - c;
  let r1 = 0;
  let g1 = 0;
  let b1 = 0;
  if (hue < 60) [r1, g1, b1] = [c, x, 0];
  else if (hue < 120) [r1, g1, b1] = [x, c, 0];
  else if (hue < 180) [r1, g1, b1] = [0, c, x];
  else if (hue < 240) [r1, g1, b1] = [0, x, c];
  else if (hue < 300) [r1, g1, b1] = [x, 0, c];
  else [r1, g1, b1] = [c, 0, x];
  return {
    r: Math.round((r1 + m) * 255),
    g: Math.round((g1 + m) * 255),
    b: Math.round((b1 + m) * 255)
  };
}

export function mountColorWheel(container, {
  value = '#00FF00',
  size = 136,
  presets = KARAOKE_BACKGROUNDS,
  onChange = () => {}
} = {}) {
  if (!container) return { setValue: () => {}, getValue: () => value };

  let currentHex = isValidHexColor(value) ? value.trim().toUpperCase() : '#00FF00';
  let hsv = rgbToHsv(...Object.values(hexToRgb(currentHex)));

  container.replaceChildren();
  container.classList.add('color-wheel-picker');

  const topRow = document.createElement('div');
  topRow.className = 'color-wheel-top';

  const canvas = document.createElement('canvas');
  canvas.className = 'color-wheel-canvas';
  canvas.width = size;
  canvas.height = size;
  canvas.setAttribute('aria-label', 'Color wheel');

  const sideCol = document.createElement('div');
  sideCol.className = 'color-wheel-side';

  const previewRow = document.createElement('div');
  previewRow.className = 'color-wheel-preview-row';
  const swatch = document.createElement('span');
  swatch.className = 'color-wheel-swatch';
  const hexInput = document.createElement('input');
  hexInput.type = 'text';
  hexInput.className = 'color-wheel-hex';
  hexInput.setAttribute('aria-label', 'Hex color code');
  const hexLabel = document.createElement('span');
  hexLabel.textContent = 'Hex';
  hexLabel.setAttribute('aria-hidden', 'true');
  previewRow.append(hexLabel, hexInput, swatch);
  const setHexInput = mountHexInput(hexInput, (hex) => setFromHex(hex, true));

  const brightField = document.createElement('label');
  brightField.className = 'color-wheel-brightness';
  const brightHead = document.createElement('span');
  brightHead.className = 'color-wheel-bright-head';
  const brightText = document.createElement('span');
  brightText.textContent = 'Brightness';
  const brightVal = document.createElement('span');
  brightHead.append(brightText, brightVal);
  const brightSlider = document.createElement('input');
  brightSlider.type = 'range';
  brightSlider.min = '0';
  brightSlider.max = '100';
  brightSlider.step = '1';
  brightField.append(brightHead, brightSlider);

  const presetWrap = document.createElement('div');
  presetWrap.className = 'color-wheel-presets';
  for (const preset of presets) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'karaoke-bg-chip';
    chip.dataset.bgColor = preset.color;
    chip.setAttribute('aria-pressed', 'false');
    const dot = document.createElement('span');
    dot.className = 'karaoke-bg-swatch';
    dot.style.backgroundColor = preset.color;
    const label = document.createElement('span');
    label.textContent = preset.label;
    chip.append(dot, label);
    chip.addEventListener('click', () => {
      setFromHex(preset.color, true);
    });
    presetWrap.append(chip);
  }

  sideCol.append(brightField, presetWrap);
  topRow.append(canvas, sideCol);
  container.append(previewRow, topRow);

  const ctx = canvas.getContext('2d');
  // Pre-render the hue/saturation disc onto an offscreen canvas for fast redraws.
  const disc = document.createElement('canvas');
  disc.width = size;
  disc.height = size;
  const discCtx = disc.getContext('2d');
  const radius = size / 2 - 4;
  const cx = size / 2;
  const cy = size / 2;

  function renderDisc(v) {
    if (!discCtx) return;
    const image = discCtx.createImageData(size, size);
    const data = image.data;
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        const dx = x - cx;
        const dy = y - cy;
        const dist = Math.hypot(dx, dy);
        const offset = (y * size + x) * 4;
        if (dist <= radius) {
          const angle = ((Math.atan2(dy, dx) * 180) / Math.PI + 360) % 360;
          const sat = Math.min(1, dist / radius);
          const { r, g, b } = hsvToRgb(angle, sat, v);
          data[offset] = r;
          data[offset + 1] = g;
          data[offset + 2] = b;
          data[offset + 3] = dist > radius - 1.2 ? Math.round(Math.max(0, (radius - dist) / 1.2) * 255) : 255;
        } else {
          data[offset + 3] = 0;
        }
      }
    }
    discCtx.putImageData(image, 0, 0);
  }

  function drawWheel() {
    if (!ctx) return;
    renderDisc(Math.max(0.08, hsv.v));
    ctx.clearRect(0, 0, size, size);
    ctx.drawImage(disc, 0, 0);

    // Draw handle reticle
    const rad = (hsv.h * Math.PI) / 180;
    const hx = cx + Math.cos(rad) * hsv.s * radius;
    const hy = cy + Math.sin(rad) * hsv.s * radius;
    ctx.save();
    ctx.beginPath();
    ctx.arc(hx, hy, 6, 0, Math.PI * 2);
    ctx.fillStyle = currentHex;
    ctx.fill();
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = '#FFFFFF';
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(hx, hy, 7.5, 0, Math.PI * 2);
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.75)';
    ctx.stroke();
    ctx.restore();
  }

  function syncUi() {
    swatch.style.backgroundColor = currentHex;
    setHexInput(currentHex);
    const vPct = Math.round(hsv.v * 100);
    brightSlider.value = String(vPct);
    brightVal.textContent = `${vPct}%`;
    const fullHue = hsvToRgb(hsv.h, hsv.s, 1);
    const fullHex = rgbToHex(fullHue.r, fullHue.g, fullHue.b);
    brightSlider.style.background = `linear-gradient(90deg, #000000 0%, ${fullHex} 100%)`;
    for (const chip of presetWrap.querySelectorAll('.karaoke-bg-chip')) {
      chip.setAttribute('aria-pressed', String(chip.dataset.bgColor.toUpperCase() === currentHex));
    }
    drawWheel();
  }

  function commitFromHsv(notify) {
    const { r, g, b } = hsvToRgb(hsv.h, hsv.s, hsv.v);
    currentHex = rgbToHex(r, g, b);
    syncUi();
    if (notify) onChange(currentHex);
  }

  function setFromHex(hex, notify) {
    if (!isValidHexColor(hex)) return;
    const next = hex.trim().toUpperCase();
    if (next === currentHex) return;
    currentHex = next;
    const { r, g, b } = hexToRgb(currentHex);
    hsv = rgbToHsv(r, g, b);
    syncUi();
    if (notify) onChange(currentHex);
  }

  function pickAtPointer(event) {
    const rect = canvas.getBoundingClientRect();
    const x = ((event.clientX - rect.left) / rect.width) * size;
    const y = ((event.clientY - rect.top) / rect.height) * size;
    const dx = x - cx;
    const dy = y - cy;
    const dist = Math.min(radius, Math.hypot(dx, dy));
    const angle = ((Math.atan2(dy, dx) * 180) / Math.PI + 360) % 360;
    hsv = {
      h: angle,
      s: Math.min(1, dist / radius),
      v: hsv.v < 0.05 ? 1 : hsv.v
    };
    commitFromHsv(true);
  }

  let dragging = false;
  canvas.addEventListener('pointerdown', (event) => {
    dragging = true;
    canvas.setPointerCapture?.(event.pointerId);
    pickAtPointer(event);
  });
  canvas.addEventListener('pointermove', (event) => {
    if (dragging) pickAtPointer(event);
  });
  const endDrag = () => { dragging = false; };
  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);

  brightSlider.addEventListener('input', () => {
    hsv = { ...hsv, v: Number(brightSlider.value) / 100 };
    commitFromHsv(true);
  });

  syncUi();

  return {
    setValue(hex) {
      setFromHex(hex, false);
    },
    getValue() {
      return currentHex;
    }
  };
}
