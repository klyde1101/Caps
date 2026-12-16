// Review Screen Karaoke Studio panel: template gallery, Premiere-style text & appearance
// controls with PC-installed font picker, live canvas preview, and MP4 export with progress & cancel.

import {
  DEFAULT_KARAOKE_STYLE,
  KARAOKE_ANIMATIONS,
  KARAOKE_FONTS,
  KARAOKE_TEMPLATES,
  normalizeKaraokeStyle,
  styleFromTemplate
} from '../../karaoke/templates.js';
import { createKaraokePreviewController, measureCueWordMetrics } from './karaoke-preview.js';
import { mountColorWheel } from './color-wheel.js';
import { animationLabel, buildTemplateSampleElement, mountAnimationSample } from './template-preview.js';

export function mountKaraokeStudio({
  video,
  canvas,
  staticOverlay,
  playerControls,
  onStylePersist = () => {},
  onToast = () => {},
  getEditedCues
}) {
  const $ = (selector) => document.querySelector(selector);
  const tabCaptions = $('#review-tab-captions');
  const tabKaraoke = $('#review-tab-karaoke');
  const captionsPane = $('#review-captions-pane');
  const karaokePane = $('#review-karaoke-pane');
  const templateGrid = $('#karaoke-template-grid');
  const savedTemplateGrid = $('#karaoke-saved-templates');
  const saveTemplateForm = $('#karaoke-save-template');
  const saveTemplateButton = $('#karaoke-save-template-button');
  const templateNameInput = $('#karaoke-template-name');
  const animationGrid = $('#karaoke-animation-grid');
  const fontDropdown = $('#karaoke-font-dropdown');
  const fontTrigger = $('#karaoke-font-trigger');
  const fontCurrentLabel = $('#karaoke-font-current');
  const fontMenu = $('#karaoke-font-menu');
  const fontOptionsList = $('#karaoke-font-options');
  const fontSearchInput = $('#karaoke-font-search');
  const fontSelect = $('#karaoke-font');
  const fontCountLabel = $('#karaoke-font-count');
  const boldBtn = $('#karaoke-bold');
  const italicBtn = $('#karaoke-italic');
  const underlineBtn = $('#karaoke-underline');
  const uppercaseBtn = $('#karaoke-uppercase');
  const alignGroup = $('#karaoke-align-group');
  const fontSizeInput = $('#karaoke-font-size');
  const fontSizeValue = $('#karaoke-font-size-value');
  const letterSpacingInput = $('#karaoke-letter-spacing');
  const letterSpacingValue = $('#karaoke-letter-spacing-value');
  const positionXInput = $('#karaoke-position-x');
  const positionYInput = $('#karaoke-position-y');
  const baseColorInput = $('#karaoke-base-color');
  const highlightColorInput = $('#karaoke-highlight-color');
  const boxColorInput = $('#karaoke-box-color');
  const boxColorRow = $('#karaoke-box-color-row');
  const boxOpacityInput = $('#karaoke-box-opacity');
  const boxOpacityValue = $('#karaoke-box-opacity-value');
  const boxPadXInput = $('#karaoke-box-pad-x');
  const boxPadXValue = $('#karaoke-box-pad-x-value');
  const boxPadYInput = $('#karaoke-box-pad-y');
  const boxPadYValue = $('#karaoke-box-pad-y-value');
  const boxRadiusInput = $('#karaoke-box-radius');
  const boxRadiusValue = $('#karaoke-box-radius-value');
  const boxOffsetXInput = $('#karaoke-box-offset-x');
  const boxOffsetXValue = $('#karaoke-box-offset-x-value');
  const boxOffsetYInput = $('#karaoke-box-offset-y');
  const boxOffsetYValue = $('#karaoke-box-offset-y-value');
  const popScaleRow = $('#karaoke-pop-scale-row');
  const popScaleInput = $('#karaoke-pop-scale');
  const popScaleValue = $('#karaoke-pop-scale-value');
  const strokeEnabledInput = $('#karaoke-stroke-enabled');
  const outlineColorInput = $('#karaoke-outline-color');
  const outlineWidthInput = $('#karaoke-outline-width');
  const outlineWidthValue = $('#karaoke-outline-width-value');
  const textBgEnabledInput = $('#karaoke-text-bg-enabled');
  const textBgControls = $('#karaoke-text-bg-controls');
  const textBgColorInput = $('#karaoke-text-bg-color');
  const textBgOpacityInput = $('#karaoke-text-bg-opacity');
  const textBgOpacityValue = $('#karaoke-text-bg-opacity-value');
  const textBgPaddingInput = $('#karaoke-text-bg-padding');
  const textBgPaddingValue = $('#karaoke-text-bg-padding-value');
  const textBgRadiusInput = $('#karaoke-text-bg-radius');
  const textBgRadiusValue = $('#karaoke-text-bg-radius-value');
  const shadowEnabledInput = $('#karaoke-shadow-enabled');
  const shadowControls = $('#karaoke-shadow-controls');
  const shadowColorInput = $('#karaoke-shadow-color');
  const shadowDepthInput = $('#karaoke-shadow-depth');
  const shadowDepthValue = $('#karaoke-shadow-depth-value');
  const shadowOpacityInput = $('#karaoke-shadow-opacity');
  const shadowOpacityValue = $('#karaoke-shadow-opacity-value');
  const colorPicker = $('#karaoke-color-picker');
  const exportBgColor = $('#karaoke-export-bg-color');
  const fpsSelect = $('#karaoke-fps');
  const includeAudioInput = $('#karaoke-include-audio');
  const includeAudioRow = $('#karaoke-audio-row');
  const backdropToggle = $('#karaoke-backdrop-toggle');
  const exportBtn = $('#export-karaoke-mp4');
  const exportAsBtn = $('#export-karaoke-mp4-as');
  const cancelBtn = $('#cancel-karaoke-mp4');
  const progressWrap = $('#karaoke-export-progress-wrap');
  const progressBar = $('#karaoke-export-progress');
  const progressLabel = $('#karaoke-export-status');
  const openOutputBtn = $('#open-karaoke-folder');
  const completedView = $('#completed-view');
  const reviewOrientationGroup = $('#review-orientation-group');

  if (!tabCaptions || !tabKaraoke || !karaokePane) {
    return {
      open: async () => {},
      syncCues: () => {},
      setStyle: () => {},
      getStyle: () => normalizeKaraokeStyle(),
      resetTab: () => {}
    };
  }

  const preview = createKaraokePreviewController({ canvas, video });
  const exportedPaths = new WeakMap();

  let currentResult = null;
  let selectionRevision = 0;
  let timeline = null;
  let activeOrientation = '9:16';
  let style = normalizeKaraokeStyle(DEFAULT_KARAOKE_STYLE);
  let backdrop = 'video';
  let activeExport = null;
  let lastExportedPath = null;
  let lastNonZeroStroke = 6;
  let lastNonZeroShadow = 3;
  let persistTimer;
  let availableFonts = [...KARAOKE_FONTS];

  function setFontMenuOpen(open) {
    if (!fontMenu || !fontTrigger) return;
    fontMenu.hidden = !open;
    fontTrigger.setAttribute('aria-expanded', String(open));
    if (open) {
      renderFontOptions(fontSearchInput?.value ?? '');
      requestAnimationFrame(() => fontSearchInput?.focus());
    }
  }

  fontTrigger?.addEventListener('click', (event) => {
    event.stopPropagation();
    setFontMenuOpen(Boolean(fontMenu?.hidden));
  });

  document.addEventListener('click', (event) => {
    if (!fontMenu || fontMenu.hidden) return;
    if (!fontDropdown?.contains(event.target)) setFontMenuOpen(false);
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && fontMenu && !fontMenu.hidden) {
      setFontMenuOpen(false);
      fontTrigger?.focus();
    }
  });

  function renderFontOptions(query = '') {
    const normalized = query.trim().toLowerCase();
    const list = normalized
      ? availableFonts.filter((font) => font.toLowerCase().includes(normalized))
      : availableFonts;
    const ensureCurrent = list.some((font) => font.toLowerCase() === style.fontFamily.toLowerCase());
    const finalFonts = ensureCurrent ? list : [style.fontFamily, ...list];

    fontSelect.replaceChildren();
    for (const font of finalFonts) {
      const option = document.createElement('option');
      option.value = font;
      option.textContent = font;
      option.style.fontFamily = `"${font}", sans-serif`;
      fontSelect.append(option);
    }
    fontSelect.value = style.fontFamily;

    if (fontCurrentLabel) {
      fontCurrentLabel.textContent = style.fontFamily;
      fontCurrentLabel.style.fontFamily = `"${style.fontFamily}", sans-serif`;
    }

    if (fontOptionsList) {
      fontOptionsList.replaceChildren();
      for (const font of finalFonts) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.role = 'option';
        btn.className = 'pr-font-option';
        btn.textContent = font;
        btn.style.fontFamily = `"${font}", sans-serif`;
        btn.setAttribute('aria-selected', String(font.toLowerCase() === style.fontFamily.toLowerCase()));
        btn.addEventListener('click', () => {
          updateStyle({ fontFamily: font });
          setFontMenuOpen(false);
          fontTrigger?.focus();
        });
        fontOptionsList.append(btn);
      }
    }

    if (fontCountLabel) {
      fontCountLabel.textContent = normalized
        ? `${list.length}/${availableFonts.length}`
        : `${availableFonts.length} fonts`;
    }
  }

  renderFontOptions();
  if (window.caps.listSystemFonts) {
    void window.caps.listSystemFonts().then((fonts) => {
      if (Array.isArray(fonts) && fonts.length) {
        const merged = new Map();
        for (const font of [...KARAOKE_FONTS, ...fonts]) {
          merged.set(font.toLowerCase(), font);
        }
        availableFonts = [...merged.values()].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
        renderFontOptions(fontSearchInput?.value ?? '');
      }
    }).catch(() => {});
  }

  fontSearchInput?.addEventListener('input', () => {
    renderFontOptions(fontSearchInput.value);
  });

  function applyTemplate(nextStyle) {
    style = nextStyle;
    syncControlsFromStyle();
    pushStyleUpdate();
  }

  function buildTemplateCard(tpl, apply, { sample, showAnimation = true } = {}) {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'karaoke-template-card';
    card.setAttribute('aria-pressed', 'false');

    const stage = document.createElement('span');
    stage.className = 'karaoke-template-stage';
    stage.append(sample ?? buildTemplateSampleElement(tpl));

    const meta = document.createElement('span');
    meta.className = 'karaoke-template-meta';
    const nameEl = document.createElement('strong');
    nameEl.textContent = tpl.name;
    meta.append(nameEl);
    if (showAnimation) {
      const badge = document.createElement('small');
      badge.textContent = animationLabel(tpl.animation);
      meta.append(badge);
    }

    card.append(stage, meta);
    card.addEventListener('click', apply);
    return card;
  }

  templateGrid.replaceChildren();
  for (const tpl of KARAOKE_TEMPLATES) {
    const card = buildTemplateCard(tpl, () => applyTemplate(styleFromTemplate(tpl.id, {
      backgroundColor: style.backgroundColor,
      fps: style.fps,
      includeAudio: style.includeAudio
    })));
    card.dataset.templateId = tpl.id;
    templateGrid.append(card);
  }

  const animationCards = new Map();
  for (const { id, label, description } of KARAOKE_ANIMATIONS) {
    const sample = document.createElement('canvas');
    sample.className = 'karaoke-animation-sample';
    sample.width = 300;
    sample.height = 100;
    sample.setAttribute('aria-hidden', 'true');
    const card = buildTemplateCard({ name: label }, () => updateStyle({ animation: id }), {
      sample, showAnimation: false
    });
    card.dataset.animation = id;
    card.setAttribute('aria-description', description);
    card.title = description;
    const setPopScale = mountAnimationSample(card, sample, id);
    animationCards.set(id, { card, setPopScale });
    animationGrid.append(card);
  }

  const templateById = new Map(KARAOKE_TEMPLATES.map((tpl) => [tpl.id, tpl]));
  const savedCards = new Map();

  function addSavedTemplate({ name, style: savedStyle }) {
    if (savedCards.has(name)) return;
    const template = { ...templateById.get(savedStyle.templateId), ...savedStyle, name };
    const card = buildTemplateCard(template, () => applyTemplate(savedStyle));
    savedCards.set(name, { card, styleKey: JSON.stringify(savedStyle) });
    savedTemplateGrid.append(card);
    savedTemplateGrid.hidden = false;
  }

  templateNameInput?.addEventListener('input', () => templateNameInput.setCustomValidity(''));
  saveTemplateForm?.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (saveTemplateButton.disabled) return;
    const name = templateNameInput.value.trim();
    if (!name) {
      templateNameInput.setCustomValidity('Enter a template name.');
      templateNameInput.reportValidity();
      return;
    }

    saveTemplateButton.disabled = true;
    try {
      const savedTemplate = await window.caps.saveKaraokeTemplate({ name, style });
      addSavedTemplate(savedTemplate);
      if (templateNameInput.value.trim() === name) templateNameInput.value = '';
      syncControlsFromStyle();
      onToast(`Saved template ${name}`);
    } catch (error) {
      onToast(error?.code === 'DUPLICATE_TEMPLATE' ? error.message : 'Could not save the template.');
    } finally {
      saveTemplateButton.disabled = false;
    }
  });

  const colorControls = [
    ['baseColor', baseColorInput], ['highlightColor', highlightColorInput], ['boxColor', boxColorInput],
    ['outlineColor', outlineColorInput], ['textBgColor', textBgColorInput], ['shadowColor', shadowColorInput],
    ['backgroundColor', exportBgColor]
  ];
  let activeColor;
  const colorWheel = mountColorWheel($('#karaoke-color-wheel'), {
    size: 122,
    onChange: (hex) => updateStyle({ [activeColor]: hex })
  });

  for (const [key, swatch] of colorControls) {
    swatch.setAttribute('aria-haspopup', 'dialog');
    swatch.setAttribute('aria-controls', 'karaoke-color-picker');
    swatch.setAttribute('aria-expanded', 'false');
    swatch.addEventListener('click', () => {
      const wasOpen = colorPicker.matches(':popover-open');
      if (wasOpen) colorPicker.hidePopover();
      if (wasOpen && activeColor === key) return;

      activeColor = key;
      colorPicker.classList.toggle('has-presets', key === 'backgroundColor');
      colorPicker.setAttribute('aria-label', swatch.getAttribute('aria-label'));
      colorWheel.setValue(style[key]);
      colorPicker.showPopover({ source: swatch });
      const hexInput = colorPicker.querySelector('.color-wheel-hex');
      hexInput.focus({ preventScroll: true });
      hexInput.select();
    });
  }

  colorPicker.addEventListener('toggle', () => {
    const open = colorPicker.matches(':popover-open');
    for (const [key, swatch] of colorControls) {
      swatch.setAttribute('aria-expanded', String(open && key === activeColor));
    }
  });

  function cuesFor(source, previewToken) {
    const edited = getEditedCues?.(source?.cues, previewToken);
    if (Array.isArray(edited) && edited.length) return edited;
    return source?.cues ?? [];
  }

  function currentCues() {
    return currentResult ? cuesFor(timeline, currentResult.previewToken) : [];
  }

  function syncControlsFromStyle() {
    const currentStyleKey = JSON.stringify(style);
    let savedSelected = false;
    for (const { card, styleKey } of savedCards.values()) {
      const selected = currentStyleKey === styleKey;
      card.setAttribute('aria-pressed', String(selected));
      savedSelected ||= selected;
    }
    for (const card of templateGrid.querySelectorAll('.karaoke-template-card')) {
      const tpl = templateById.get(card.dataset.templateId);
      const selected = !savedSelected && card.dataset.templateId === style.templateId;
      const wasSelected = card.getAttribute('aria-pressed') === 'true';
      card.setAttribute('aria-pressed', String(selected));
      // Keep the active template thumbnail synced with the exact live style token object
      // so thumbnail highlight/base/box colors always match the live preview canvas.
      const stage = card.querySelector('.karaoke-template-stage');
      if (stage && tpl && (selected || wasSelected)) {
        stage.replaceChildren(buildTemplateSampleElement(selected ? { ...tpl, ...style } : tpl));
      }
    }
    for (const [id, { card }] of animationCards) {
      card.setAttribute('aria-pressed', String(id === style.animation));
    }
    animationCards.get('pop-bounce')?.setPopScale(style.popScale);
    if (![...fontSelect.options].some((opt) => opt.value === style.fontFamily)) {
      renderFontOptions(fontSearchInput?.value ?? '');
    }
    fontSelect.value = style.fontFamily;
    if (fontCurrentLabel) {
      fontCurrentLabel.textContent = style.fontFamily;
      fontCurrentLabel.style.fontFamily = `"${style.fontFamily}", sans-serif`;
    }
    if (fontOptionsList) {
      for (const btn of fontOptionsList.querySelectorAll('.pr-font-option')) {
        btn.setAttribute('aria-selected', String(btn.textContent.toLowerCase() === style.fontFamily.toLowerCase()));
      }
    }
    boldBtn?.setAttribute('aria-pressed', String(Boolean(style.bold)));
    italicBtn?.setAttribute('aria-pressed', String(Boolean(style.italic)));
    underlineBtn?.setAttribute('aria-pressed', String(Boolean(style.underline)));
    uppercaseBtn?.setAttribute('aria-pressed', String(Boolean(style.uppercase)));
    if (alignGroup) {
      for (const btn of alignGroup.querySelectorAll('button[data-align]')) {
        btn.setAttribute('aria-pressed', String(btn.dataset.align === style.align));
      }
    }
    const setNumField = (el, val) => {
      if (!el) return;
      if ('value' in el && el.tagName === 'INPUT') {
        if (document.activeElement !== el) el.value = String(val);
      } else {
        el.textContent = String(val);
      }
    };
    fontSizeInput.value = String(style.fontSize);
    setNumField(fontSizeValue, style.fontSize);
    if (letterSpacingInput) {
      letterSpacingInput.value = String(style.letterSpacing);
      setNumField(letterSpacingValue, style.letterSpacing);
    }
    setNumField(positionXInput, style.positionX);
    setNumField(positionYInput, style.positionY);
    for (const [key, swatch] of colorControls) {
      swatch.style.setProperty('--swatch-color', style[key]);
    }
    if (activeColor) colorWheel.setValue(style[activeColor]);
    if (boxColorRow) boxColorRow.hidden = style.animation !== 'highlight-box';
    if (boxOpacityInput) { boxOpacityInput.value = String(style.boxOpacity); setNumField(boxOpacityValue, style.boxOpacity); }
    if (boxPadXInput) { boxPadXInput.value = String(style.boxPaddingX); setNumField(boxPadXValue, style.boxPaddingX); }
    if (boxPadYInput) { boxPadYInput.value = String(style.boxPaddingY); setNumField(boxPadYValue, style.boxPaddingY); }
    if (boxRadiusInput) { boxRadiusInput.value = String(style.boxRadius); setNumField(boxRadiusValue, style.boxRadius); }
    if (boxOffsetXInput) { boxOffsetXInput.value = String(style.boxOffsetX); setNumField(boxOffsetXValue, style.boxOffsetX); }
    if (boxOffsetYInput) { boxOffsetYInput.value = String(style.boxOffsetY); setNumField(boxOffsetYValue, style.boxOffsetY); }
    if (popScaleRow) popScaleRow.hidden = style.animation !== 'pop-bounce';
    if (popScaleInput) { popScaleInput.value = String(style.popScale); setNumField(popScaleValue, style.popScale); }
    if (style.outlineWidth > 0) lastNonZeroStroke = style.outlineWidth;
    if (strokeEnabledInput) strokeEnabledInput.checked = style.outlineWidth > 0;
    outlineWidthInput.value = String(style.outlineWidth);
    setNumField(outlineWidthValue, style.outlineWidth);
    if (textBgEnabledInput) {
      textBgEnabledInput.checked = Boolean(style.textBgEnabled);
      if (textBgControls) textBgControls.hidden = !style.textBgEnabled;
      textBgOpacityInput.value = String(style.textBgOpacity);
      setNumField(textBgOpacityValue, style.textBgOpacity);
      textBgPaddingInput.value = String(style.textBgPadding);
      setNumField(textBgPaddingValue, style.textBgPadding);
      textBgRadiusInput.value = String(style.textBgRadius);
      setNumField(textBgRadiusValue, style.textBgRadius);
    }
    if (style.shadowDepth > 0) lastNonZeroShadow = style.shadowDepth;
    if (shadowEnabledInput) shadowEnabledInput.checked = style.shadowDepth > 0;
    if (shadowControls) shadowControls.hidden = style.shadowDepth <= 0;
    shadowDepthInput.value = String(style.shadowDepth);
    setNumField(shadowDepthValue, style.shadowDepth);
    if (shadowOpacityInput) {
      shadowOpacityInput.value = String(style.shadowOpacity);
      setNumField(shadowOpacityValue, style.shadowOpacity);
    }
    fpsSelect.value = String(style.fps);
    includeAudioInput.checked = Boolean(style.includeAudio);
    if (includeAudioRow) {
      const hasMedia = timeline?.mediaKind === 'video' || timeline?.mediaKind === 'audio';
      includeAudioRow.hidden = !hasMedia;
    }
    if (backdropToggle) {
      for (const btn of backdropToggle.querySelectorAll('button[data-backdrop]')) {
        btn.setAttribute('aria-pressed', String(btn.dataset.backdrop === backdrop));
      }
    }
  }

  function applyReviewOrientation(nextOrientation) {
    const valid = ['9:16', '4:5', '16:9'].includes(nextOrientation) ? nextOrientation : '9:16';
    activeOrientation = valid;
    if (completedView) completedView.dataset.orientation = valid;
    if (reviewOrientationGroup) {
      for (const btn of reviewOrientationGroup.querySelectorAll('button[data-review-orientation]')) {
        btn.setAttribute('aria-pressed', String(btn.dataset.reviewOrientation === valid));
      }
    }
    preview.update({ orientation: valid });
  }

  reviewOrientationGroup?.addEventListener('click', (event) => {
    const btn = event.target.closest('button[data-review-orientation]');
    if (!btn) return;
    applyReviewOrientation(btn.dataset.reviewOrientation);
  });

  function pushStyleUpdate() {
    preview.update({
      cues: currentCues(),
      style,
      orientation: activeOrientation,
      backdrop
    });
    clearTimeout(persistTimer);
    persistTimer = setTimeout(() => onStylePersist(style), 250);
  }

  async function refreshTimeline() {
    const result = currentResult;
    const revision = selectionRevision;
    const token = result?.previewToken;
    if (!token || !window.caps.getKaraokeTimeline) return;
    try {
      const latest = await window.caps.getKaraokeTimeline(token);
      if (selectionRevision !== revision) return;
      timeline = latest;
      const cues = currentCues();
      if (timeline?.mediaKind === 'subtitle' || !result.mediaUrl) {
        const firstStart = cues.length ? cues[0].start / 1000 : 0;
        const lastEnd = cues.length ? Math.max(1, cues.at(-1).end / 1000 + 0.5) : 0;
        const currentVirtual = Number(video?.dataset?.virtualTime);
        const keepTime = Number.isFinite(currentVirtual) && currentVirtual >= 0 && currentVirtual <= lastEnd
          ? currentVirtual
          : firstStart;
        playerControls?.setVirtualTimeline?.({ duration: lastEnd, currentTime: keepTime });
      }
      preview.update({ cues });
      updateExportUi();
    } catch {
      // Keep current timeline if refresh fails.
    }
  }

  function setTab(tab) {
    const isKaraoke = tab === 'karaoke';
    if (!isKaraoke && colorPicker.matches(':popover-open')) colorPicker.hidePopover();
    tabCaptions.setAttribute('aria-selected', String(!isKaraoke));
    tabKaraoke.setAttribute('aria-selected', String(isKaraoke));
    captionsPane.hidden = isKaraoke;
    karaokePane.hidden = !isKaraoke;
    document.body.classList.toggle('karaoke-active', isKaraoke);
    if (staticOverlay) staticOverlay.hidden = isKaraoke || !currentResult?.mediaUrl;
    preview.setActive(isKaraoke);
    if (isKaraoke) {
      preview.update({
        cues: currentCues(),
        style,
        orientation: activeOrientation,
        backdrop
      });
      if (!timeline || timeline.outputPath !== currentResult?.outputPath) void refreshTimeline();
    }
  }

  tabCaptions.addEventListener('click', () => setTab('captions'));
  tabKaraoke.addEventListener('click', () => setTab('karaoke'));

  const updateStyle = (patch) => {
    style = normalizeKaraokeStyle({ ...style, ...patch });
    syncControlsFromStyle();
    pushStyleUpdate();
  };

  const bindStyleInput = (element, eventName, updater) => {
    element?.addEventListener(eventName, () => updateStyle(updater()));
  };

  // Premiere Pro-style hot-text number input: click to type directly (Enter commits,
  // Escape reverts), or click-and-drag horizontally to scrub smoothly within [min, max].
  const bindPremiereNumberInput = (inputEl, styleKey) => {
    if (!inputEl || inputEl.tagName !== 'INPUT') return;
    const min = Number(inputEl.min);
    const max = Number(inputEl.max);
    const step = Number(inputEl.step) || 1;
    const clamp = (value) => {
      let next = Math.round(value / step) * step;
      if (Number.isFinite(min)) next = Math.max(min, next);
      if (Number.isFinite(max)) next = Math.min(max, next);
      return next;
    };

    let valueBeforeEdit = style[styleKey];
    let scrubbing = false;

    inputEl.addEventListener('focus', () => {
      valueBeforeEdit = style[styleKey];
      requestAnimationFrame(() => {
        if (document.activeElement === inputEl && !scrubbing) inputEl.select();
      });
    });

    inputEl.addEventListener('input', () => {
      const raw = inputEl.value.trim();
      if (raw === '' || raw === '-') return;
      const parsed = Number(raw);
      if (!Number.isFinite(parsed)) return;
      updateStyle({ [styleKey]: clamp(parsed) });
    });

    const commit = () => {
      const raw = inputEl.value.trim();
      const parsed = Number(raw);
      const next = raw !== '' && Number.isFinite(parsed) ? clamp(parsed) : valueBeforeEdit;
      updateStyle({ [styleKey]: next });
      inputEl.value = String(style[styleKey]);
    };

    inputEl.addEventListener('blur', commit);
    inputEl.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        commit();
        inputEl.blur();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        updateStyle({ [styleKey]: valueBeforeEdit });
        inputEl.value = String(style[styleKey]);
        inputEl.blur();
      }
    });

    inputEl.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || document.activeElement === inputEl) return;
      const startX = event.clientX;
      const startVal = Number(style[styleKey]) || 0;
      let moved = false;

      const onMove = (moveEvent) => {
        const dx = moveEvent.clientX - startX;
        if (!moved && Math.abs(dx) < 4) return;
        if (!moved) {
          moved = true;
          scrubbing = true;
          document.body.style.cursor = 'ew-resize';
          inputEl.classList.add('is-scrubbing');
        }
        const sensitivity = moveEvent.shiftKey ? 4 : 2;
        const next = clamp(startVal + Math.round(dx / sensitivity) * step);
        if (next !== style[styleKey]) {
          updateStyle({ [styleKey]: next });
          inputEl.value = String(style[styleKey]);
        }
      };

      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        document.body.style.cursor = '';
        inputEl.classList.remove('is-scrubbing');
        if (moved) {
          scrubbing = false;
          inputEl.blur();
        }
      };

      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    });
  };

  bindStyleInput(fontSelect, 'change', () => ({ fontFamily: fontSelect.value }));
  boldBtn?.addEventListener('click', () => updateStyle({ bold: !style.bold }));
  italicBtn?.addEventListener('click', () => updateStyle({ italic: !style.italic }));
  underlineBtn?.addEventListener('click', () => updateStyle({ underline: !style.underline }));
  uppercaseBtn?.addEventListener('click', () => updateStyle({ uppercase: !style.uppercase }));
  alignGroup?.addEventListener('click', (event) => {
    const button = event.target.closest('button[data-align]');
    if (!button) return;
    updateStyle({ align: button.dataset.align });
  });
  bindStyleInput(fontSizeInput, 'input', () => ({ fontSize: Number(fontSizeInput.value) }));
  bindStyleInput(letterSpacingInput, 'input', () => ({ letterSpacing: Number(letterSpacingInput.value) }));
  bindStyleInput(boxOpacityInput, 'input', () => ({ boxOpacity: Number(boxOpacityInput.value) }));
  bindStyleInput(boxPadXInput, 'input', () => ({ boxPaddingX: Number(boxPadXInput.value) }));
  bindStyleInput(boxPadYInput, 'input', () => ({ boxPaddingY: Number(boxPadYInput.value) }));
  bindStyleInput(boxRadiusInput, 'input', () => ({ boxRadius: Number(boxRadiusInput.value) }));
  bindStyleInput(boxOffsetXInput, 'input', () => ({ boxOffsetX: Number(boxOffsetXInput.value) }));
  bindStyleInput(boxOffsetYInput, 'input', () => ({ boxOffsetY: Number(boxOffsetYInput.value) }));
  bindStyleInput(popScaleInput, 'input', () => ({ popScale: Number(popScaleInput.value) }));
  bindStyleInput(strokeEnabledInput, 'change', () => ({
    outlineWidth: strokeEnabledInput.checked ? Math.max(1, lastNonZeroStroke) : 0
  }));
  bindStyleInput(outlineWidthInput, 'input', () => ({ outlineWidth: Number(outlineWidthInput.value) }));
  bindStyleInput(textBgEnabledInput, 'change', () => ({ textBgEnabled: textBgEnabledInput.checked }));
  bindStyleInput(textBgOpacityInput, 'input', () => ({ textBgOpacity: Number(textBgOpacityInput.value) }));
  bindStyleInput(textBgPaddingInput, 'input', () => ({ textBgPadding: Number(textBgPaddingInput.value) }));
  bindStyleInput(textBgRadiusInput, 'input', () => ({ textBgRadius: Number(textBgRadiusInput.value) }));
  bindStyleInput(shadowEnabledInput, 'change', () => ({
    shadowDepth: shadowEnabledInput.checked ? Math.max(1, lastNonZeroShadow) : 0
  }));
  bindStyleInput(shadowDepthInput, 'input', () => ({ shadowDepth: Number(shadowDepthInput.value) }));
  bindStyleInput(shadowOpacityInput, 'input', () => ({ shadowOpacity: Number(shadowOpacityInput.value) }));
  bindStyleInput(fpsSelect, 'change', () => ({ fps: Number(fpsSelect.value) }));
  bindStyleInput(includeAudioInput, 'change', () => ({ includeAudio: includeAudioInput.checked }));

  bindPremiereNumberInput(positionXInput, 'positionX');
  bindPremiereNumberInput(positionYInput, 'positionY');
  bindPremiereNumberInput(popScaleValue, 'popScale');
  bindPremiereNumberInput(fontSizeValue, 'fontSize');
  bindPremiereNumberInput(letterSpacingValue, 'letterSpacing');
  bindPremiereNumberInput(boxOpacityValue, 'boxOpacity');
  bindPremiereNumberInput(boxPadXValue, 'boxPaddingX');
  bindPremiereNumberInput(boxPadYValue, 'boxPaddingY');
  bindPremiereNumberInput(boxRadiusValue, 'boxRadius');
  bindPremiereNumberInput(boxOffsetXValue, 'boxOffsetX');
  bindPremiereNumberInput(boxOffsetYValue, 'boxOffsetY');
  bindPremiereNumberInput(outlineWidthValue, 'outlineWidth');
  bindPremiereNumberInput(textBgOpacityValue, 'textBgOpacity');
  bindPremiereNumberInput(textBgPaddingValue, 'textBgPadding');
  bindPremiereNumberInput(textBgRadiusValue, 'textBgRadius');
  bindPremiereNumberInput(shadowOpacityValue, 'shadowOpacity');
  bindPremiereNumberInput(shadowDepthValue, 'shadowDepth');

  backdropToggle?.addEventListener('click', (event) => {
    const button = event.target.closest('button[data-backdrop]');
    if (!button) return;
    backdrop = button.dataset.backdrop;
    syncControlsFromStyle();
    pushStyleUpdate();
  });

  function updateExportUi() {
    const ready = Boolean(currentResult?.previewToken && currentCues().length);
    const renderingCurrent = activeExport?.submitted && activeExport.result === currentResult;
    exportBtn.disabled = Boolean(activeExport) || !ready;
    if (exportAsBtn) exportAsBtn.disabled = exportBtn.disabled;
    if (cancelBtn) cancelBtn.hidden = !renderingCurrent;
    if (progressWrap) progressWrap.hidden = !renderingCurrent && !progressLabel.textContent;
    if (openOutputBtn) openOutputBtn.hidden = renderingCurrent || !lastExportedPath;
  }

  window.caps.onKaraokeExportProgress?.((progress) => {
    if (!activeExport?.submitted || activeExport.result !== currentResult || progress.previewToken !== activeExport.previewToken) return;
    if (Number.isFinite(progress.percent)) {
      progressBar.value = Math.min(100, Math.max(0, progress.percent));
      progressLabel.textContent = `Rendering Custom Caption MP4… ${Math.floor(progress.percent)}%`;
    } else {
      progressBar.removeAttribute('value');
      progressLabel.textContent = 'Rendering Custom Caption MP4…';
    }
  });

  async function runExport(choosePath = false) {
    const result = currentResult;
    const previewToken = result?.previewToken;
    if (activeExport || !previewToken) return;
    const exportStyle = style;
    const orientation = activeOrientation;
    const exportJob = { result, previewToken, submitted: false };
    activeExport = exportJob;
    updateExportUi();

    try {
      const targetTimeline = window.caps.getKaraokeTimeline
        ? await window.caps.getKaraokeTimeline(previewToken)
        : timeline;
      const cues = cuesFor(targetTimeline, previewToken);
      if (!cues.length) return;

      let outputPath;
      if (choosePath) {
        outputPath = await window.caps.selectKaraokeOutput?.(targetTimeline?.suggestedKaraokePath);
        if (!outputPath) return;
      }

      const wordMetrics = measureCueWordMetrics(cues, exportStyle);
      exportJob.submitted = true;
      if (currentResult === result) {
        lastExportedPath = null;
        progressBar.value = 0;
        progressLabel.textContent = 'Preparing Custom Caption MP4…';
      }
      updateExportUi();
      const exported = await window.caps.exportKaraokeMp4({
        previewToken,
        outputPath,
        orientation,
        style: exportStyle,
        cues,
        wordMetrics
      });
      exportedPaths.set(result, exported.outputPath);
      const fileName = exported.outputPath.split(/[\\/]/).pop();
      if (currentResult === result) {
        lastExportedPath = exported.outputPath;
        progressBar.value = 100;
        progressLabel.textContent = `Exported ${fileName}`;
      }
      onToast(`Saved ${fileName}`);
    } catch (error) {
      const message = error?.code === 'CANCELLED'
        ? 'Karaoke export cancelled.'
        : `Export failed: ${error?.message ?? 'Unknown error.'}`;
      if (currentResult === result) progressLabel.textContent = message;
      else if (error?.code !== 'CANCELLED') onToast(message);
    } finally {
      activeExport = null;
      updateExportUi();
    }
  }

  exportBtn?.addEventListener('click', () => void runExport(false));
  exportAsBtn?.addEventListener('click', () => void runExport(true));
  cancelBtn?.addEventListener('click', () => void window.caps.cancelKaraokeExport?.());
  openOutputBtn?.addEventListener('click', () => {
    if (lastExportedPath) void window.caps.openOutputFolder?.(lastExportedPath);
  });

  syncControlsFromStyle();
  updateExportUi();
  window.caps.listKaraokeTemplates?.().then((templates) => {
    templates.forEach(addSavedTemplate);
    syncControlsFromStyle();
  }).catch(() => onToast('Could not load saved templates.'));

  return {
    async open(result, nextStyle = style) {
      const revision = ++selectionRevision;
      currentResult = result;
      style = normalizeKaraokeStyle(nextStyle);
      lastExportedPath = exportedPaths.get(result) ?? result?.karaokeOutputPath ?? null;
      progressLabel.textContent = lastExportedPath
        ? `Exported ${lastExportedPath.split(/[\\/]/).pop()}`
        : '';
      timeline = null;
      updateExportUi();
      let latest = null;
      if (result?.previewToken && window.caps.getKaraokeTimeline) {
        try {
          latest = await window.caps.getKaraokeTimeline(result.previewToken);
        } catch {
          // The selected result can still be reviewed without a karaoke timeline.
        }
      }
      if (selectionRevision !== revision) return;
      timeline = latest;
      if (timeline?.mediaKind === 'subtitle' || !result?.mediaUrl) {
        backdrop = 'background';
        const cues = currentCues();
        const firstStart = cues.length ? cues[0].start / 1000 : 0;
        const lastEnd = cues.length ? Math.max(1, cues.at(-1).end / 1000 + 0.5) : 0;
        playerControls?.setVirtualTimeline?.({ duration: lastEnd, currentTime: firstStart });
      } else {
        backdrop = 'video';
        playerControls?.clearVirtualTimeline?.();
      }
      applyReviewOrientation(timeline?.orientation ?? result?.layout?.orientation ?? '9:16');
      syncControlsFromStyle();
      preview.update({
        cues: currentCues(),
        style,
        orientation: activeOrientation,
        backdrop
      });
      updateExportUi();
    },
    syncCues() {
      preview.update({ cues: currentCues() });
      updateExportUi();
    },
    refreshTimeline,
    setStyle(nextStyle) {
      style = normalizeKaraokeStyle(nextStyle);
      syncControlsFromStyle();
      preview.update({ style });
    },
    getStyle() {
      return { ...style };
    },
    resetTab() {
      ++selectionRevision;
      currentResult = null;
      timeline = null;
      lastExportedPath = null;
      progressLabel.textContent = '';
      playerControls?.clearVirtualTimeline?.();
      setTab('captions');
      updateExportUi();
    }
  };
}
