import { exportSrt } from '../../exporters/srt.js';
import { captionTimingError } from '../../captions/timing.js';
import { reconcileCueWords } from '../../captions/word-timing.js';
import { msToTimestamp, timestampToMs } from '../../model.js';
import { createPlaybackFollower } from './playback-follow.js';
import { reviewDecision } from './review-dialog.js';

const timestamp = ms => msToTimestamp(ms).replace(',', '.');
const fieldValue = (cue, field) => field === 'text' ? cue.text : timestamp(cue[field]);

function parseEditableTimestamp(value) {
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

export function createCaptionEditor(refresh, followPage = () => {}, onCuesChanged = () => {}, onCaptionsUpdated = () => {}) {
  const $ = (selector) => document.querySelector(selector);
  const video = $('#caption-video');
  const overlay = $('#video-caption');
  const save = $('#save-captions');
  const reloadButton = $('#reload-captions');
  const status = $('#editor-status');
  const sessions = new Map();
  let active;
  let epoch = 0;
  let saving = false;
  let currentResult;
  let proxyAttempted = false;
  let selectedIndex;
  let savedTimer;
  const follower = createPlaybackFollower($('.preview .table-wrap'));
  let requestedPage;
  reloadButton.addEventListener('click', async () => {
    const result = currentResult;
    const session = active;
    if (!result || !session || saving) return;
    if (session.changes.size && await reviewDecision({ title: 'Discard your changes?', message: 'This restores the captions from the saved file.', choices: [['discard', 'Discard'], ['cancel', 'Keep editing']] }) !== 'discard') return;
    if (currentResult !== result || active !== session || saving) return;
    sessions.delete(result.previewToken);
    if (await editor.open(result, { reload: true }) && currentResult === result) {
      onCaptionsUpdated();
      refresh();
    }
  });

  function feedback() {
    save.disabled = saving || !active?.loaded || !active.changes.size || Boolean(active.timingError);
    status.dataset.state = saving ? 'saving' : !active?.loaded ? 'loading' : active.timingError ? 'error' : active.changes.size ? 'unsaved' : 'saved';
    save.querySelector('[data-save-label]').textContent = saving ? 'Saving…' : 'Save changes';
    save.dataset.tooltip = active?.timingError ? 'Fix caption timing before saving'
      : save.disabled && !saving ? 'No changes to save' : 'Save changes (Ctrl+S)';
    reloadButton.hidden = !active;
    reloadButton.disabled = saving;
    reloadButton.textContent = active?.changes.size ? 'Discard' : 'Reload SRT';
    status.textContent = saving ? 'Saving corrections…' : !active?.loaded ? 'Loading captions…' : active.timingError
      || (active.changes.size ? `${active.changes.size} unsaved ${active.changes.size === 1 ? 'change' : 'changes'}` : 'All changes saved');
    onCuesChanged();
  }

  function updateTiming(session) {
    const cues = [];
    const playbackByIndex = new Map();
    session.playback = session.cues;
    session.playbackByIndex = playbackByIndex;
    session.timingError = undefined;
    let timingChanged = false;
    let hasDeleted = false;
    for (const cue of session.cues) {
      const draft = session.changes.get(cue.index);
      if (draft?.deleted) { hasDeleted = true; continue; }
      const edited = { ...cue };
      if (draft && (draft.start !== undefined || draft.end !== undefined)) {
        for (const field of ['start', 'end']) {
          if (draft[field] === undefined) continue;
          try { edited[field] = parseEditableTimestamp(draft[field]); }
          catch {
            session.timingError = `Enter a valid ${field} time for caption ${cue.index} (e.g. 00:00:01.200 or 0:01.200).`;
            return;
          }
        }
        timingChanged ||= edited.start !== cue.start || edited.end !== cue.end;
      }
      cues.push(edited);
      playbackByIndex.set(cue.index, edited);
    }
    if (!cues.length) {
      session.timingError = 'At least one caption must remain in the file.';
      return;
    }
    if (timingChanged || hasDeleted) session.timingError = captionTimingError(cues);
    if (!session.timingError) session.playback = cues;
  }

  function editField(session, cue, field, value) {
    const draft = { ...session.changes.get(cue.index), [field]: value };
    const original = session.cues[cue.index - 1] ?? cue;
    if (value === fieldValue(original, field) && session.submitted?.get(cue.index)?.[field] === undefined) delete draft[field];
    if (Object.keys(draft).length) session.changes.set(cue.index, draft);
    else session.changes.delete(cue.index);
  }

  function toggleDeleteCue(session, cue, row, deleteButton, input) {
    const existing = session.changes.get(cue.index);
    if (existing?.deleted) {
      const next = { ...existing };
      delete next.deleted;
      if (Object.keys(next).length) session.changes.set(cue.index, next);
      else session.changes.delete(cue.index);
    } else {
      const remaining = session.cues.filter(item => item.index !== cue.index && !session.changes.get(item.index)?.deleted).length;
      if (remaining < 1) {
        status.dataset.state = 'error';
        status.textContent = 'At least one caption must remain in the file.';
        return;
      }
      session.changes.set(cue.index, { ...existing, deleted: true });
    }
    const isDeleted = Boolean(session.changes.get(cue.index)?.deleted);
    row.classList.toggle('cue-deleted', isDeleted);
    row.classList.toggle('cue-edited', session.changes.has(cue.index));
    if (input) input.disabled = isDeleted;
    for (const time of row.querySelectorAll?.('.cue-time') ?? []) time.disabled = isDeleted;
    deleteButton.textContent = isDeleted ? 'Undo' : 'Delete';
    deleteButton.setAttribute('aria-label', isDeleted ? `Restore caption ${cue.index}` : `Delete caption ${cue.index}`);
    updateTiming(session);
    feedback();
    sync();
  }

  function applyRowSelection(row, selected, focus) {
    if (!row) return;
    row.classList.toggle('cue-selected', selected);
    row.setAttribute('aria-selected', String(selected));
    row.tabIndex = selected ? 0 : -1;
    const input = row.querySelector('textarea');
    if (input) { input.readOnly = !selected; input.tabIndex = selected ? 0 : -1; }
    for (const time of row.querySelectorAll('.cue-time')) time.hidden = !selected;
    if (selected && focus) row.focus({ preventScroll: true });
  }

  function selectRow(index, { seek = false, focus = false } = {}) {
    const previousIndex = selectedIndex;
    selectedIndex = index;
    if (previousIndex !== undefined && previousIndex !== index) {
      applyRowSelection(document.querySelector(`#preview-body tr[data-cue="${previousIndex}"]`), false, false);
    }
    const nextRow = index !== undefined ? document.querySelector(`#preview-body tr[data-cue="${index}"]`) : null;
    if (nextRow) {
      applyRowSelection(nextRow, true, focus);
    }
    if (seek) {
      const cue = active?.playbackByIndex?.get(index) ?? active?.playback?.[index - 1];
      if (cue) {
        if (currentResult?.mediaUrl) video.currentTime = cue.start / 1000;
        else video.dispatchEvent(new CustomEvent('caps-virtual-seek', { detail: { seconds: cue.start / 1000 } }));
      }
    }
  }

  function playingCue() {
    const time = currentResult?.mediaUrl
      ? video.currentTime * 1000
      : (Number(video.dataset?.virtualTime) || 0) * 1000;
    const cues = active?.playback ?? [];
    // Binary search keeps playback responsive for long transcripts.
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
    overlay.textContent = current ? active.changes.get(current.index)?.text ?? current.text : '';
    let currentRow;
    for (const row of document.querySelectorAll('#preview-body tr')) {
      const playing = Number(row.dataset.cue) === current?.index;
      row.classList.toggle('cue-playing', playing);
      if (playing) row.setAttribute('aria-current', 'true'); else row.removeAttribute('aria-current');
      if (Number(row.dataset.cue) === current?.index) currentRow = row;
    }
    const editing = document.activeElement?.closest?.('textarea, input, [contenteditable="true"]');
    if (current && !video.paused && !editing && follower.allowed()) {
      if (currentRow) { requestedPage = undefined; selectRow(current.index); follower.follow(currentRow); }
      else if (requestedPage !== current.index) { requestedPage = current.index; followPage(current.index); }
    }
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
    if (!session?.loaded || saving || !session.changes.size || session.timingError) return;
    session.submitted = new Map(session.changes);
    const changes = [...session.submitted].map(([index, draft]) => {
      const change = { index };
      if (draft.deleted) {
        change.deleted = true;
        return change;
      }
      if (draft.text !== undefined) change.text = draft.text;
      for (const field of ['start', 'end']) {
        if (draft[field] !== undefined) change[field] = parseEditableTimestamp(draft[field]);
      }
      return change;
    });
    const deletedIndices = new Set(changes.filter(change => change.deleted).map(change => change.index));
    clearTimeout(savedTimer);
    saving = true; feedback();
    let saveError;
    try {
      const result = await window.caps.saveCaptions({ previewToken: session.token, original: session.original, changes });
      session.original = result.original;
      for (const { index, text, start, end, deleted } of changes) {
        if (deleted) continue;
        const cue = session.cues[index - 1];
        if (text !== undefined) cue.text = text.trim().replace(/\r\n?/g, '\n');
        if (start !== undefined) cue.start = start;
        if (end !== undefined) cue.end = end;
      }
      if (deletedIndices.size) {
        session.cues = session.cues.filter(cue => !deletedIndices.has(cue.index)).map((cue, idx) => ({ ...cue, index: idx + 1 }));
        session.changes.clear();
        selectedIndex = undefined;
      }
    } catch (error) {
      saveError = error;
    }
    if (!deletedIndices.size || saveError) {
      // Keep edits made after the save started, including edits back to the old value.
      for (const [index, draft] of session.changes) {
        const submitted = session.submitted.get(index);
        for (const field of Object.keys(draft)) {
          if (field === 'deleted') {
            if (!saveError && submitted?.deleted) delete draft.deleted;
            continue;
          }
          if (draft[field] === fieldValue(session.cues[index - 1], field)
            || (!saveError && draft[field] === submitted?.[field])) delete draft[field];
        }
        if (!Object.keys(draft).length) session.changes.delete(index);
      }
    }
    session.submitted = undefined;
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
      refresh(); sync();
      if (!session.changes.size) { status.textContent = 'Saved'; clearTimeout(savedTimer); savedTimer = setTimeout(feedback, 1800); }
    }
  }
  save.addEventListener('click', saveCorrections);
  document.addEventListener('keydown', event => {
    if ($('#completed-view').hidden || document.body.classList.contains('settings-open') || document.querySelector('dialog[open]')) return;
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') { event.preventDefault(); void saveCorrections(); }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') { event.preventDefault(); $('#preview-search').focus(); }
  });

  window.addEventListener('beforeunload', (event) => {
    if (saving || [...sessions.values()].some((session) => session.changes.size)) {
      event.preventDefault(); event.returnValue = '';
    }
  });

  const editor = {
    async open(result, { reload = false } = {}) {
      currentResult = result;
      selectedIndex = undefined;
      const token = ++epoch;
      proxyAttempted = false;
      video.pause();
      follower.resume(); requestedPage = undefined;
      overlay.textContent = '';
      for (const [key, existing] of sessions) {
        if (key !== result.previewToken && !existing.changes.size) sessions.delete(key);
      }
      let session = sessions.get(result.previewToken);
      if (!session) {
        session = { token: result.previewToken, cues: [], changes: new Map(), loaded: false };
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
        const cues = [];
        let page;
        do {
          page = await window.caps.getPreview({ previewToken: session.token, offset: cues.length, limit: 200, reload: reload && !cues.length });
          if (token !== epoch) return;
          cues.push(...page.cues);
        } while (cues.length < page.total && page.cues.length);
        session.cues = cues;
        session.original = exportSrt(cues);
        session.loaded = true;
        updateTiming(session);
        feedback(); sync();
        return true;
      } catch (error) {
        if (token === epoch) status.textContent = `Could not load editor: ${error.message}`;
      }
    },

    decorate(row, cue, result) {
      const session = sessions.get(result.previewToken);
      if (!session) return;
      row.dataset.cue = cue.index;
      const isDeleted = Boolean(session.changes.get(cue.index)?.deleted);
      for (const [column, field] of [[1, 'start'], [2, 'end']]) {
        const timeCell = row.children[column];
        const seek = document.createElement('button');
        const time = document.createElement('input');
        time.type = 'text'; time.className = 'cue-time'; time.spellcheck = false;
        time.setAttribute('aria-label', `${field === 'start' ? 'Start' : 'End'} time for caption ${cue.index} (HH:MM:SS.mmm)`);
        time.value = session.changes.get(cue.index)?.[field] ?? fieldValue(cue, field);
        time.hidden = selectedIndex !== cue.index;
        time.disabled = isDeleted;
        seek.type = 'button'; seek.className = 'cue-seek';
        seek.dataset.field = field;
        const seekTime = () => (session.playbackByIndex?.get(cue.index) ?? session.playback?.[cue.index - 1] ?? cue)[field];
        renderSeek(seek, session.playbackByIndex?.get(cue.index) ?? session.playback?.[cue.index - 1] ?? cue);
        seek.addEventListener('click', () => {
          selectRow(cue.index);
          follower.resume();
          if (result.mediaUrl) video.currentTime = seekTime() / 1000;
          sync();
          if (!isDeleted) time.focus?.();
        });
        time.addEventListener('input', () => {
          let valid = true;
          try { parseEditableTimestamp(time.value); } catch { valid = false; }
          time.setAttribute('aria-invalid', String(!valid));
          editField(session, cue, field, time.value);
          updateTiming(session);
          for (const button of document.querySelectorAll('#preview-body .cue-seek')) {
            const index = Number(button.closest('tr').dataset.cue);
            const preview = session.playbackByIndex?.get(index) ?? session.playback[index - 1];
            if (preview) renderSeek(button, preview);
          }
          row.classList.toggle('cue-edited', session.changes.has(cue.index));
          feedback(); sync();
        });
        time.addEventListener('blur', () => {
          try {
            const normalized = timestamp(parseEditableTimestamp(time.value));
            if (time.value !== normalized) {
              time.value = normalized;
              editField(session, cue, field, normalized);
              updateTiming(session);
              feedback();
            }
            time.setAttribute('aria-invalid', 'false');
          } catch { /* keep invalid input so user can fix it */ }
        });
        timeCell.replaceChildren(seek, time);
      }
      const input = document.createElement('textarea');
      input.rows = 1; input.className = 'caption-text'; input.maxLength = 10000;
      input.setAttribute('aria-label', `Caption ${cue.index}`);
      input.value = session.changes.get(cue.index)?.text ?? cue.text;
      input.readOnly = selectedIndex !== cue.index; input.tabIndex = selectedIndex === cue.index ? 0 : -1;
      input.disabled = isDeleted;
      const deleteButton = document.createElement('button');
      deleteButton.type = 'button';
      deleteButton.className = 'ghost cue-delete';
      deleteButton.textContent = isDeleted ? 'Undo' : 'Delete';
      deleteButton.setAttribute('aria-label', isDeleted ? `Restore caption ${cue.index}` : `Delete caption ${cue.index}`);
      deleteButton.addEventListener('click', (event) => {
        event.stopPropagation();
        toggleDeleteCue(session, cue, row, deleteButton, input);
      });
      row.classList.toggle('cue-selected', selectedIndex === cue.index);
      row.classList.toggle('cue-deleted', isDeleted);
      row.setAttribute('aria-selected', String(selectedIndex === cue.index)); row.tabIndex = selectedIndex === cue.index ? 0 : -1;
      row.addEventListener('focus', () => { if (selectedIndex !== cue.index) selectRow(cue.index); });
      row.addEventListener('click', event => { if (event.target.closest('.cue-seek, .cue-time, .cue-delete')) return; selectRow(cue.index, { seek: true }); if (event.target === input && !input.disabled) input.focus(); });
      row.addEventListener('keydown', event => {
        if (event.target !== row && event.key !== 'Escape') return;
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); row.focus(); }
        if (event.key === 'Enter' && !input.disabled) { event.preventDefault(); input.focus(); }
        if (['ArrowUp', 'ArrowDown'].includes(event.key)) {
          event.preventDefault(); event.stopPropagation();
          const rows = [...$('#preview-body').querySelectorAll('tr[data-cue]')];
          const next = rows[rows.indexOf(row) + (event.key === 'ArrowDown' ? 1 : -1)];
          if (next) { selectRow(Number(next.dataset.cue), { seek: true, focus: true }); next.scrollIntoView({ block: 'nearest' }); }
        }
      });
      input.addEventListener('input', () => {
        input.style.height = '0px';
        const border = getComputedStyle(input);
        input.style.height = `${input.scrollHeight + parseFloat(border.borderTopWidth) + parseFloat(border.borderBottomWidth)}px`;
        editField(session, cue, 'text', input.value);
        row.classList.toggle('cue-edited', session.changes.has(cue.index));
        feedback(); sync();
      });
      row.classList.toggle('cue-edited', session.changes.has(cue.index));
      row.lastElementChild.replaceChildren(input, deleteButton);
      row.classList.toggle('cue-playing', cue.index === playingCue()?.index);
    },

    syncPlayback: sync,
    getWorkingCues(baseWordCues = [], previewToken = active?.token) {
      const session = sessions.get(previewToken);
      if (!session?.loaded || !session.cues?.length) return [];
      const playbackByIndex = new Map((session.playback ?? session.cues).map((cue) => [cue.index, cue]));
      const wordMap = new Map((baseWordCues ?? []).map((cue, idx) => [cue.index ?? (idx + 1), cue]));
      const result = [];
      for (const cue of session.cues) {
        const draft = session.changes.get(cue.index);
        if (draft?.deleted) continue;
        const timed = playbackByIndex.get(cue.index) ?? cue;
        const nextText = (draft?.text !== undefined ? draft.text : cue.text).trim().replace(/\r\n?/g, '\n');
        if (!nextText) continue;
        const baseWordCue = wordMap.get(cue.index) ?? cue;
        const words = reconcileCueWords(baseWordCue, nextText, timed.start, timed.end);
        result.push({
          index: result.length + 1,
          start: timed.start,
          end: timed.end,
          text: nextText,
          words
        });
      }
      return result;
    },
    async reset() {
      if (saving) { status.textContent = 'Wait for the save to finish.'; return false; }
      if ([...sessions.values()].some((session) => session.changes.size)) {
        const choice = await reviewDecision({ title: 'Save your changes?', message: 'Save your caption edits before adding another video.', choices: [['save', 'Save'], ['discard', "Don't save"], ['cancel', 'Cancel']] });
        if (choice === 'cancel') return false;
        if (choice === 'save') { await saveCorrections(); if ([...sessions.values()].some(session => session.changes.size)) return false; }
      }
      ++epoch; sessions.clear(); active = undefined;
      video.pause(); video.removeAttribute('src'); video.load(); overlay.textContent = '';
      return true;
    }
  };
  return editor;
}
