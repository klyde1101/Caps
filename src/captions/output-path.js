import { captionLayout } from './layout.js';

const INVALID_SUFFIX_CHARS = /[<>:"/\\|?*\u0000-\u001f]/g;

export function sanitizeOutputSuffix(value) {
  if (typeof value !== 'string') return '';
  return value.trim().replace(INVALID_SUFFIX_CHARS, '').replace(/^_+/, '').slice(0, 64);
}

// Browser-safe so the renderer and both generation entry points use identical names.
export function captionOutputPath(inputPath, orientation, customSuffix = '') {
  const clean = sanitizeOutputSuffix(customSuffix);
  const suffix = clean || captionLayout(orientation).orientation.replace(':', 'X');
  const separator = Math.max(inputPath.lastIndexOf('/'), inputPath.lastIndexOf('\\'));
  const extension = inputPath.lastIndexOf('.');
  const stem = extension > separator + 1 ? inputPath.slice(0, extension) : inputPath;
  return stem + '_' + suffix + '.srt';
}

export function karaokeOutputPath(inputPath, orientation, customSuffix = '') {
  const clean = sanitizeOutputSuffix(customSuffix);
  const suffix = clean || captionLayout(orientation).orientation.replace(':', 'X');
  const separator = Math.max(inputPath.lastIndexOf('/'), inputPath.lastIndexOf('\\'));
  const extension = inputPath.lastIndexOf('.');
  const stem = extension > separator + 1 ? inputPath.slice(0, extension) : inputPath;
  return stem + '_' + suffix + '_custom.mp4';
}

export const customCaptionOutputPath = karaokeOutputPath;
