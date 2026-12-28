function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  const mb = bytes / (1024 * 1024);
  return mb >= 1024 ? `${(mb / 1024).toFixed(2)} GB` : `${mb.toFixed(0)} MB`;
}

export async function initMacosSetup() {
  const api = window.caps;
  if (!api) return;
  document.documentElement.dataset.platform = api.platform || '';
  if (api.platform !== 'darwin' || typeof api.getMacosRuntime !== 'function') return;

  const overlay = document.getElementById('macos-runtime-setup');
  if (!overlay) return;

  const titleEl = overlay.querySelector('[data-setup-title]');
  const messageEl = overlay.querySelector('[data-setup-message]');
  const barFill = overlay.querySelector('[data-setup-bar-fill]');
  const metaEl = overlay.querySelector('[data-setup-meta]');
  const retryBtn = overlay.querySelector('[data-setup-retry]');
  const cancelBtn = overlay.querySelector('[data-setup-cancel]');

  let neededInstall = false;
  const render = (snapshot) => {
    if (!snapshot || snapshot.state === 'ready') {
      overlay.hidden = true;
      if (snapshot?.state === 'ready' && neededInstall) {
        neededInstall = false;
        window.dispatchEvent(new CustomEvent('caps:macos-runtime-ready'));
      }
      return;
    }
    neededInstall = true;
    overlay.hidden = false;
    const busy = snapshot.state === 'checking' || snapshot.state === 'downloading'
      || snapshot.state === 'verifying' || snapshot.state === 'extracting';
    if (titleEl) {
      titleEl.textContent = snapshot.state === 'error'
        ? 'Speech Engine Setup Failed'
        : snapshot.state === 'cancelled'
          ? 'Speech Engine Setup Paused'
          : 'Setting Up Caps for macOS';
    }
    if (messageEl) messageEl.textContent = snapshot.message || '';
    if (barFill) barFill.style.width = `${Math.max(0, Math.min(100, snapshot.percent || 0))}%`;
    if (metaEl) {
      if (snapshot.state === 'downloading' && snapshot.totalBytes > 0) {
        metaEl.textContent = `${formatBytes(snapshot.bytesDownloaded)} / ${formatBytes(snapshot.totalBytes)} (${snapshot.percent || 0}%)`;
      } else if (snapshot.state === 'verifying') {
        metaEl.textContent = 'Verifying SHA-256 integrity…';
      } else if (snapshot.state === 'extracting') {
        metaEl.textContent = 'Installing WhisperX & FFmpeg…';
      } else {
        metaEl.textContent = '';
      }
    }
    if (retryBtn) retryBtn.hidden = busy;
    if (cancelBtn) cancelBtn.hidden = !busy;
  };

  api.onMacosRuntime?.(render);
  retryBtn?.addEventListener('click', () => { void api.installMacosRuntime(); });
  cancelBtn?.addEventListener('click', () => { void api.cancelMacosRuntime(); });

  const initial = await api.getMacosRuntime().catch(() => null);
  render(initial);
  if (initial && initial.state !== 'ready') {
    void api.installMacosRuntime();
  }
}

void initMacosSetup();
