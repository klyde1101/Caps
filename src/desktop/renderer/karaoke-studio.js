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
import { animationLabel, buildTemplateSampleElement } from './template-preview.js';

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
  const animationSelect = $('#karaoke-animation');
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
  const bgWheelContainer = $('#karaoke-bg-wheel');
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

  let currentResult = null;
  let timeline = null;
  let activeOrientation = '9:16';
  let style = normalizeKaraokeStyle(DEFAULT_KARAOKE_STYLE);
  let backdrop = 'video';
  let exporting = false;
  let lastExportedPath = null;
  let lastNonZeroStroke = 6;
  let lastNonZeroShadow = 3;
  let persistTimer;
  let availableFonts = [...KARAOKE_FONTS];

  // Populate animation select once
  animationSelect.replaceChildren();
  for (const anim of KARAOKE_ANIMATIONS) {
    const option = document.createElement('option');
    option.value = anim.id;
    option.textContent = anim.label;
    animationSelect.append(option);
  }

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
    if (fontCountLabel) {
      fontCountLabel.textContent = normalized
        ? `${list.length} of ${availableFonts.length} fonts`
        : `${availableFonts.length} PC fonts`;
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

  // Render template cards
  templateGrid.replaceChildren();
  for (const tpl of KARAOKE_TEMPLATES) {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'karaoke-template-card';
    card.dataset.templateId = tpl.id;
    card.setAttribute('aria-pressed', 'false');

    const stage = document.createElement('span');
    stage.className = 'karaoke-template-stage';
    const previewLine = buildTemplateSampleElement(tpl);
    stage.append(previewLine);

    const meta = document.createElement('span');
    meta.className = 'karaoke-template-meta';
    const nameEl = document.createElement('strong');
    nameEl.textContent = tpl.name;
    const badge = document.createElement('small');
    badge.textContent = animationLabel(tpl.animation);
    meta.append(nameEl, badge);

    card.append(stage, meta);
    card.addEventListener('click', () => {
      style = styleFromTemplate(tpl.id, {
        backgroundColor: style.backgroundColor,
        fps: style.fps,
        includeAudio: style.includeAudio
      });
      syncControlsFromStyle();
      pushStyleUpdate();
    });
    templateGrid.append(card);
  }

  // Mount full HSV Color Wheel for background selection
  const bgWheel = mountColorWheel(bgWheelContainer, {
    value: style.backgroundColor,
    size: 132,
    onChange: (hex) => {
      style = normalizeKaraokeStyle({ ...style, backgroundColor: hex });
      pushStyleUpdate();
    }
  });

  function currentCues() {
    const edited = getEditedCues?.(timeline?.cues);
    if (Array.isArray(edited) && edited.length) return edited;
    return timeline?.cues ?? [];
  }

  function syncControlsFromStyle() {
    for (const card of templateGrid.querySelectorAll('.karaoke-template-card')) {
      const selected = card.dataset.templateId === style.templateId;
      card.setAttribute('aria-pressed', String(selected));
    }
    animationSelect.value = style.animation;
    if (![...fontSelect.options].some((opt) => opt.value === style.fontFamily)) {
      renderFontOptions(fontSearchInput?.value ?? '');
    }
    fontSelect.value = style.fontFamily;
    boldBtn?.setAttribute('aria-pressed', String(Boolean(style.bold)));
    italicBtn?.setAttribute('aria-pressed', String(Boolean(style.italic)));
    underlineBtn?.setAttribute('aria-pressed', String(Boolean(style.underline)));
    uppercaseBtn?.setAttribute('aria-pressed', String(Boolean(style.uppercase)));
    if (alignGroup) {
      for (const btn of alignGroup.querySelectorAll('button[data-align]')) {
        btn.setAttribute('aria-pressed', String(btn.dataset.align === style.align));
      }
    }
    fontSizeInput.value = String(style.fontSize);
    fontSizeValue.textContent = String(style.fontSize);
    if (letterSpacingInput) {
      letterSpacingInput.value = String(style.letterSpacing);
      letterSpacingValue.textContent = String(style.letterSpacing);
    }
    if (positionXInput && document.activeElement !== positionXInput) {
      positionXInput.value = String(style.positionX);
    }
    if (positionYInput && document.activeElement !== positionYInput) {
      positionYInput.value = String(style.positionY);
    }
    baseColorInput.value = style.baseColor;
    highlightColorInput.value = style.highlightColor;
    boxColorInput.value = style.boxColor;
    if (boxColorRow) boxColorRow.hidden = style.animation !== 'highlight-box';
    if (boxOpacityInput) { boxOpacityInput.value = String(style.boxOpacity); boxOpacityValue.textContent = String(style.boxOpacity); }
    if (boxPadXInput) { boxPadXInput.value = String(style.boxPaddingX); boxPadXValue.textContent = String(style.boxPaddingX); }
    if (boxPadYInput) { boxPadYInput.value = String(style.boxPaddingY); boxPadYValue.textContent = String(style.boxPaddingY); }
    if (boxRadiusInput) { boxRadiusInput.value = String(style.boxRadius); boxRadiusValue.textContent = String(style.boxRadius); }
    if (boxOffsetXInput) { boxOffsetXInput.value = String(style.boxOffsetX); boxOffsetXValue.textContent = String(style.boxOffsetX); }
    if (boxOffsetYInput) { boxOffsetYInput.value = String(style.boxOffsetY); boxOffsetYValue.textContent = String(style.boxOffsetY); }
    if (popScaleRow) popScaleRow.hidden = style.animation !== 'pop-bounce';
    if (popScaleInput) { popScaleInput.value = String(style.popScale); popScaleValue.textContent = String(style.popScale); }
    if (style.outlineWidth > 0) lastNonZeroStroke = style.outlineWidth;
    if (strokeEnabledInput) strokeEnabledInput.checked = style.outlineWidth > 0;
    outlineColorInput.value = style.outlineColor;
    outlineWidthInput.value = String(style.outlineWidth);
    outlineWidthValue.textContent = String(style.outlineWidth);
    if (textBgEnabledInput) {
      textBgEnabledInput.checked = Boolean(style.textBgEnabled);
      if (textBgControls) textBgControls.hidden = !style.textBgEnabled;
      textBgColorInput.value = style.textBgColor;
      textBgOpacityInput.value = String(style.textBgOpacity);
      textBgOpacityValue.textContent = String(style.textBgOpacity);
      textBgPaddingInput.value = String(style.textBgPadding);
      textBgPaddingValue.textContent = String(style.textBgPadding);
      textBgRadiusInput.value = String(style.textBgRadius);
      textBgRadiusValue.textContent = String(style.textBgRadius);
    }
    if (style.shadowDepth > 0) lastNonZeroShadow = style.shadowDepth;
    if (shadowEnabledInput) shadowEnabledInput.checked = style.shadowDepth > 0;
    if (shadowControls) shadowControls.hidden = style.shadowDepth <= 0;
    if (shadowColorInput) shadowColorInput.value = style.shadowColor;
    shadowDepthInput.value = String(style.shadowDepth);
    shadowDepthValue.textContent = String(style.shadowDepth);
    if (shadowOpacityInput) {
      shadowOpacityInput.value = String(style.shadowOpacity);
      shadowOpacityValue.textContent = String(style.shadowOpacity);
    }
    bgWheel.setValue(style.backgroundColor);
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

  function setTab(tab) {
    const isKaraoke = tab === 'karaoke';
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

  bindStyleInput(animationSelect, 'change', () => ({ animation: animationSelect.value }));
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
  bindStyleInput(positionXInput, 'input', () => ({ positionX: Number(positionXInput.value) }));
  bindStyleInput(positionYInput, 'input', () => ({ positionY: Number(positionYInput.value) }));
  bindStyleInput(baseColorInput, 'input', () => ({ baseColor: baseColorInput.value }));
  bindStyleInput(highlightColorInput, 'input', () => ({ highlightColor: highlightColorInput.value }));
  bindStyleInput(boxColorInput, 'input', () => ({ boxColor: boxColorInput.value }));
  bindStyleInput(boxOpacityInput, 'input', () => ({ boxOpacity: Number(boxOpacityInput.value) }));
  bindStyleInput(boxPadXInput, 'input', () => ({ boxPaddingX: Number(boxPadXInput.value) }));
  bindStyleInput(boxPadYInput, 'input', () => ({ boxPaddingY: Number(boxPadYInput.value) }));
  bindStyleInput(boxRadiusInput, 'input', () => ({ boxRadius: Number(boxRadiusInput.value) }));
  bindStyleInput(boxOffsetXInput, 'input', () => ({ boxOffsetX: Number(boxOffsetXInput.value) }));
  bindStyleInput(boxOffsetYInput, 'input', () => ({ boxOffsetY: Number(boxOffsetYInput.value) }));
  bindStyleInput(popScaleInput, 'input', () => ({ popScale: Number(popScaleInput.value) }));
  bindStyleInput(outlineColorInput, 'input', () => ({ outlineColor: outlineColorInput.value }));
  bindStyleInput(strokeEnabledInput, 'change', () => ({
    outlineWidth: strokeEnabledInput.checked ? Math.max(1, lastNonZeroStroke) : 0
  }));
  bindStyleInput(outlineWidthInput, 'input', () => ({ outlineWidth: Number(outlineWidthInput.value) }));
  bindStyleInput(textBgEnabledInput, 'change', () => ({ textBgEnabled: textBgEnabledInput.checked }));
  bindStyleInput(textBgColorInput, 'input', () => ({ textBgColor: textBgColorInput.value }));
  bindStyleInput(textBgOpacityInput, 'input', () => ({ textBgOpacity: Number(textBgOpacityInput.value) }));
  bindStyleInput(textBgPaddingInput, 'input', () => ({ textBgPadding: Number(textBgPaddingInput.value) }));
  bindStyleInput(textBgRadiusInput, 'input', () => ({ textBgRadius: Number(textBgRadiusInput.value) }));
  bindStyleInput(shadowEnabledInput, 'change', () => ({
    shadowDepth: shadowEnabledInput.checked ? Math.max(1, lastNonZeroShadow) : 0
  }));
  bindStyleInput(shadowColorInput, 'input', () => ({ shadowColor: shadowColorInput.value }));
  bindStyleInput(shadowDepthInput, 'input', () => ({ shadowDepth: Number(shadowDepthInput.value) }));
  bindStyleInput(shadowOpacityInput, 'input', () => ({ shadowOpacity: Number(shadowOpacityInput.value) }));
  bindStyleInput(fpsSelect, 'change', () => ({ fps: Number(fpsSelect.value) }));
  bindStyleInput(includeAudioInput, 'change', () => ({ includeAudio: includeAudioInput.checked }));

  backdropToggle?.addEventListener('click', (event) => {
    const button = event.target.closest('button[data-backdrop]');
    if (!button) return;
    backdrop = button.dataset.backdrop;
    syncControlsFromStyle();
    pushStyleUpdate();
  });

  function updateExportUi() {
    const ready = Boolean(currentResult?.previewToken && currentCues().length);
    exportBtn.disabled = exporting || !ready;
    if (exportAsBtn) exportAsBtn.disabled = exporting || !ready;
    if (cancelBtn) cancelBtn.hidden = !exporting;
    if (progressWrap) progressWrap.hidden = !exporting && !progressLabel.textContent;
    if (openOutputBtn) openOutputBtn.hidden = exporting || !lastExportedPath;
  }

  window.caps.onKaraokeExportProgress?.((progress) => {
    if (!exporting || progress.previewToken !== currentResult?.previewToken) return;
    if (Number.isFinite(progress.percent)) {
      progressBar.value = Math.min(100, Math.max(0, progress.percent));
      progressLabel.textContent = `Rendering Custom Caption MP4… ${Math.floor(progress.percent)}%`;
    } else {
      progressBar.removeAttribute('value');
      progressLabel.textContent = 'Rendering Custom Caption MP4…';
    }
  });

  async function runExport(choosePath = false) {
    if (exporting || !currentResult?.previewToken) return;
    const cues = currentCues();
    if (!cues.length) return;

    let outputPath;
    if (choosePath) {
      outputPath = await window.caps.selectKaraokeOutput?.(timeline?.suggestedKaraokePath);
      if (!outputPath) return;
    }

    exporting = true;
    lastExportedPath = null;
    progressBar.value = 0;
    progressLabel.textContent = 'Preparing Custom Caption MP4…';
    updateExportUi();

    try {
      const needsMetrics = style.animation === 'highlight-box' || style.textBgEnabled;
      const wordMetrics = needsMetrics ? measureCueWordMetrics(cues, style) : undefined;
      const exported = await window.caps.exportKaraokeMp4({
        previewToken: currentResult.previewToken,
        outputPath,
        orientation: activeOrientation,
        style,
        cues,
        wordMetrics
      });
      lastExportedPath = exported.outputPath;
      progressBar.value = 100;
      const fileName = exported.outputPath.split(/[\\/]/).pop();
      progressLabel.textContent = `Exported ${fileName}`;
      onToast(`Saved ${fileName}`);
    } catch (error) {
      if (error?.code === 'CANCELLED') {
        progressLabel.textContent = 'Karaoke export cancelled.';
      } else {
        progressLabel.textContent = `Export failed: ${error?.message ?? 'Unknown error.'}`;
      }
    } finally {
      exporting = false;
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

  return {
    async open(result) {
      currentResult = result;
      lastExportedPath = result?.karaokeOutputPath ?? null;
      progressLabel.textContent = lastExportedPath
        ? `Exported ${lastExportedPath.split(/[\\/]/).pop()}`
        : '';
      timeline = null;
      if (result?.previewToken && window.caps.getKaraokeTimeline) {
        try {
          timeline = await window.caps.getKaraokeTimeline(result.previewToken);
        } catch {
          timeline = null;
        }
      }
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
    setStyle(nextStyle) {
      style = normalizeKaraokeStyle(nextStyle);
      syncControlsFromStyle();
      preview.update({ style });
    },
    getStyle() {
      return { ...style };
    },
    resetTab() {
      playerControls?.clearVirtualTimeline?.();
      setTab('captions');
    }
  };
}
