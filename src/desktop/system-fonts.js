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

export function parseMacOsFontsJson(output, fallback = KARAOKE_FONTS) {
  try {
    const parsed = JSON.parse(String(output ?? ''));
    const entries = Array.isArray(parsed?.SPFontsDataType) ? parsed.SPFontsDataType : [];
    const families = [];
    for (const entry of entries) {
      if (typeof entry?.family === 'string') families.push(entry.family);
      if (Array.isArray(entry?.typefaces)) {
        for (const face of entry.typefaces) {
          if (typeof face?.family === 'string') families.push(face.family);
        }
      }
    }
    return parseFontList(families.join('\n'), fallback);
  } catch {
    return [...fallback];
  }
}

export async function listSystemFonts({ force = false, runner = execFile, platform = process.platform } = {}) {
  if (!force && cachedFonts) return cachedFonts;
  if (platform === 'darwin') {
    try {
      const stdout = await new Promise((resolve, reject) => {
        runner(
          '/usr/sbin/system_profiler',
          ['SPFontsDataType', '-json'],
          { timeout: 8000, maxBuffer: 8 * 1024 * 1024 },
          (error, out) => {
            if (error) reject(error);
            else resolve(out);
          }
        );
      });
      cachedFonts = parseMacOsFontsJson(stdout);
      return cachedFonts;
    } catch {
      return [...KARAOKE_FONTS];
    }
  }
  if (platform !== 'win32') {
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
