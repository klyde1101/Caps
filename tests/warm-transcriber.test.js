import test from 'node:test';
import assert from 'node:assert/strict';
import { createWarmTranscriberPool } from '../src/warm-transcriber.js';

function fixture() {
  const engines = [], timers = [];
  const pool = createWarmTranscriberPool({
    schedule: callback => { const timer = { callback }; timers.push(timer); return timer; },
    unschedule: timer => { if (timer) timer.cancelled = true; },
    factory: async options => {
      const engine = { options, resets: 0, closes: 0,
        async transcribe(value) { options.onProgress(value); if (value.fail) throw Error('failed'); },
        async align() { return []; },
        async reset() { engine.resets++; }, async close() { engine.closes++; } };
      engines.push(engine); return engine;
    }
  });
  return { pool, engines, timers };
}

test('nearby queues reuse imports, reset state, and route events only to the current queue', async () => {
  const { pool, engines, timers } = fixture();
  const first = [], second = [];
  const a = await pool.acquire({ device: 'cpu', onProgress: value => first.push(value) });
  await a.transcribe('a'); await a.close();
  const b = await pool.acquire({ device: 'cpu', onProgress: value => second.push(value) });
  await b.transcribe('b'); await b.close();
  assert.equal(engines.length, 1); assert.equal(engines[0].resets, 2);
  assert.deepEqual(first, ['a']); assert.deepEqual(second, ['b']);
  assert.equal(timers[0].cancelled, true);
  await timers.at(-1).callback();
  assert.equal(engines[0].closes, 1);
  await pool.shutdown();
});

test('cancellation destroys the engine and does not contaminate the next queue', async () => {
  const { pool, engines } = fixture(); const controller = new AbortController();
  const a = await pool.acquire({ signal: controller.signal });
  controller.abort(); await a.close();
  assert.equal(engines[0].options.signal.aborted, true);
  assert.equal(engines[0].closes, 1); assert.equal(engines[0].resets, 0);
  const b = await pool.acquire(); await b.close();
  assert.equal(engines.length, 2); await pool.shutdown();
});

test('errors and device changes discard cached engines; concurrent acquisition is rejected', async () => {
  const { pool, engines } = fixture();
  const a = await pool.acquire({ device: 'cpu' });
  await assert.rejects(pool.acquire(), /already in use/);
  await assert.rejects(a.transcribe({ fail: true }), /failed/); await a.close();
  const b = await pool.acquire({ device: 'cpu' }); await b.close();
  const c = await pool.acquire({ device: 'cuda' }); await c.close();
  assert.equal(engines.length, 3); assert.equal(engines[1].closes, 1);
  await pool.shutdown();
});

test('prewarm warms in background and acquire reuses the same engine', async () => {
  const engines = [], timers = [];
  const pool = createWarmTranscriberPool({
    schedule: callback => { const timer = { callback }; timers.push(timer); return timer; },
    unschedule: timer => { if (timer) timer.cancelled = true; },
    factory: async options => {
      const engine = {
        options, warms: 0, resets: 0, closes: 0,
        async warm() { engine.warms++; },
        async transcribe() {}, async align() { return []; },
        async reset() { engine.resets++; }, async close() { engine.closes++; }
      };
      engines.push(engine);
      return engine;
    }
  });
  await pool.prewarm({ device: 'cuda', deviceIndex: 0 });
  assert.equal(engines.length, 1);
  assert.equal(engines[0].warms, 1);
  assert.equal(timers.length, 1);

  const leased = await pool.acquire({ device: 'cuda', deviceIndex: 0 });
  assert.equal(engines.length, 1);
  assert.equal(timers[0].cancelled, true);
  await leased.transcribe('clip');
  await leased.close();
  assert.equal(engines[0].resets, 1);
  await pool.shutdown();
  assert.equal(engines[0].closes, 1);
});

test('acquire during in-flight prewarm attaches to the warming engine and shutdown cancels it cleanly', async () => {
  let finishWarm;
  const engines = [];
  const pool = createWarmTranscriberPool({
    factory: async options => {
      const engine = {
        options, warms: 0, resets: 0, closes: 0,
        async warm() {
          engine.warms++;
          await new Promise(resolve => { finishWarm = resolve; });
        },
        async transcribe() {}, async align() { return []; },
        async reset() { engine.resets++; }, async close() { engine.closes++; }
      };
      engines.push(engine);
      return engine;
    }
  });

  const warming = pool.prewarm({ device: 'auto' });
  await new Promise(resolve => setTimeout(resolve, 10));
  const acquiring = pool.acquire({ device: 'auto' });
  finishWarm();
  await warming;
  const leased = await acquiring;
  assert.equal(engines.length, 1);
  await leased.close();

  // Shutdown while warming aborts and closes the engine cleanly.
  const pool2Engines = [];
  let releaseWarm2;
  const pool2 = createWarmTranscriberPool({
    factory: async options => {
      const engine = {
        options, closes: 0,
        async warm() { await new Promise(resolve => { releaseWarm2 = resolve; }); },
        async close() { engine.closes++; }
      };
      pool2Engines.push(engine);
      return engine;
    }
  });
  const warming2 = pool2.prewarm({ device: 'auto' });
  await new Promise(resolve => setTimeout(resolve, 10));
  const shuttingDown = pool2.shutdown();
  releaseWarm2();
  await Promise.all([warming2, shuttingDown]);
  assert.equal(pool2Engines[0].options.signal.aborted, true);
  assert.equal(pool2Engines[0].closes, 1);
});

test('failed prewarm discards the broken engine without poisoning later acquire', async () => {
  let attempt = 0;
  const engines = [];
  const pool = createWarmTranscriberPool({
    factory: async options => {
      attempt++;
      const engine = {
        options, closes: 0,
        async warm() { if (attempt === 1) throw new Error('warm failed'); },
        async transcribe() {}, async align() { return []; },
        async reset() {}, async close() { engine.closes++; }
      };
      engines.push(engine);
      return engine;
    }
  });
  await pool.prewarm({ device: 'auto' });
  assert.equal(engines.length, 1);
  assert.equal(engines[0].closes, 1);
  const leased = await pool.acquire({ device: 'auto' });
  assert.equal(engines.length, 2);
  await leased.close();
  await pool.shutdown();
});

test('prewarm with empty whisperxPath is reused by acquire with undefined whisperxPath', async () => {
  const engines = [];
  const pool = createWarmTranscriberPool({
    factory: async options => {
      const engine = {
        options, warms: 0, resets: 0, closes: 0,
        async warm() { engine.warms++; },
        async transcribe() {}, async align() { return []; },
        async reset() { engine.resets++; }, async close() { engine.closes++; }
      };
      engines.push(engine);
      return engine;
    }
  });
  await pool.prewarm({ whisperxPath: '', device: 'cuda', deviceIndex: 0, computeType: 'default' });
  const leased = await pool.acquire({ whisperxPath: undefined, device: 'cuda', deviceIndex: 0, computeType: 'default' });
  assert.equal(engines.length, 1);
  assert.equal(engines[0].warms, 1);
  assert.equal(engines[0].closes, 0);
  await leased.transcribe('clip');
  await leased.close();
  await pool.shutdown();
});
