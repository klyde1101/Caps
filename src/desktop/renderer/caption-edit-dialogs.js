// Keyboard-first modal <dialog> flows for Subtitle Edit-style interactive actions:
// 1. Insert subtitle after current line...
// 2. Assisted split...
// 3. Assisted move...

import { msToTimestamp } from '../../model.js';
import { captionLayout } from '../../captions/layout.js';
import { ensureCueWords } from '../../captions/word-timing.js';
import {
  assistedMoveWords,
  computeCueMetrics,
  scoreSplitCandidates
} from '../../captions/cue-mutations.js';

const formatTs = (ms) => msToTimestamp(ms).replace(',', '.');

export function openInsertSubtitleDialog({
  dialog,
  defaultStart,
  defaultEnd,
  parseTimestamp,
  layout = captionLayout()
}) {
  if (!dialog || dialog.open) return Promise.resolve(null);
  const previous = document.activeElement;
  const startInput = dialog.querySelector('#insert-cue-start');
  const endInput = dialog.querySelector('#insert-cue-end');
  const textInput = dialog.querySelector('#insert-cue-text');
  const metricsEl = dialog.querySelector('#insert-cue-metrics');
  const errorEl = dialog.querySelector('#insert-cue-error');
  const submitBtn = dialog.querySelector('#insert-cue-confirm');
  const cancelBtn = dialog.querySelector('#insert-cue-cancel');
  const form = dialog.querySelector('form');

  startInput.value = formatTs(defaultStart);
  endInput.value = formatTs(defaultEnd);
  textInput.value = '';
  errorEl.textContent = '';
  errorEl.hidden = true;

  function validateAndUpdate() {
    let startMs;
    let endMs;
    let err = '';
    try { startMs = parseTimestamp(startInput.value); } catch { err = 'Enter a valid start timestamp.'; }
    if (!err) {
      try { endMs = parseTimestamp(endInput.value); } catch { err = 'Enter a valid end timestamp.'; }
    }
    if (!err && endMs <= startMs) err = 'End time must be after start time.';
    const text = textInput.value.trim().replace(/\r\n?/g, '\n');
    if (!err && !text) err = 'Enter caption text.';
    if (!err && (/[<>]/.test(text) || /\n\s*\n/.test(text) || text.includes('-->'))) {
      err = 'Use plain text without empty lines, tags, or timestamp arrows.';
    }

    if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs) {
      const m = computeCueMetrics({ start: startMs, end: endMs, text }, null, layout);
      metricsEl.textContent = `Duration ${m.durationLabel} · ${m.cpl}/${m.cplLimit} CPL · ${m.cpsLabel} CPS`;
      metricsEl.dataset.warn = String(m.cplWarning || m.cpsWarning);
    } else {
      metricsEl.textContent = '';
      metricsEl.dataset.warn = 'false';
    }

    errorEl.textContent = err;
    errorEl.hidden = !err;
    submitBtn.disabled = Boolean(err);
    return err ? null : { start: startMs, end: endMs, text };
  }

  return new Promise((resolve) => {
    let result = null;
    const onInput = () => validateAndUpdate();
    const onSubmit = (event) => {
      event.preventDefault();
      const valid = validateAndUpdate();
      if (!valid) return;
      result = valid;
      dialog.close();
    };
    const onCancelClick = () => { result = null; dialog.close(); };
    const onTextKeyDown = (event) => {
      if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
        event.preventDefault();
        form.requestSubmit();
      }
    };
    const onClose = () => {
      startInput.removeEventListener('input', onInput);
      endInput.removeEventListener('input', onInput);
      textInput.removeEventListener('input', onInput);
      textInput.removeEventListener('keydown', onTextKeyDown);
      form.removeEventListener('submit', onSubmit);
      cancelBtn.removeEventListener('click', onCancelClick);
      previous?.focus?.({ preventScroll: true });
      resolve(result);
    };

    startInput.addEventListener('input', onInput);
    endInput.addEventListener('input', onInput);
    textInput.addEventListener('input', onInput);
    textInput.addEventListener('keydown', onTextKeyDown);
    form.addEventListener('submit', onSubmit);
    cancelBtn.addEventListener('click', onCancelClick);
    dialog.addEventListener('close', onClose, { once: true });

    validateAndUpdate();
    dialog.showModal();
    textInput.focus();
  });
}

export function openAssistedSplitDialog({
  dialog,
  cue,
  layout = captionLayout()
}) {
  if (!dialog || dialog.open) return Promise.resolve(null);
  const candidates = scoreSplitCandidates(cue, layout);
  if (!candidates.length) return Promise.resolve(null);

  const previous = document.activeElement;
  const words = ensureCueWords(cue);
  const stripEl = dialog.querySelector('#assisted-split-strip');
  const leftPreview = dialog.querySelector('#assisted-split-left');
  const rightPreview = dialog.querySelector('#assisted-split-right');
  const leftMeta = dialog.querySelector('#assisted-split-left-meta');
  const rightMeta = dialog.querySelector('#assisted-split-right-meta');
  const reasonEl = dialog.querySelector('#assisted-split-reason');
  const confirmBtn = dialog.querySelector('#assisted-split-confirm');
  const cancelBtn = dialog.querySelector('#assisted-split-cancel');

  const candidateBySplit = new Map(candidates.map((c) => [c.splitAfterWordIndex, c]));
  const recommendedSplit = candidates[0].splitAfterWordIndex;
  let selectedSplit = recommendedSplit;

  function render() {
    stripEl.replaceChildren();
    for (let i = 0; i < words.length; i += 1) {
      const chip = document.createElement('span');
      chip.className = 'split-word-chip';
      chip.textContent = words[i].text;
      stripEl.append(chip);

      if (i < words.length - 1) {
        const splitPos = i + 1;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `split-divider-btn${splitPos === selectedSplit ? ' selected' : ''}${splitPos === recommendedSplit ? ' recommended' : ''}`;
        btn.setAttribute('aria-pressed', String(splitPos === selectedSplit));
        btn.setAttribute('aria-label', `Split after ${words[i].text}`);
        btn.textContent = splitPos === selectedSplit ? '│' : '·';
        btn.addEventListener('click', () => {
          selectedSplit = splitPos;
          render();
        });
        stripEl.append(btn);
      }
    }

    const active = candidateBySplit.get(selectedSplit);
    if (!active) return;
    leftPreview.textContent = active.leftText;
    rightPreview.textContent = active.rightText;
    leftMeta.textContent = `${formatTs(active.leftStart)} → ${formatTs(active.leftEnd)} · ${active.leftCpl}/${layout.maxCharacters} CPL · ${active.leftCps} CPS`;
    leftMeta.dataset.warn = String(!active.leftFits || active.leftCps > 20);
    rightMeta.textContent = `${formatTs(active.rightStart)} → ${formatTs(active.rightEnd)} · ${active.rightCpl}/${layout.maxCharacters} CPL · ${active.rightCps} CPS`;
    rightMeta.dataset.warn = String(!active.rightFits || active.rightCps > 20);

    const badges = [];
    if (selectedSplit === recommendedSplit) badges.push('Recommended split');
    if (active.pauseGapMs >= 80) badges.push(`${Math.round(active.pauseGapMs)}ms natural pause`);
    reasonEl.textContent = badges.length ? badges.join(' · ') : 'Use ← / → or click a divider to adjust split point.';
  }

  return new Promise((resolve) => {
    let result = null;
    const onConfirm = () => { result = { splitAfterWordIndex: selectedSplit }; dialog.close(); };
    const onCancel = () => { result = null; dialog.close(); };
    const onKeyDown = (event) => {
      if (event.key === 'ArrowLeft') {
        event.preventDefault();
        selectedSplit = Math.max(1, selectedSplit - 1);
        render();
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        selectedSplit = Math.min(words.length - 1, selectedSplit + 1);
        render();
      } else if (event.key === 'Enter' && event.target !== cancelBtn) {
        event.preventDefault();
        onConfirm();
      }
    };
    const onClose = () => {
      confirmBtn.removeEventListener('click', onConfirm);
      cancelBtn.removeEventListener('click', onCancel);
      dialog.removeEventListener('keydown', onKeyDown);
      previous?.focus?.({ preventScroll: true });
      resolve(result);
    };

    confirmBtn.addEventListener('click', onConfirm);
    cancelBtn.addEventListener('click', onCancel);
    dialog.addEventListener('keydown', onKeyDown);
    dialog.addEventListener('close', onClose, { once: true });

    render();
    dialog.showModal();
    confirmBtn.focus();
  });
}

export function openAssistedMoveDialog({
  dialog,
  cues,
  leftId,
  rightId,
  layout = captionLayout()
}) {
  if (!dialog || dialog.open) return Promise.resolve(null);
  const leftIdx = cues.findIndex((c) => c.id === leftId);
  const rightIdx = cues.findIndex((c) => c.id === rightId);
  if (leftIdx < 0 || rightIdx !== leftIdx + 1) return Promise.resolve(null);

  const previous = document.activeElement;
  const leftTitle = dialog.querySelector('#assisted-move-left-title');
  const rightTitle = dialog.querySelector('#assisted-move-right-title');
  const leftTextEl = dialog.querySelector('#assisted-move-left-text');
  const rightTextEl = dialog.querySelector('#assisted-move-right-text');
  const leftMeta = dialog.querySelector('#assisted-move-left-meta');
  const rightMeta = dialog.querySelector('#assisted-move-right-meta');
  const moveLeftBtn = dialog.querySelector('#assisted-move-left-btn');
  const moveRightBtn = dialog.querySelector('#assisted-move-right-btn');
  const confirmBtn = dialog.querySelector('#assisted-move-confirm');
  const cancelBtn = dialog.querySelector('#assisted-move-cancel');

  let workingPair = [cues[leftIdx], cues[rightIdx]];
  let movedSteps = 0;

  function render() {
    const [left, right] = workingPair;
    const leftWords = ensureCueWords(left);
    const rightWords = ensureCueWords(right);
    const lm = computeCueMetrics(left, right, layout);
    const rm = computeCueMetrics(right, null, layout);

    leftTitle.textContent = `Caption #${left.index}`;
    rightTitle.textContent = `Caption #${right.index}`;
    leftTextEl.textContent = left.text;
    rightTextEl.textContent = right.text;
    leftMeta.textContent = `${formatTs(left.start)} → ${formatTs(left.end)} · ${lm.cpl}/${lm.cplLimit} CPL · ${lm.cpsLabel} CPS`;
    leftMeta.dataset.warn = String(lm.cplWarning || lm.cpsWarning);
    rightMeta.textContent = `${formatTs(right.start)} → ${formatTs(right.end)} · ${rm.cpl}/${rm.cplLimit} CPL · ${rm.cpsLabel} CPS`;
    rightMeta.dataset.warn = String(rm.cplWarning || rm.cpsWarning);

    moveRightBtn.disabled = leftWords.length <= 1;
    moveLeftBtn.disabled = rightWords.length <= 1;
    confirmBtn.disabled = movedSteps === 0;
  }

  function step(direction) {
    const res = assistedMoveWords(workingPair, workingPair[0].id, workingPair[1].id, direction, 1);
    if (res.error) return;
    workingPair = res.cues.map((cue, idx) => ({ ...cue, index: workingPair[idx].index }));
    movedSteps += direction === 'right' ? 1 : -1;
    render();
  }

  return new Promise((resolve) => {
    let result = null;
    const onMoveRight = () => step('right');
    const onMoveLeft = () => step('left');
    const onConfirm = () => {
      if (movedSteps === 0) return;
      result = {
        direction: movedSteps > 0 ? 'right' : 'left',
        count: Math.abs(movedSteps)
      };
      dialog.close();
    };
    const onCancel = () => { result = null; dialog.close(); };
    const onKeyDown = (event) => {
      if (event.key === 'ArrowRight') {
        event.preventDefault();
        step('right');
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault();
        step('left');
      } else if (event.key === 'Enter' && event.target !== cancelBtn && event.target !== moveLeftBtn && event.target !== moveRightBtn) {
        event.preventDefault();
        onConfirm();
      }
    };
    const onClose = () => {
      moveRightBtn.removeEventListener('click', onMoveRight);
      moveLeftBtn.removeEventListener('click', onMoveLeft);
      confirmBtn.removeEventListener('click', onConfirm);
      cancelBtn.removeEventListener('click', onCancel);
      dialog.removeEventListener('keydown', onKeyDown);
      previous?.focus?.({ preventScroll: true });
      resolve(result);
    };

    moveRightBtn.addEventListener('click', onMoveRight);
    moveLeftBtn.addEventListener('click', onMoveLeft);
    confirmBtn.addEventListener('click', onConfirm);
    cancelBtn.addEventListener('click', onCancel);
    dialog.addEventListener('keydown', onKeyDown);
    dialog.addEventListener('close', onClose, { once: true });

    render();
    dialog.showModal();
    (moveRightBtn.disabled ? moveLeftBtn : moveRightBtn).focus();
  });
}
