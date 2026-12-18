const DEFAULT_NOTICE_CHUNK_SIZE = 80_000;

export function sliceNoticeChunks(text, chunkSize = DEFAULT_NOTICE_CHUNK_SIZE) {
  const source = String(text ?? '');
  if (!source.length) return [];
  const limit = Math.max(1, Number(chunkSize) || DEFAULT_NOTICE_CHUNK_SIZE);
  const chunks = [];
  let offset = 0;
  while (offset < source.length) {
    let end = Math.min(source.length, offset + limit);
    if (end < source.length) {
      const newline = source.lastIndexOf('\n', end);
      if (newline > offset) {
        chunks.push(source.slice(offset, newline));
        offset = newline + 1;
        continue;
      }
    }
    chunks.push(source.slice(offset, end));
    offset = end;
  }
  return chunks;
}

export function formatBytes(bytes) {
  const value = Number(bytes) || 0;
  if (value <= 0) return '0 B';
  if (value < 1024) return `${value} B`;
  if (value < 1024 ** 2) return `${(value / 1024).toFixed(1)} KB`;
  if (value < 1024 ** 3) return `${(value / 1024 ** 2).toFixed(1)} MB`;
  return `${(value / 1024 ** 3).toFixed(2)} GB`;
}

function formatDate(iso) {
  if (typeof iso !== 'string' || !iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

function formatCheckedAt(iso) {
  if (typeof iso !== 'string' || !iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return `Last checked: ${date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}`;
}

export function mountUpdatesAndLegal(api, root = document, { noticeChunkSize = DEFAULT_NOTICE_CHUNK_SIZE } = {}) {
  const $ = selector => root.querySelector(selector);
  const toggle = $('#automatic-updates'), check = $('#check-app-update'), status = $('#app-update-status');
  const progress = $('#app-update-progress'), documentChoice = $('#legal-document'), content = $('#legal-document-content');
  const downloadBtn = $('#download-app-update'), cancelBtn = $('#cancel-app-update'), restartBtn = $('#restart-app-update');
  const releaseBtn = $('#open-release-page'), progressWrap = $('#app-update-progress-wrap'), progressDetail = $('#app-update-progress-detail');
  const lastChecked = $('#app-update-last-checked'), bgError = $('#app-update-bg-error');
  const noticeBox = $('#app-update-notice'), noticeText = $('#app-update-notice-text'), dismissNoticeBtn = $('#dismiss-app-update-notice');
  const notesCard = $('#app-update-notes-card'), notesTitle = $('#app-update-notes-title'), notesDate = $('#app-update-notes-date'), notesBody = $('#app-update-notes-body');
  const updatePill = $('#update-pill'), updatePillLabel = $('#update-pill-label'), tabBadge = $('#settings-updates-badge');
  let latestReleaseUrl = '';

  function updatePillState(state) {
    if (!updatePill && !tabBadge) return;
    let pillState = '';
    let pillText = '';
    if (state.state === 'ready') {
      pillState = 'ready';
      pillText = state.availableVersion ? `Restart to update (${state.availableVersion})` : 'Update ready';
    } else if (state.state === 'available') {
      pillState = 'available';
      pillText = state.availableVersion ? `Update ${state.availableVersion}` : 'Update available';
    } else if (state.state === 'error') {
      pillState = 'error';
      pillText = state.requiresFullInstaller ? 'Update needs installer' : 'Update issue';
    } else if (state.notice?.kind === 'installed') {
      pillState = 'installed';
      pillText = state.notice.version ? `Updated to ${state.notice.version}` : 'Caps updated';
    } else if (state.notice?.kind === 'error') {
      pillState = 'error';
      pillText = 'Update issue';
    }
    const visible = Boolean(pillState);
    if (updatePill) {
      updatePill.hidden = !visible;
      if (visible) {
        updatePill.setAttribute('data-state', pillState);
        if (updatePillLabel) updatePillLabel.textContent = pillText;
      }
    }
    if (tabBadge) tabBadge.hidden = !visible;
  }

  function render(state) {
    if (!state) return;
    toggle.checked = state.automatic !== false;
    $('#app-update-version').textContent = `Caps ${state.version}`;
    status.textContent = state.message;
    latestReleaseUrl = state.releaseUrl || '';

    const isBusy = state.state === 'checking' || state.state === 'downloading';
    const isDownloading = state.state === 'downloading';
    const isAvailable = state.state === 'available';
    const isReady = state.state === 'ready';
    const canRetryDownload = state.state === 'error' && Boolean(state.availableVersion) && !state.requiresFullInstaller;

    check.disabled = isBusy || isReady;
    check.textContent = state.state === 'error' && !state.requiresFullInstaller ? 'Retry check' : 'Check for updates';

    if (downloadBtn) {
      downloadBtn.hidden = !(isAvailable || canRetryDownload);
      downloadBtn.disabled = isBusy;
      downloadBtn.textContent = canRetryDownload ? 'Retry download' : 'Download update';
    }
    if (cancelBtn) {
      cancelBtn.hidden = !isDownloading;
      cancelBtn.disabled = !isDownloading;
    }
    if (restartBtn) {
      restartBtn.hidden = !isReady;
      restartBtn.disabled = !isReady;
    }
    if (releaseBtn) {
      releaseBtn.hidden = !latestReleaseUrl;
      releaseBtn.className = state.requiresFullInstaller ? 'primary' : 'ghost';
      releaseBtn.textContent = state.requiresFullInstaller ? 'Download full installer' : 'Open release page';
    }

    progress.hidden = !isDownloading;
    progress.value = state.percent || 0;
    if (progressWrap) progressWrap.hidden = !isDownloading;
    if (progressDetail) {
      if (isDownloading && state.bytesTotal > 0) {
        progressDetail.textContent = `${formatBytes(state.bytesDownloaded)} / ${formatBytes(state.bytesTotal)} · ${state.percent || 0}%`;
      } else {
        progressDetail.textContent = isDownloading ? `${state.percent || 0}%` : '';
      }
    }

    if (lastChecked) {
      const checkedLabel = formatCheckedAt(state.lastCheckedAt);
      lastChecked.hidden = !checkedLabel;
      lastChecked.textContent = checkedLabel;
    }
    if (bgError) {
      bgError.hidden = !state.backgroundError;
      bgError.textContent = state.backgroundError || '';
    }
    if (noticeBox) {
      const hasNotice = Boolean(state.notice?.message);
      noticeBox.hidden = !hasNotice;
      if (hasNotice) {
        noticeBox.setAttribute('data-kind', state.notice.kind || 'installed');
        if (noticeText) noticeText.textContent = state.notice.message;
      }
    }
    if (notesCard) {
      const hasNotes = Boolean(state.availableVersion && (state.releaseNotes || state.publishedAt));
      notesCard.hidden = !hasNotes;
      if (hasNotes) {
        if (notesTitle) notesTitle.textContent = `What's new in Caps ${state.availableVersion}`;
        if (notesDate) notesDate.textContent = formatDate(state.publishedAt);
        if (notesBody) notesBody.textContent = state.releaseNotes || 'See the GitHub release page for details.';
      }
    }
    updatePillState(state);
  }

  check.addEventListener('click', async () => {
    check.disabled = true;
    try { render(await api.checkAppUpdate()); }
    catch (error) { status.textContent = error.message; check.disabled = false; }
  });
  downloadBtn?.addEventListener('click', async () => {
    downloadBtn.disabled = true;
    try { render(await api.downloadAppUpdate()); }
    catch (error) { status.textContent = error.message; downloadBtn.disabled = false; }
  });
  cancelBtn?.addEventListener('click', async () => {
    cancelBtn.disabled = true;
    try { render(await api.cancelAppUpdate()); }
    catch (error) { status.textContent = error.message; cancelBtn.disabled = false; }
  });
  restartBtn?.addEventListener('click', async () => {
    restartBtn.disabled = true;
    try { await api.restartForUpdate(); }
    catch (error) { status.textContent = error.message; restartBtn.disabled = false; }
  });
  dismissNoticeBtn?.addEventListener('click', async () => {
    dismissNoticeBtn.disabled = true;
    try { render(await api.dismissAppUpdateNotice()); }
    catch (error) { status.textContent = error.message; }
    finally { dismissNoticeBtn.disabled = false; }
  });
  releaseBtn?.addEventListener('click', async () => {
    if (!latestReleaseUrl || !api.openReleasePage) return;
    try { await api.openReleasePage(latestReleaseUrl); }
    catch (error) { status.textContent = error.message; }
  });
  toggle.addEventListener('change', async () => {
    const automatic = toggle.checked; toggle.disabled = true;
    try { render(await api.setAutoUpdate(automatic)); }
    catch (error) { toggle.checked = !automatic; status.textContent = error.message; }
    finally { toggle.disabled = false; }
  });
  api.onAppUpdate?.(render);
  void api.getAppUpdate?.().then(render).catch(error => { status.textContent = error.message; });
  let request = 0;
  async function loadDocument() {
    const current = ++request;
    content.setAttribute('aria-busy', 'true');
    $('#legal-document-status').textContent = 'Loading document…';
    try {
      const text = await api.getLegalDocument(documentChoice.value);
      if (current !== request) return;
      if (documentChoice.value === 'notices') {
        const chunks = sliceNoticeChunks(text, noticeChunkSize);
        if (!chunks.length) {
          content.replaceChildren();
          $('#legal-document-status').textContent = '';
          return;
        }
        let shown = 1;
        const first = root.createElement('p');
        first.textContent = chunks[0];
        if (chunks.length === 1) {
          content.replaceChildren(first);
          $('#legal-document-status').textContent = '';
          return;
        }
        const loadMore = root.createElement('button');
        loadMore.type = 'button';
        loadMore.className = 'ghost';
        const updateMoreLabel = () => {
          loadMore.textContent = `Load more notices (${shown} of ${chunks.length} sections shown)`;
        };
        updateMoreLabel();
        loadMore.addEventListener('click', () => {
          if (current !== request || shown >= chunks.length) return;
          const next = root.createElement('p');
          next.textContent = chunks[shown];
          shown += 1;
          content.insertBefore(next, loadMore);
          if (shown >= chunks.length) loadMore.remove();
          else updateMoreLabel();
        });
        content.replaceChildren(first, loadMore);
        $('#legal-document-status').textContent = '';
        return;
      }
      const sections = text.trim().split(/\r?\n\s*\r?\n/);
      const nodes = [];
      for (const [index, section] of sections.entries()) {
        const lines = section.split(/\r?\n/);
        if (index === 0) {
          const heading = root.createElement('h4'); heading.textContent = lines.shift(); nodes.push(heading);
          if (lines.length) { const meta = root.createElement('p'); meta.textContent = lines.join('\n'); nodes.push(meta); }
        } else if (lines.length > 1 && lines[0].length < 85 && !lines[0].endsWith(',') && !lines[0].endsWith('.')) {
          const heading = root.createElement('h5'); heading.textContent = lines.shift(); nodes.push(heading);
          const paragraph = root.createElement('p'); paragraph.textContent = lines.join('\n'); nodes.push(paragraph);
        } else { const paragraph = root.createElement('p'); paragraph.textContent = section; nodes.push(paragraph); }
      }
      content.replaceChildren(...nodes);
      $('#legal-document-status').textContent = '';
    } catch (error) {
      if (current === request) { content.replaceChildren(); $('#legal-document-status').textContent = `Could not open this document. ${error.message}`; }
    } finally { if (current === request) content.setAttribute('aria-busy', 'false'); }
  }
  documentChoice.addEventListener('change', loadDocument);
  if (api.getLegalDocument) void loadDocument();
}
