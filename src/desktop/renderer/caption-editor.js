import { exportSrt } from '../../exporters/srt.js';
import { captionTimingError } from '../../captions/timing.js';
import { captionFits, captionLayout, characterCount } from '../../captions/layout.js';
import { clampWordsToRange, reconcileCueWords } from '../../captions/word-timing.js';
import { assistedMoveWords, assistedSplitCue, canExtendOrShorten, cloneCue, computeCueMetrics, computeInsertTiming, deleteCues, emptyCueIndex, extendOrShortenCue, formatCuesAsPlainText, formatCuesAsSrtBlocks, hydrateWorkingCues, insertCueAfter, insertCueBefore, isContiguousSelection, mergeCues, splitCueAtOffset, splitTokenCount } from '../../captions/cue-mutations.js';
import { msToTimestamp, timestampToMs } from '../../model.js';
import { createCaptionContextMenu } from './caption-context-menu.js';
import { openAssistedMoveDialog, openAssistedSplitDialog, openInsertSubtitleDialog } from './caption-edit-dialogs.js';
import { createEditorHistory } from './editor-history.js';
import { createPlaybackFollower } from './playback-follow.js';
import { reviewDecision } from './review-dialog.js';

const timestamp = ms => msToTimestamp(ms).replace(',', '.');

export const OPTIONAL_COLUMNS = Object.freeze([
  { key: 'start', label: 'Start' },
  { key: 'end', label: 'End' },
  { key: 'duration', label: 'Duration' },
  { key: 'cps', label: 'CPS' },
  { key: 'cpl', label: 'CPL' },
  { key: 'gap', label: 'Gap' }
]);

export function parseEditableTimestamp(value) {
  const trimmed = String(value ?? '').trim();
  try { return timestampToMs(trimmed); } catch { /* fall through to flexible parsing */ }
  const match = /^(?:(\d{1,2}):)?(\d{1,2}):(\d{1,2})(?:[,.](\d{1,3}))?$/.exec(trimmed)
    ?? /^()()(\d+)(?:[,.](\d{1,3}))?$/.exec(trimmed);
  if (!match) throw new Error(`Invalid timestamp: ${value}`);
  const hours = match[1] ? Number(match[1]) : 0;
  const minutes = match[2] ? Number(match[2]) : 0;
  const seconds = Number(match[3]);
  const millis = match[4] ? Number(match[4].padEnd(3, '0')) : 0;
  if (match[2] && (minutes > 59 || seconds > 59)) throw new Error(`Invalid timestamp: ${value}`);
  const total = (((hours * 60 + minutes) * 60) + seconds) * 1000 + millis;
  if (!Number.isFinite(total) || total < 0 || total >= 100 * 60 * 60 * 1000) throw new Error(`Invalid timestamp: ${value}`);
  return total;
}

function renderSeek(button, cue) {
  const { field } = button.dataset;
  const ms = cue[field];
  button.textContent = `${Math.floor(ms / 60000)}:${timestamp(ms).slice(-6)}`;
  button.setAttribute('aria-label', `Seek to ${field} of caption ${cue.index} at ${timestamp(ms)}`);
}

function serializeCuesForSave(cues) {
  return cues.map((cue, idx) => ({
    index: idx + 1,
    start: Math.round(cue.start),
    end: Math.round(cue.end),
    text: String(cue.text ?? '').trim().replace(/\r\n?/g, '\n'),
    words: Array.isArray(cue.words) && cue.words.length
      ? cue.words.map((word) => ({ text: word.text, start: Math.round(word.start), end: Math.round(word.end) }))
      : undefined
  }));
}

function cuesDirtyAgainstSaved(session) {
  if (!session?.loaded) return false;
  if (session.draftTimes.size > 0) return true;
  if (session.cues.length !== session.savedCues.length) return true;
  for (let i = 0; i < session.cues.length; i += 1) {
    const a = session.cues[i];
    const b = session.savedCues[i];
    if (a.start !== b.start || a.end !== b.end || a.text !== b.text) return true;
    if ((a.words?.length ?? 0) !== (b.words?.length ?? 0)) return true;
    for (let j = 0; j < (a.words?.length ?? 0); j += 1) {
      if (a.words[j].text !== b.words[j].text || a.words[j].start !== b.words[j].start || a.words[j].end !== b.words[j].end) return true;
    }
  }
  return false;
}

function countChanges(session) {
  if (!session?.loaded) return 0;
  let count = Math.abs(session.cues.length - session.savedCues.length);
  const minLen = Math.min(session.cues.length, session.savedCues.length);
  for (let i = 0; i < minLen; i += 1) {
    const a = session.cues[i];
    const b = session.savedCues[i];
    if (a.start !== b.start || a.end !== b.end || a.text !== b.text || session.draftTimes.has(a.id)) count += 1;
  }
  return Math.max(count, cuesDirtyAgainstSaved(session) ? 1 : 0);
}

export function createCaptionEditor(refresh, followPage = () => {}, onCuesChanged = () => {}, onCaptionsUpdated = () => {}, options = {}) {
  const $ = (selector) => document.querySelector(selector);
  const video = $('#caption-video');
  const overlay = $('#video-caption');
  const save = $('#save-captions');
  const reloadButton = $('#reload-captions');
  const status = $('#editor-status');
  const contextMenuEl = $('#caption-context-menu');
  const contextMenu = contextMenuEl ? createCaptionContextMenu(contextMenuEl) : null;
  const sessions = new Map();
  let active;
  let epoch = 0;
  let saving = false;
  let currentResult;
  let proxyAttempted = false;
  let savedTimer;
  const follower = createPlaybackFollower($('.preview .table-wrap'));
  let requestedPage;

  const getLayout = () => options.getLayout?.() ?? currentResult?.layout ?? captionLayout();
  const getTiming = () => options.getTiming?.() ?? { minDurationMs: 100, bridgeGapMs: 80 };
  const getColumns = () => options.getColumns?.() ?? { start: true, end: true, duration: false, cps: false, cpl: false, gap: false };
  const notifyToast = (msg) => options.onToast?.(msg);
  const isTextInputFocused = (target = document.activeElement) => Boolean(
    target?.closest?.('textarea, input, select, [contenteditable="true"]')
  );

  function snapshotOf(session) {
    return {
      cues: session.cues.map(cloneCue),
      selectedIds: [...session.selectedIds],
      primaryId: session.primaryId,
      anchorId: session.anchorId
    };
  }

  function cueIndexById(session, id) {
    return session?.cues?.findIndex((cue) => cue.id === id) ?? -1;
  }

  function selectedCuesInOrder(session = active) {
    if (!session) return [];
    return session.cues.filter((cue) => session.selectedIds.has(cue.id));
  }

  function primaryCue(session = active) {
    if (!session?.cues?.length) return null;
    const byPrimary = session.primaryId ? session.cues.find((c) => c.id === session.primaryId) : null;
    if (byPrimary) return byPrimary;
    return selectedCuesInOrder(session)[0] ?? null;
  }

  reloadButton.addEventListener('click', async () => {
    const result = currentResult;
    const session = active;
    if (!result || !session || saving) return;
    session.history?.flushPending();
    if (session.dirty && await reviewDecision({ title: 'Discard your changes?', message: 'This restores the captions from the saved file.', choices: [['discard', 'Discard'], ['cancel', 'Keep editing']] }) !== 'discard') return;
    if (currentResult !== result || active !== session || saving) return;
    session.history?.dispose();
    sessions.delete(result.previewToken);
    if (await editor.open(result, { reload: true }) && currentResult === result) {
      onCaptionsUpdated();
      refresh({ preserveScroll: false });
    }
  });

  function feedback() {
    const dirty = Boolean(active?.dirty);
    const changeCount = active ? countChanges(active) : 0;
    save.disabled = saving || !active?.loaded || !dirty || Boolean(active.timingError);
    status.dataset.state = saving ? 'saving' : !active?.loaded ? 'loading' : active.timingError ? 'error' : dirty ? 'unsaved' : 'saved';
    save.querySelector('[data-save-label]').textContent = saving ? 'Saving…' : 'Save changes';
    save.dataset.tooltip = active?.timingError ? 'Fix caption timing or empty text before saving'
      : save.disabled && !saving ? 'No changes to save' : 'Save changes (Ctrl+S)';
    reloadButton.hidden = !active;
    reloadButton.disabled = saving;
    reloadButton.textContent = dirty ? 'Discard' : 'Reload SRT';
    status.textContent = saving ? 'Saving corrections…' : !active?.loaded ? 'Loading captions…' : active.timingError
      || (dirty ? `${changeCount} unsaved ${changeCount === 1 ? 'change' : 'changes'}` : 'All changes saved');
    onCuesChanged();
  }

  function updateTiming(session) {
    session.timingError = undefined;
    session.playback = session.cues;
    session.playbackById = new Map(session.cues.map((cue) => [cue.id, cue]));
    session.dirty = cuesDirtyAgainstSaved(session);

    for (const cue of session.cues) {
      const draft = session.draftTimes.get(cue.id);
      if (!draft) continue;
      for (const field of ['start', 'end']) {
        if (draft[field] === undefined) continue;
        try { parseEditableTimestamp(draft[field]); }
        catch {
          session.timingError = `Enter a valid ${field} time for caption ${cue.index} (e.g. 00:00:01.200 or 0:01.200).`;
          return;
        }
      }
    }

    if (!session.cues.length) {
      session.timingError = 'At least one caption must remain in the file.';
      return;
    }

    const emptyIdx = emptyCueIndex(session.cues);
    if (emptyIdx > 0) {
      session.timingError = `Caption ${emptyIdx} cannot be empty.`;
      return;
    }

    const timingErr = captionTimingError(session.cues);
    if (timingErr) {
      session.timingError = timingErr;
    }
  }

  function applyRowSelection(row, selected, isPrimary, focus) {
    if (!row) return;
    row.classList.toggle('cue-selected', selected);
    row.classList.toggle('cue-primary', isPrimary);
    row.setAttribute('aria-selected', String(selected));
    row.tabIndex = isPrimary ? 0 : -1;
    const input = row.querySelector('textarea');
    if (input) {
      input.readOnly = !isPrimary;
      input.tabIndex = isPrimary ? 0 : -1;
    }
    for (const time of row.querySelectorAll('.cue-time')) {
      time.hidden = !isPrimary;
    }
    if (isPrimary && focus) row.focus({ preventScroll: true });
  }

  function syncSelectionDom(session = active, { focusPrimary = false } = {}) {
    if (!session) return;
    for (const row of document.querySelectorAll('#preview-body tr[data-cue-id]')) {
      const id = row.dataset.cueId;
      const selected = session.selectedIds.has(id);
      const isPrimary = session.primaryId === id;
      applyRowSelection(row, selected, isPrimary, focusPrimary && isPrimary);
    }
  }

  function seekToCue(cue) {
    if (!cue) return;
    if (currentResult?.mediaUrl) video.currentTime = cue.start / 1000;
    else video.dispatchEvent(new CustomEvent('caps-virtual-seek', { detail: { seconds: cue.start / 1000 } }));
  }

  function selectCue(cueId, { seek = false, focus = false, mode = 'replace' } = {}) {
    const session = active;
    if (!session || !cueId) return;
    const targetIdx = cueIndexById(session, cueId);
    if (targetIdx < 0) return;

    if (mode === 'toggle') {
      if (session.selectedIds.has(cueId)) {
        if (session.selectedIds.size > 1) {
          session.selectedIds.delete(cueId);
          if (session.primaryId === cueId) {
            session.primaryId = selectedCuesInOrder(session)[0]?.id;
          }
        }
      } else {
        session.selectedIds.add(cueId);
        session.primaryId = cueId;
        session.anchorId ??= cueId;
      }
    } else if (mode === 'range') {
      const anchorIdx = cueIndexById(session, session.anchorId ?? session.primaryId ?? cueId);
      const from = Math.min(anchorIdx < 0 ? targetIdx : anchorIdx, targetIdx);
      const to = Math.max(anchorIdx < 0 ? targetIdx : anchorIdx, targetIdx);
      session.selectedIds.clear();
      const visibleIds = new Set([...document.querySelectorAll('#preview-body tr[data-cue-id]')].map((tr) => tr.dataset.cueId));
      for (let i = from; i <= to; i += 1) {
        const id = session.cues[i].id;
        if (!visibleIds.size || visibleIds.has(id)) session.selectedIds.add(id);
      }
      session.primaryId = cueId;
    } else {
      session.selectedIds.clear();
      session.selectedIds.add(cueId);
      session.primaryId = cueId;
      session.anchorId = cueId;
    }

    syncSelectionDom(session, { focusPrimary: focus });
    if (seek) seekToCue(session.cues[targetIdx]);
  }

  function selectAllVisible() {
    const session = active;
    if (!session?.cues?.length) return;
    const rows = [...document.querySelectorAll('#preview-body tr[data-cue-id]')];
    const ids = rows.length ? rows.map((tr) => tr.dataset.cueId) : session.cues.map((c) => c.id);
    if (!ids.length) return;
    session.selectedIds = new Set(ids);
    session.primaryId = session.primaryId && session.selectedIds.has(session.primaryId) ? session.primaryId : ids[0];
    session.anchorId = ids[0];
    syncSelectionDom(session);
  }

  function playingCue() {
    const time = currentResult?.mediaUrl
      ? video.currentTime * 1000
      : (Number(video.dataset?.virtualTime) || 0) * 1000;
    const cues = active?.playback ?? [];
    let low = 0, high = cues.length - 1, found = -1;
    while (low <= high) {
      const mid = (low + high) >>> 1;
      if (cues[mid].start <= time) { found = mid; low = mid + 1; } else high = mid - 1;
    }
    const cue = cues[found];
    return cue && time < cue.end ? cue : null;
  }

  function sync() {
    const current = playingCue();
    overlay.textContent = current ? current.text : '';
    let currentRow;
    for (const row of document.querySelectorAll('#preview-body tr[data-cue-id]')) {
      const playing = row.dataset.cueId === current?.id;
      row.classList.toggle('cue-playing', playing);
      if (playing) row.setAttribute('aria-current', 'true'); else row.removeAttribute('aria-current');
      if (playing) currentRow = row;
    }
    const editing = isTextInputFocused();
    if (current && !video.paused && !editing && !contextMenu?.isOpen() && follower.allowed()) {
      if (currentRow) {
        requestedPage = undefined;
        selectCue(current.id);
        follower.follow(currentRow);
      } else if (requestedPage !== current.id) {
        requestedPage = current.id;
        followPage(current.id);
      }
    }
  }

  function restoreFromSnapshot(snapshot, { focusPrimary = false } = {}) {
    const session = active;
    if (!session || !snapshot) return;
    session.cues = snapshot.cues.map(cloneCue);
    session.draftTimes.clear();
    session.selectedIds = new Set(snapshot.selectedIds.filter((id) => session.cues.some((c) => c.id === id)));
    session.primaryId = session.cues.some((c) => c.id === snapshot.primaryId)
      ? snapshot.primaryId
      : session.cues[0]?.id;
    session.anchorId = session.cues.some((c) => c.id === snapshot.anchorId)
      ? snapshot.anchorId
      : session.primaryId;
    if (!session.selectedIds.size && session.primaryId) session.selectedIds.add(session.primaryId);
    updateTiming(session);
    feedback();
    refresh({ preserveScroll: true });
    if (session.primaryId) {
      followPage(session.primaryId);
      syncSelectionDom(session, { focusPrimary });
    }
    sync();
  }

  function applyMutation(mutationResult, { focusText = false, focusRow = true, toast } = {}) {
    const session = active;
    if (!session) return false;
    if (mutationResult?.error) {
      status.dataset.state = 'error';
      status.textContent = mutationResult.error;
      notifyToast(mutationResult.error);
      return false;
    }

    session.history?.flushPending();
    session.cues = mutationResult.cues;
    session.draftTimes.clear();
    session.selectedIds = new Set(mutationResult.selectedIds ?? []);
    session.primaryId = mutationResult.primaryId ?? mutationResult.selectedIds?.[0] ?? session.cues[0]?.id;
    session.anchorId = session.primaryId;
    session.history?.commit(snapshotOf(session));

    const query = String(options.getSearchQuery?.() ?? '').trim().toLowerCase();
    if (query && session.primaryId) {
      const target = session.cues.find((c) => c.id === session.primaryId);
      if (target && !target.text.toLowerCase().includes(query)) {
        options.clearSearch?.();
        notifyToast('Search cleared to show updated caption.');
      }
    }

    updateTiming(session);
    feedback();
    refresh({ preserveScroll: true });
    if (session.primaryId) {
      followPage(session.primaryId);
      syncSelectionDom(session, { focusPrimary: !focusText && focusRow });
      if (focusText) {
        const row = document.querySelector(`#preview-body tr[data-cue-id="${session.primaryId}"]`);
        const textarea = row?.querySelector('textarea');
        if (textarea) {
          textarea.readOnly = false;
          textarea.focus({ preventScroll: false });
          textarea.select?.();
        }
      }
    }
    sync();
    if (toast) notifyToast(toast);
    return true;
  }

  function computeMenuState(session = active) {
    if (!session?.loaded || !session.cues.length) return null;
    const selected = selectedCuesInOrder(session);
    const count = selected.length;
    const primary = primaryCue(session);
    const primaryIdx = primary ? cueIndexById(session, primary.id) : -1;
    const contiguous = isContiguousSelection(session.cues, session.selectedIds);
    const total = session.cues.length;
    const single = count === 1 && primaryIdx >= 0;

    return {
      count,
      primary,
      primaryIdx,
      contiguous,
      canDelete: count > 0 && count < total,
      canInsert: single,
      canSplit: single && characterCount(String(primary.text ?? '').trim()) >= 2,
      canAssistedSplit: single && splitTokenCount(primary.text) >= 2,
      canAssistedMove: (single && total >= 2) || (count === 2 && contiguous),
      canMergeBefore: single && primaryIdx > 0,
      canMergeAfter: single && primaryIdx < total - 1,
      canMergeSelected: count >= 2 && contiguous,
      canExtendBefore: single && canExtendOrShorten(session.cues, primary.id, 'before'),
      canExtendAfter: single && canExtendOrShorten(session.cues, primary.id, 'after'),
      canCopy: count > 0
    };
  }

  function resolveMovePair(session = active) {
    const selected = selectedCuesInOrder(session);
    if (selected.length === 2 && isContiguousSelection(session.cues, session.selectedIds)) {
      return [selected[0], selected[1]];
    }
    const primary = primaryCue(session);
    if (!primary || session.cues.length < 2) return null;
    const idx = cueIndexById(session, primary.id);
    if (idx < session.cues.length - 1) return [session.cues[idx], session.cues[idx + 1]];
    return [session.cues[idx - 1], session.cues[idx]];
  }

  async function runAction(actionId) {
    const session = active;
    if (!session?.loaded || saving) return false;
    const state = computeMenuState(session);
    if (!state) return false;
    const layout = getLayout();
    const timing = getTiming();

    switch (actionId) {
      case 'delete':
        if (!state.canDelete) return false;
        return applyMutation(deleteCues(session.cues, session.selectedIds));

      case 'insert-before':
        if (!state.canInsert) return false;
        return applyMutation(insertCueBefore(session.cues, state.primary.id, { timing }), { focusText: true });

      case 'insert-after':
        if (!state.canInsert) return false;
        return applyMutation(insertCueAfter(session.cues, state.primary.id, { timing }), { focusText: true });

      case 'insert-after-dialog': {
        if (!state.canInsert) return false;
        const slot = computeInsertTiming(session.cues, state.primaryIdx, 'after', timing);
        const dialog = $('#insert-subtitle-dialog');
        const values = await openInsertSubtitleDialog({
          dialog,
          defaultStart: slot.start,
          defaultEnd: slot.end,
          parseTimestamp: parseEditableTimestamp,
          layout
        });
        if (!values || active !== session) return false;
        return applyMutation(insertCueAfter(session.cues, state.primary.id, { timing, ...values }));
      }

      case 'split-line': {
        if (!state.canSplit) return false;
        const activeEl = document.activeElement;
        const row = activeEl?.closest?.('tr[data-cue-id]');
        const isEditingThis = activeEl?.tagName === 'TEXTAREA' && row?.dataset.cueId === state.primary.id;
        const offset = isEditingThis ? activeEl.selectionStart : undefined;
        return applyMutation(splitCueAtOffset(session.cues, state.primary.id, offset, layout));
      }

      case 'assisted-split': {
        if (!state.canAssistedSplit) return false;
        const dialog = $('#assisted-split-dialog');
        const picked = await openAssistedSplitDialog({ dialog, cue: state.primary, layout });
        if (!picked || active !== session) return false;
        return applyMutation(assistedSplitCue(session.cues, state.primary.id, picked.splitAfterWordIndex, layout));
      }

      case 'assisted-move': {
        if (!state.canAssistedMove) return false;
        const pair = resolveMovePair(session);
        if (!pair) return false;
        const dialog = $('#assisted-move-dialog');
        const choice = await openAssistedMoveDialog({
          dialog,
          cues: session.cues,
          leftId: pair[0].id,
          rightId: pair[1].id,
          layout
        });
        if (!choice || active !== session) return false;
        return applyMutation(assistedMoveWords(session.cues, pair[0].id, pair[1].id, choice.direction, choice.count));
      }

      case 'shuttle-left':
      case 'shuttle-right': {
        const pair = resolveMovePair(session);
        if (!pair) return false;
        const direction = actionId === 'shuttle-left' ? 'left' : 'right';
        const res = assistedMoveWords(session.cues, pair[0].id, pair[1].id, direction, 1);
        if (res.error) {
          notifyToast(res.error);
          return false;
        }
        return applyMutation({ ...res, selectedIds: [state.primary.id], primaryId: state.primary.id }, { focusRow: true });
      }

      case 'merge-before':
        if (!state.canMergeBefore) return false;
        return applyMutation(mergeCues(session.cues, [session.cues[state.primaryIdx - 1].id, state.primary.id]));

      case 'merge-after':
        if (!state.canMergeAfter) return false;
        return applyMutation(mergeCues(session.cues, [state.primary.id, session.cues[state.primaryIdx + 1].id]));

      case 'merge-selected':
        if (!state.canMergeSelected) return false;
        return applyMutation(mergeCues(session.cues, selectedCuesInOrder(session).map((c) => c.id)));

      case 'extend-before':
        if (!state.canExtendBefore) return false;
        return applyMutation(extendOrShortenCue(session.cues, state.primary.id, 'before'));

      case 'extend-after':
        if (!state.canExtendAfter) return false;
        return applyMutation(extendOrShortenCue(session.cues, state.primary.id, 'after'));

      case 'copy-srt': {
        if (!state.canCopy) return false;
        const text = formatCuesAsSrtBlocks(selectedCuesInOrder(session));
        await window.caps.copyText?.(text);
        notifyToast(state.count === 1 ? 'Copied caption with timestamps.' : `Copied ${state.count} captions with timestamps.`);
        return true;
      }

      case 'copy-text': {
        if (!state.canCopy) return false;
        const text = formatCuesAsPlainText(selectedCuesInOrder(session));
        await window.caps.copyText?.(text);
        notifyToast(state.count === 1 ? 'Copied caption text.' : `Copied ${state.count} caption lines.`);
        return true;
      }

      default:
        return false;
    }
  }

  function buildContextMenuItems(state) {
    const items = [
      { id: 'insert-before', label: 'Insert before', shortcut: 'Shift+Ins', disabled: !state.canInsert },
      { id: 'insert-after', label: 'Insert after', shortcut: 'Ins', disabled: !state.canInsert },
      { id: 'insert-after-dialog', label: 'Insert subtitle after current line…', shortcut: 'Ctrl+Shift+I', disabled: !state.canInsert },
      { type: 'separator' },
      { id: 'split-line', label: 'Split line', shortcut: 'Ctrl+Enter', disabled: !state.canSplit },
      { id: 'assisted-split', label: 'Assisted split…', shortcut: 'Alt+S', disabled: !state.canAssistedSplit },
      { id: 'assisted-move', label: 'Assisted move…', shortcut: 'Alt+M', disabled: !state.canAssistedMove },
      { type: 'separator' }
    ];

    if (state.canMergeSelected) {
      items.push({ id: 'merge-selected', label: `Merge ${state.count} selected lines`, shortcut: 'Ctrl+M', disabled: false });
    } else {
      items.push(
        { id: 'merge-before', label: 'Merge with line before', shortcut: 'Ctrl+Shift+M', disabled: !state.canMergeBefore },
        { id: 'merge-after', label: 'Merge with line after', shortcut: 'Ctrl+M', disabled: !state.canMergeAfter }
      );
    }

    items.push(
      { id: 'extend-before', label: 'Extend/shorten to line before', shortcut: 'Alt+[', disabled: !state.canExtendBefore },
      { id: 'extend-after', label: 'Extend/shorten to line after', shortcut: 'Alt+]', disabled: !state.canExtendAfter },
      { type: 'separator' },
      { id: 'copy-srt', label: 'Copy to clipboard', shortcut: 'Ctrl+Shift+C', disabled: !state.canCopy },
      { id: 'copy-text', label: 'Copy text to clipboard', shortcut: 'Ctrl+C', disabled: !state.canCopy },
      { type: 'columns', label: 'Column' },
      { type: 'separator' },
      { id: 'delete', label: state.count > 1 ? `Delete (${state.count})` : 'Delete', shortcut: 'Del', disabled: !state.canDelete, danger: true }
    );
    return items;
  }

  function openMenuAt(x, y, { columnsOnly = false, returnFocus } = {}) {
    if (!contextMenu || !active?.loaded) return;
    const cols = getColumns();
    const columnDefs = OPTIONAL_COLUMNS.map((col) => ({
      key: col.key,
      label: col.label,
      visible: Boolean(cols[col.key])
    }));
    const state = computeMenuState(active);
    if (!columnsOnly && !state) return;

    contextMenu.open({
      x,
      y,
      columnsOnly,
      items: columnsOnly ? [] : buildContextMenuItems(state),
      columns: columnDefs,
      returnFocus,
      onAction: (id) => { void runAction(id); },
      onToggleColumn: (key, visible) => {
        options.onToggleColumn?.(key, visible);
      }
    });
  }

  function undo() {
    const session = active;
    if (!session?.history || saving) return false;
    const prev = session.history.undo();
    if (!prev) return false;
    restoreFromSnapshot(prev, { focusPrimary: !isTextInputFocused() });
    return true;
  }

  function redo() {
    const session = active;
    if (!session?.history || saving) return false;
    const next = session.history.redo();
    if (!next) return false;
    restoreFromSnapshot(next, { focusPrimary: !isTextInputFocused() });
    return true;
  }

  video.addEventListener('timeupdate', sync);
  video.addEventListener('seeked', sync);
  video.addEventListener('play', sync);
  video.addEventListener('caps-virtual-time', sync);
  window.caps.onMediaPreviewProgress?.(progress => {
    if (progress.previewToken !== currentResult?.previewToken) return;
    $('#media-status').hidden = false;
    $('#media-status').textContent = `Creating compatible preview${Number.isFinite(progress.percent) ? ': ' + Math.floor(progress.percent) + '%' : '…'}`;
  });
  video.addEventListener('error', async () => {
    if (!currentResult?.mediaUrl || proxyAttempted) return;
    proxyAttempted = true;
    $('#media-status').hidden = false;
    const token = epoch, result = currentResult;
    $('#media-status').textContent = 'This codec cannot play here. Creating an H.264/AAC preview…';
    try {
      if (!window.caps.createMediaPreview) throw Error('Compatible preview is unavailable.');
      const url = await window.caps.createMediaPreview(result.previewToken);
      if (token !== epoch) return;
      video.src = url; video.load();
      $('#media-status').textContent = 'Compatible preview ready';
    } catch (error) { if (token === epoch) $('#media-status').textContent = `${error.message} Caption editing is still available.`; }
  });

  async function saveCorrections() {
    const session = active;
    if (!session?.loaded || saving) return;
    session.history?.flushPending();
    updateTiming(session);
    if (!session.dirty || session.timingError) {
      feedback();
      return;
    }
    const submittedCues = serializeCuesForSave(session.cues);
    const submittedKey = JSON.stringify(submittedCues);
    clearTimeout(savedTimer);
    saving = true; feedback();
    let saveError;
    try {
      const result = await window.caps.saveCaptions({
        previewToken: session.token,
        original: session.original,
        cues: submittedCues
      });
      session.original = result.original;
      session.savedCues = submittedCues.map((cue, idx) => ({
        ...cue,
        id: session.cues[idx]?.id ?? `saved-${idx + 1}`,
        words: cue.words ? cue.words.map((w) => ({ ...w })) : []
      }));
      // Normalize committed cues only if user didn't edit further while save was in flight.
      if (JSON.stringify(serializeCuesForSave(session.cues)) === submittedKey) {
        session.cues = session.cues.map((cue, idx) => ({
          ...cue,
          index: idx + 1,
          text: submittedCues[idx].text,
          start: submittedCues[idx].start,
          end: submittedCues[idx].end
        }));
      }
    } catch (error) {
      saveError = error;
    }
    updateTiming(session);
    saving = false;
    feedback();
    if (active !== session) return;
    if (saveError) {
      status.dataset.state = 'error';
      status.textContent = `Could not save: ${saveError.message}`;
      if (!save.disabled) save.querySelector('[data-save-label]').textContent = 'Retry save';
    } else {
      onCaptionsUpdated();
      refresh({ preserveScroll: true });
      sync();
      if (!session.dirty) {
        status.textContent = 'Saved';
        clearTimeout(savedTimer);
        savedTimer = setTimeout(feedback, 1800);
      }
    }
  }

  save.addEventListener('click', saveCorrections);

  const tableHead = $('.preview thead');
  tableHead?.addEventListener('contextmenu', (event) => {
    if (!active?.loaded) return;
    event.preventDefault();
    openMenuAt(event.clientX, event.clientY, { columnsOnly: true, returnFocus: document.activeElement });
  });

  document.addEventListener('keydown', (event) => {
    if ($('#completed-view')?.hidden || document.body?.classList?.contains('settings-open') || document.querySelector('dialog[open]')) return;
    if (contextMenu?.isOpen()) return;
    const mod = event.ctrlKey || event.metaKey;
    const key = event.key.toLowerCase();

    if (mod && !event.shiftKey && !event.altKey && key === 's') {
      event.preventDefault();
      void saveCorrections();
      return;
    }
    if (mod && !event.shiftKey && !event.altKey && key === 'f') {
      event.preventDefault();
      $('#preview-search')?.focus();
      return;
    }

    const captionsPane = $('#review-captions-pane');
    if (captionsPane?.hidden || !active?.loaded) return;
    const inSearch = document.activeElement?.id === 'preview-search';
    if (inSearch) return;
    const editing = isTextInputFocused();

    // Unified Undo / Redo anywhere in Captions pane.
    if (mod && !event.altKey && key === 'z') {
      event.preventDefault();
      if (event.shiftKey) redo(); else undo();
      return;
    }
    if (mod && !event.shiftKey && !event.altKey && key === 'y') {
      event.preventDefault();
      redo();
      return;
    }

    // Shortcuts available in both Row Mode and Edit Mode.
    if (mod && event.shiftKey && !event.altKey && key === 'i') {
      event.preventDefault();
      void runAction('insert-after-dialog');
      return;
    }
    if (mod && event.shiftKey && !event.altKey && key === 'c') {
      event.preventDefault();
      void runAction('copy-srt');
      return;
    }
    if (mod && !event.shiftKey && !event.altKey && event.key === 'Enter') {
      event.preventDefault();
      void runAction('split-line');
      return;
    }
    if (event.altKey && !mod && !event.shiftKey && key === 's') {
      event.preventDefault();
      void runAction('assisted-split');
      return;
    }
    if (event.altKey && !mod && !event.shiftKey && key === 'm') {
      event.preventDefault();
      void runAction('assisted-move');
      return;
    }
    if (mod && !event.altKey && key === 'm') {
      event.preventDefault();
      const state = computeMenuState(active);
      if (state?.canMergeSelected) void runAction('merge-selected');
      else void runAction(event.shiftKey ? 'merge-before' : 'merge-after');
      return;
    }
    if (event.altKey && !mod && !event.shiftKey && event.key === '[') {
      event.preventDefault();
      void runAction('extend-before');
      return;
    }
    if (event.altKey && !mod && !event.shiftKey && event.key === ']') {
      event.preventDefault();
      void runAction('extend-after');
      return;
    }
    if (event.altKey && !mod && event.key === 'Enter') {
      event.preventDefault();
      void runAction(event.shiftKey ? 'insert-before' : 'insert-after');
      return;
    }

    if (editing) return;

    // Row Mode only shortcuts.
    if (mod && !event.shiftKey && !event.altKey && key === 'a') {
      const inList = document.activeElement?.closest?.('.table-wrap');
      if (inList) {
        event.preventDefault();
        selectAllVisible();
      }
      return;
    }
    if (mod && !event.shiftKey && !event.altKey && key === 'c') {
      if (active.selectedIds.size) {
        event.preventDefault();
        void runAction('copy-text');
      }
      return;
    }
    if (!mod && !event.altKey && event.key === 'Delete') {
      if (active.selectedIds.size) {
        event.preventDefault();
        void runAction('delete');
      }
      return;
    }
    if (!mod && !event.altKey && event.key === 'Insert') {
      event.preventDefault();
      void runAction(event.shiftKey ? 'insert-before' : 'insert-after');
      return;
    }
    if (event.altKey && !mod && !event.shiftKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
      event.preventDefault();
      void runAction(event.key === 'ArrowLeft' ? 'shuttle-left' : 'shuttle-right');
      return;
    }
    if ((event.key === 'ContextMenu') || (event.shiftKey && event.key === 'F10')) {
      const primary = primaryCue(active);
      const row = primary ? document.querySelector(`#preview-body tr[data-cue-id="${primary.id}"]`) : null;
      if (row) {
        event.preventDefault();
        const rect = row.getBoundingClientRect();
        openMenuAt(rect.left + Math.min(rect.width / 2, 220), rect.top + rect.height / 2, { returnFocus: row });
      }
    }
  });

  window.addEventListener('beforeunload', (event) => {
    if (saving || [...sessions.values()].some((session) => session.dirty)) {
      event.preventDefault(); event.returnValue = '';
    }
  });

  function updateRowMetrics(row, cue, session) {
    const idx = cueIndexById(session, cue.id);
    const nextCue = idx >= 0 ? session.cues[idx + 1] : null;
    const metrics = computeCueMetrics(cue, nextCue, getLayout());

    const durCell = row.querySelector('td[data-col="duration"]');
    if (durCell) durCell.textContent = metrics.durationLabel;
    const cpsCell = row.querySelector('td[data-col="cps"]');
    if (cpsCell) {
      cpsCell.textContent = metrics.cpsLabel;
      cpsCell.classList.toggle('metric-warn', metrics.cpsWarning);
    }
    const cplCell = row.querySelector('td[data-col="cpl"]');
    if (cplCell) {
      cplCell.textContent = metrics.cplLabel;
      cplCell.classList.toggle('metric-warn', metrics.cplWarning);
      cplCell.title = `${metrics.cpl} / ${metrics.cplLimit} characters`;
    }
    const gapCell = row.querySelector('td[data-col="gap"]');
    if (gapCell) {
      gapCell.textContent = metrics.gapLabel;
      gapCell.classList.toggle('metric-danger', metrics.gapWarning);
    }
  }

  function updateRowWarning(row, cue) {
    const trimmed = String(cue.text ?? '').trim();
    const wordCount = trimmed ? trimmed.split(/\s+/).length : 0;
    const layout = getLayout();
    const unusual = Boolean(trimmed) && (wordCount > 5 || !captionFits(trimmed, layout));
    row.classList.toggle('warning-row', unusual);
    row.classList.toggle('cue-empty', !trimmed);
    row.title = !trimmed
      ? 'Caption text is required before saving.'
      : unusual
        ? (!/\s/u.test(trimmed)
          ? 'This word exceeds the selected caption limit and was kept intact. Review its fit in your video editor.'
          : 'This caption exceeds the estimated line fit or five-word target.')
        : '';
  }

  function patchRow(row, cue, result) {
    const session = sessions.get(result?.previewToken ?? active?.token);
    if (!session) return;
    const liveCue = session.cues.find((c) => c.id === cue.id) ?? cue;
    row.dataset.cue = liveCue.index;
    row.dataset.cueId = liveCue.id;

    const indexCell = row.querySelector('td[data-col="index"]') ?? row.children[0];
    if (indexCell) indexCell.textContent = String(liveCue.index);

    for (const field of ['start', 'end']) {
      const seek = row.querySelector(`.cue-seek[data-field="${field}"]`);
      const time = row.querySelector(`.cue-time[data-field="${field}"]`);
      if (seek) renderSeek(seek, liveCue);
      if (time && document.activeElement !== time) {
        const draftVal = session.draftTimes.get(liveCue.id)?.[field];
        time.value = draftVal !== undefined ? draftVal : timestamp(liveCue[field]);
        time.setAttribute('aria-label', `${field === 'start' ? 'Start' : 'End'} time for caption ${liveCue.index} (HH:MM:SS.mmm)`);
      }
    }

    const input = row.querySelector('textarea.caption-text');
    if (input) {
      if (document.activeElement !== input && input.value !== liveCue.text) {
        input.value = liveCue.text;
      }
      input.setAttribute('aria-label', `Caption ${liveCue.index}`);
    }

    const deleteButton = row.querySelector('.cue-delete');
    if (deleteButton) {
      deleteButton.setAttribute('aria-label', `Delete caption ${liveCue.index}`);
      deleteButton.disabled = session.cues.length <= 1;
    }

    updateRowMetrics(row, liveCue, session);
    updateRowWarning(row, liveCue);

    const selected = session.selectedIds.has(liveCue.id);
    const isPrimary = session.primaryId === liveCue.id;
    applyRowSelection(row, selected, isPrimary, false);
    row.classList.toggle('cue-playing', liveCue.id === playingCue()?.id);
  }

  const editor = {
    async open(result, { reload = false } = {}) {
      currentResult = result;
      contextMenu?.close();
      const token = ++epoch;
      proxyAttempted = false;
      video.pause();
      follower.resume(); requestedPage = undefined;
      overlay.textContent = '';
      for (const [key, existing] of sessions) {
        if (key !== result.previewToken && !existing.dirty) {
          existing.history?.dispose();
          sessions.delete(key);
        }
      }
      let session = sessions.get(result.previewToken);
      if (!session || reload) {
        session?.history?.dispose();
        session = {
          token: result.previewToken,
          cues: [],
          savedCues: [],
          original: '',
          draftTimes: new Map(),
          loaded: false,
          history: null,
          selectedIds: new Set(),
          primaryId: undefined,
          anchorId: undefined,
          dirty: false
        };
        sessions.set(result.previewToken, session);
      }
      active = session;
      video.removeAttribute('src');
      if (result.mediaUrl) video.src = result.mediaUrl;
      $('.playback-panel').classList.toggle('subtitle-only', !result.mediaUrl);
      const audio = result.mediaKind === 'audio';
      $('#caption-player').classList.toggle('audio-only', audio);
      $('#audio-placeholder').hidden = !audio;
      video.load();
      $('#media-status').textContent = '';
      $('#media-status').hidden = true;
      feedback();
      if (session.loaded && !reload) return true;
      try {
        const rawCues = [];
        let page;
        do {
          page = await window.caps.getPreview({ previewToken: session.token, offset: rawCues.length, limit: 200, reload: reload && !rawCues.length });
          if (token !== epoch) return;
          rawCues.push(...page.cues);
        } while (rawCues.length < page.total && page.cues.length);

        let baseWordCues = [];
        if (window.caps.getKaraokeTimeline) {
          try {
            const timeline = await window.caps.getKaraokeTimeline(session.token);
            if (token !== epoch) return;
            baseWordCues = timeline?.cues ?? [];
          } catch { /* fall back to synthesized words */ }
        }

        const hydrated = hydrateWorkingCues(rawCues, baseWordCues);
        session.cues = hydrated;
        session.savedCues = hydrated.map(cloneCue);
        session.original = exportSrt(rawCues);
        session.loaded = true;
        session.selectedIds = new Set();
        session.primaryId = undefined;
        session.anchorId = undefined;
        session.history = createEditorHistory(snapshotOf(session));
        updateTiming(session);
        feedback();
        sync();
        return true;
      } catch (error) {
        if (token === epoch) status.textContent = `Could not load editor: ${error.message}`;
      }
    },

    getDisplayCues(query = '', previewToken = active?.token) {
      const session = sessions.get(previewToken);
      if (!session?.loaded) return { cues: [], matches: 0, total: 0 };
      const normalized = String(query ?? '').trim().toLowerCase();
      if (!normalized) {
        return { cues: session.cues, matches: session.cues.length, total: session.cues.length };
      }
      const filtered = session.cues.filter((cue) => cue.text.toLowerCase().includes(normalized));
      return { cues: filtered, matches: filtered.length, total: session.cues.length };
    },

    decorate(row, cue, result) {
      const session = sessions.get(result?.previewToken ?? active?.token);
      if (!session) return;
      const cueId = cue.id;
      row.dataset.cue = cue.index;
      row.dataset.cueId = cueId;
      const getLiveCue = () => session.cues.find((c) => c.id === cueId) ?? cue;

      for (const field of ['start', 'end']) {
        const timeCell = row.querySelector(`td[data-col="${field}"]`) ?? row.children[field === 'start' ? 1 : 2];
        const seek = document.createElement('button');
        const time = document.createElement('input');
        time.type = 'text'; time.className = 'cue-time'; time.spellcheck = false;
        time.dataset.field = field;
        seek.type = 'button'; seek.className = 'cue-seek';
        seek.dataset.field = field;

        seek.addEventListener('click', (event) => {
          event.stopPropagation();
          const live = getLiveCue();
          selectCue(live.id, { seek: false, mode: 'replace' });
          follower.resume();
          if (result?.mediaUrl) video.currentTime = live[field] / 1000;
          else video.dispatchEvent(new CustomEvent('caps-virtual-seek', { detail: { seconds: live[field] / 1000 } }));
          sync();
          time.focus?.();
        });

        time.addEventListener('input', () => {
          const live = getLiveCue();
          let parsed;
          let valid = true;
          try { parsed = parseEditableTimestamp(time.value); } catch { valid = false; }
          time.setAttribute('aria-invalid', String(!valid));
          if (valid) {
            const draft = session.draftTimes.get(live.id);
            if (draft) {
              delete draft[field];
              if (!Object.keys(draft).length) session.draftTimes.delete(live.id);
            }
            live[field] = parsed;
            if (live.words.length) {
              live.words = clampWordsToRange(live.words, live.start, live.end);
            }
            renderSeek(seek, live);
            updateRowMetrics(row, live, session);
            const idx = cueIndexById(session, live.id);
            if (idx > 0) {
              const prevRow = document.querySelector(`#preview-body tr[data-cue-id="${session.cues[idx - 1].id}"]`);
              if (prevRow) updateRowMetrics(prevRow, session.cues[idx - 1], session);
            }
            session.history?.stageInline(snapshotOf(session));
          } else {
            session.draftTimes.set(live.id, { ...session.draftTimes.get(live.id), [field]: time.value });
          }
          updateTiming(session);
          feedback();
          sync();
        });

        time.addEventListener('blur', () => {
          const live = getLiveCue();
          try {
            const parsed = parseEditableTimestamp(time.value);
            const normalized = timestamp(parsed);
            if (time.value !== normalized) time.value = normalized;
            time.setAttribute('aria-invalid', 'false');
            const draft = session.draftTimes.get(live.id);
            if (draft) {
              delete draft[field];
              if (!Object.keys(draft).length) session.draftTimes.delete(live.id);
            }
            if (live[field] !== parsed) {
              live[field] = parsed;
              if (live.words.length) live.words = clampWordsToRange(live.words, live.start, live.end);
            }
            session.history?.flushPending();
            updateTiming(session);
            feedback();
          } catch { /* keep invalid text for user correction */ }
        });

        timeCell.replaceChildren(seek, time);
      }

      const input = document.createElement('textarea');
      input.rows = 1; input.className = 'caption-text'; input.maxLength = 10000;
      input.value = cue.text;

      const deleteButton = document.createElement('button');
      deleteButton.type = 'button';
      deleteButton.className = 'ghost cue-delete';
      deleteButton.textContent = 'Delete';
      deleteButton.addEventListener('click', (event) => {
        event.stopPropagation();
        const live = getLiveCue();
        applyMutation(deleteCues(session.cues, [live.id]));
      });

      row.addEventListener('focus', () => {
        const live = getLiveCue();
        if (session.primaryId !== live.id) selectCue(live.id, { mode: 'replace' });
      });

      row.addEventListener('click', (event) => {
        if (event.target.closest('.cue-seek, .cue-time, .cue-delete')) return;
        const live = getLiveCue();
        const mode = event.shiftKey ? 'range' : (event.ctrlKey || event.metaKey) ? 'toggle' : 'replace';
        selectCue(live.id, { seek: mode === 'replace', mode });
        if (mode === 'replace' && event.target === input) input.focus();
      });

      row.addEventListener('contextmenu', (event) => {
        if (event.target.closest('input.cue-time')) return;
        event.preventDefault();
        const live = getLiveCue();
        if (!session.selectedIds.has(live.id)) {
          selectCue(live.id, { seek: false, mode: 'replace' });
        } else {
          session.primaryId = live.id;
          syncSelectionDom(session);
        }
        openMenuAt(event.clientX, event.clientY, { returnFocus: row });
      });

      row.addEventListener('keydown', (event) => {
        if (event.target !== row && event.key !== 'Escape') return;
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          session.history?.flushPending();
          row.focus();
          return;
        }
        if (event.key === 'Enter' && !event.altKey && !event.ctrlKey && !event.metaKey) {
          event.preventDefault();
          input.focus();
          return;
        }
        if (['ArrowUp', 'ArrowDown'].includes(event.key) && !event.altKey && !event.ctrlKey && !event.metaKey) {
          event.preventDefault();
          event.stopPropagation();
          const rows = [...$('#preview-body').querySelectorAll('tr[data-cue-id]')];
          const next = rows[rows.indexOf(row) + (event.key === 'ArrowDown' ? 1 : -1)];
          if (next) {
            const mode = event.shiftKey ? 'range' : 'replace';
            selectCue(next.dataset.cueId, { seek: !event.shiftKey, focus: true, mode });
            next.scrollIntoView({ block: 'nearest' });
          }
        }
      });

      input.addEventListener('input', () => {
        const live = getLiveCue();
        input.style.height = '0px';
        const border = getComputedStyle(input);
        input.style.height = `${input.scrollHeight + parseFloat(border.borderTopWidth) + parseFloat(border.borderBottomWidth)}px`;
        live.text = input.value;
        live.words = reconcileCueWords(live, input.value, live.start, live.end);
        updateRowMetrics(row, live, session);
        updateRowWarning(row, live);
        session.history?.stageInline(snapshotOf(session));
        updateTiming(session);
        feedback();
        sync();
      });

      input.addEventListener('blur', () => {
        session.history?.flushPending();
      });

      const captionCell = row.querySelector('td[data-col="caption"]') ?? row.lastElementChild;
      captionCell.replaceChildren(input, deleteButton);
      patchRow(row, cue, result);
    },

    patchRow,
    runAction,
    undo,
    redo,
    openContextMenuAt: openMenuAt,
    selectCue,
    getMenuState: () => computeMenuState(active),
    syncPlayback: sync,

    getWorkingCues(baseWordCues = [], previewToken = active?.token) {
      const session = sessions.get(previewToken);
      if (!session?.loaded || !session.cues?.length) return [];
      const result = [];
      for (const cue of session.cues) {
        const cleanText = String(cue.text ?? '').trim().replace(/\r\n?/g, '\n');
        if (!cleanText) continue;
        const words = cue.words?.length
          ? cue.words.map((w) => ({ text: w.text, start: w.start, end: w.end }))
          : reconcileCueWords(cue, cleanText, cue.start, cue.end);
        result.push({
          index: result.length + 1,
          start: cue.start,
          end: cue.end,
          text: cleanText,
          words
        });
      }
      return result;
    },

    async reset() {
      if (saving) { status.textContent = 'Wait for the save to finish.'; return false; }
      for (const session of sessions.values()) session.history?.flushPending();
      if ([...sessions.values()].some((session) => session.dirty)) {
        const choice = await reviewDecision({ title: 'Save your changes?', message: 'Save your caption edits before adding another video.', choices: [['save', 'Save'], ['discard', "Don't save"], ['cancel', 'Cancel']] });
        if (choice === 'cancel') return false;
        if (choice === 'save') { await saveCorrections(); if ([...sessions.values()].some((session) => session.dirty)) return false; }
      }
      contextMenu?.close();
      for (const session of sessions.values()) session.history?.dispose();
      ++epoch; sessions.clear(); active = undefined;
      video.pause(); video.removeAttribute('src'); video.load(); overlay.textContent = '';
      return true;
    }
  };
  return editor;
}
