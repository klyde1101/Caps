import test from 'node:test';
import assert from 'node:assert/strict';
import { isPythonExecutable, ffmpegExecutableName, whisperxCandidates } from '../src/whisperx-runner.js';
import { parseMacOsFontsJson } from '../src/desktop/system-fonts.js';
import { createWindowOptions } from '../src/desktop/window-config.js';
import { AppUpdates } from '../src/desktop/app-updates.js';

test('isPythonExecutable recognizes Windows and POSIX python binaries', () => {
  assert.equal(isPythonExecutable('C:\\caps\\whisperx\\cpu\\python\\python.exe'), true);
  assert.equal(isPythonExecutable('/Users/test/Library/Application Support/Caps/whisperx/cpu/python/bin/python3'), true);
  assert.equal(isPythonExecutable('/usr/local/bin/python'), true);
  assert.equal(isPythonExecutable('whisperx-standalone.exe'), false);
});

test('ffmpegExecutableName returns platform-appropriate binary name', () => {
  assert.equal(ffmpegExecutableName('win32'), 'ffmpeg.exe');
  assert.equal(ffmpegExecutableName('darwin'), 'ffmpeg');
});

test('whisperxCandidates resolves macOS python3 under CAPS_APP_ROOT without CUDA', () => {
  const candidates = whisperxCandidates({
    platform: 'darwin',
    env: { CAPS_APP_ROOT: '/Users/test/Library/Application Support/Caps' }
  });
  assert.ok(candidates.some((p) => p.replace(/\\/g, '/').endsWith('whisperx/cpu/python/bin/python3')));
  assert.ok(!candidates.some((p) => p.includes('cuda')));
});

test('parseMacOsFontsJson extracts deduplicated sorted font families', () => {
  const sample = JSON.stringify({
    SPFontsDataType: [
      { family: 'Helvetica Neue', typefaces: [{ family: 'Helvetica Neue' }, { family: 'SF Pro' }] },
      { family: 'Avenir', typefaces: [] }
    ]
  });
  assert.deepEqual(parseMacOsFontsJson(sample), ['Avenir', 'Helvetica Neue', 'SF Pro']);
});

test('createWindowOptions uses hiddenInset and trafficLightPosition on darwin', () => {
  const macOpts = createWindowOptions('/tmp/preload.cjs', { platform: 'darwin' });
  assert.equal(macOpts.titleBarStyle, 'hiddenInset');
  assert.deepEqual(macOpts.trafficLightPosition, { x: 16, y: 15 });
  assert.equal(macOpts.titleBarOverlay, undefined);

  const winOpts = createWindowOptions('C:\\preload.cjs', { platform: 'win32' });
  assert.equal(winOpts.titleBarStyle, 'hidden');
  assert.ok(winOpts.titleBarOverlay);
});

test('AppUpdates linkOnly mode surfaces available release with requiresFullInstaller on macOS', async () => {
  const updates = new AppUpdates({
    root: process.cwd(),
    version: '1.2.1',
    enabled: true,
    linkOnly: true,
    fetchImpl: async () => new Response(JSON.stringify([{
      tag_name: 'v1.3.0',
      draft: false,
      prerelease: false,
      html_url: 'https://github.com/klyde1101/Caps/releases/tag/v1.3.0',
      body: 'macOS support',
      published_at: '2026-12-18T00:00:00Z',
      assets: []
    }]), { status: 200, headers: { 'content-type': 'application/json' } })
  });
  const snap = await updates.check({ manual: true });
  assert.equal(snap.state, 'available');
  assert.equal(snap.availableVersion, '1.3.0');
  assert.equal(snap.requiresFullInstaller, true);
  assert.equal(snap.releaseUrl, 'https://github.com/klyde1101/Caps/releases/tag/v1.3.0');
});
