// Enumerates font families installed on the user's PC (Windows) for the Karaoke Studio font picker.

import { execFile } from 'node:child_process';
import { KARAOKE_FONTS } from '../karaoke/templates.js';

const PS_SCRIPT = [
  '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
  'Add-Type -AssemblyName System.Drawing',
  '(New-Object System.Drawing.Text.InstalledFontCollection).Families | ForEach-Object { $_.Name }'
].join('; ');

let cachedFonts;

export function parseFontList(output, fallback = KARAOKE_FONTS) {
  const seen = new Set();
  const names = [];
  for (const raw of String(output ?? '').split(/\r?\n/)) {
    const name = raw.trim();
    if (!name || name.length > 100 || /[,{}\r\n;]/.test(name)) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    names.push(name);
  }
  if (!names.length) return [...fallback];
  names.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
  return names;
}

export async function listSystemFonts({ force = false, runner = execFile } = {}) {
  if (!force && cachedFonts) return cachedFonts;
  if (process.platform !== 'win32') {
    cachedFonts = [...KARAOKE_FONTS];
    return cachedFonts;
  }
  try {
    const stdout = await new Promise((resolve, reject) => {
      runner(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', PS_SCRIPT],
        { windowsHide: true, timeout: 6000, maxBuffer: 512 * 1024 },
        (error, out) => {
          if (error) reject(error);
          else resolve(out);
        }
      );
    });
    cachedFonts = parseFontList(stdout);
    return cachedFonts;
  } catch {
    return [...KARAOKE_FONTS];
  }
}

export function clearSystemFontsCache() {
  cachedFonts = undefined;
}
