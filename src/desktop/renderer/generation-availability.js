import { getModelStatus, modelInstalled as installed } from '../../model-catalog.js';
export const modelInstalled = (id, diagnostics, downloads) => installed(id, { ...diagnostics, downloads });

export function generationAvailability({ files, settings, diagnostics, downloads, running = false }) {
  if (!files.length) return { enabled: false, canEditSrt: false, reason: 'Add media to get started', openSettings: false };
  if (running) return { enabled: false, canEditSrt: false, reason: 'Processing captions', openSettings: false };
  const isSrt = file => /\.srt$/i.test(file.path ?? file.inputPath ?? file.name ?? '');
  const hasSrt = files.some(isSrt);
  const subtitleOnly = files.every(isSrt);
  if (subtitleOnly) {
    return {
      enabled: false,
      canEditSrt: true,
      reason: `${files.length} ${files.length === 1 ? 'SRT file' : 'SRT files'} ready to edit`,
      openSettings: false
    };
  }
  const status = getModelStatus(settings.model, { ...diagnostics, downloads }, settings);
  if (status.status !== 'ready' || status.pending)
    return { enabled: false, canEditSrt: hasSrt, reason: status.reason, openSettings: !status.pending, status: status.status };
  return { enabled: true, canEditSrt: hasSrt, reason: `${files.length} ${files.length === 1 ? 'file' : 'files'} ready \u00b7 SRT saved beside each source file`, openSettings: false };
}
