// Retain imports, not model weights, between nearby queues. Never reuse a failed
// or cancelled engine, and never let a previous queue's callbacks receive events.
export function createWarmTranscriberPool({ factory = async options =>
  (await import('./queue-transcriber.js')).createQueueTranscriber(options), idleMs = 600000, warmTimeoutMs = 60000,
  schedule = setTimeout, unschedule = clearTimeout } = {}) {
  let cached;
  let shuttingDown = false;
  const cacheKey = (options = {}) => JSON.stringify([options.whisperxPath || undefined, options.device, options.deviceIndex, options.computeType, options.cpuThreads]);
  async function dispose(entry) {
    if (!entry) return;
    if (cached === entry) cached = undefined;
    unschedule(entry.timer);
    entry.timer = undefined;
    const canCloseGracefully = Boolean(entry.engine && !entry.closed && !entry.leased && !entry.warming && !entry.controller.signal.aborted);
    if (canCloseGracefully) {
      entry.closed = true;
      const fallback = setTimeout(() => entry.controller.abort(), 3000);
      fallback.unref?.();
      try {
        await entry.engine.close();
      } finally {
        clearTimeout(fallback);
        entry.controller.abort();
      }
      return;
    }
    entry.controller.abort();
    if (entry.creating) {
      try { await entry.creating; } catch { /* Creation already failed or aborted. */ }
    }
    if (entry.engine && !entry.closed) {
      entry.closed = true;
      await entry.engine.close();
    }
  }
  function scheduleIdle(entry) {
    unschedule(entry.timer);
    entry.timer = schedule(() => { void dispose(entry).catch(() => {}); }, idleMs);
    entry.timer?.unref?.();
  }
  return {
    async prewarm(options = {}) {
      if (shuttingDown) return false;
      const key = cacheKey(options);
      if (cached?.leased) return false;
      if (cached?.key === key) {
        if (cached.warming) await cached.warming;
        return cached?.key === key && !cached.controller.signal.aborted;
      }
      if (cached) await dispose(cached);
      if (shuttingDown) return false;
      const entry = { key, controller: new AbortController(), options: undefined, leased: false, closed: false };
      cached = entry;
      const runWarm = (async () => {
        try {
          entry.creating = factory({ ...options, signal: entry.controller.signal,
            onOutput: (...args) => entry.options?.onOutput?.(...args),
            onProgress: (...args) => entry.options?.onProgress?.(...args),
            pendingRequests: () => entry.options?.pendingRequests?.() ?? [] });
          entry.engine = await entry.creating;
          entry.creating = undefined;
          if (entry.controller.signal.aborted || cached !== entry) {
            await dispose(entry);
            return false;
          }
          let warmTimer;
          try {
            if (entry.engine.warm) {
              await new Promise((resolveWarm, rejectWarm) => {
                warmTimer = setTimeout(() => {
                  if (!entry.leased) {
                    entry.controller.abort(new Error('Background engine warm-up timed out.'));
                    rejectWarm(new Error('Background engine warm-up timed out.'));
                  }
                }, warmTimeoutMs);
                warmTimer.unref?.();
                Promise.resolve(entry.engine.warm(options)).then(resolveWarm, rejectWarm);
              });
            }
          } finally {
            clearTimeout(warmTimer);
          }
          if (entry.controller.signal.aborted || cached !== entry) {
            await dispose(entry);
            return false;
          }
          if (!entry.leased) scheduleIdle(entry);
          return true;
        } catch {
          await dispose(entry);
          return false;
        } finally {
          entry.warming = undefined;
        }
      })();
      entry.warming = runWarm;
      return runWarm;
    },
    async acquire(options = {}) {
      if (cached?.leased) throw new Error('The transcription engine is already in use.');
      const key = cacheKey(options);
      if (cached && cached.key !== key) await dispose(cached);
      if (cached?.warming) {
        const warmingEntry = cached;
        warmingEntry.leased = true;
        warmingEntry.options = options;
        unschedule(warmingEntry.timer);
        const abortWhileWarming = () => warmingEntry.controller.abort(options.signal?.reason);
        options.signal?.addEventListener('abort', abortWhileWarming, { once: true });
        if (options.signal?.aborted) abortWhileWarming();
        try {
          await warmingEntry.warming;
        } finally {
          options.signal?.removeEventListener('abort', abortWhileWarming);
        }
        if (cached !== warmingEntry || !warmingEntry.engine || warmingEntry.controller.signal.aborted) {
          warmingEntry.leased = false;
          if (options.signal?.aborted) {
            throw Object.assign(new Error('Caption generation was cancelled.'), { code: 'CANCELLED' });
          }
        }
      }
      if (!cached) {
        const entry = { key, controller: new AbortController(), options, leased: true, closed: false };
        entry.engine = await factory({ ...options, signal: entry.controller.signal,
          onOutput: (...args) => entry.options?.onOutput?.(...args),
          onProgress: (...args) => entry.options?.onProgress?.(...args),
          pendingRequests: () => entry.options?.pendingRequests?.() ?? [] });
        cached = entry;
      }
      const entry = cached;
      unschedule(entry.timer);
      entry.options = options;
      entry.leased = true;
      let failed = false, closed = false;
      const abort = () => { failed = true; entry.controller.abort(options.signal?.reason); };
      options.signal?.addEventListener('abort', abort, { once: true });
      if (options.signal?.aborted) abort();
      const call = method => async (...args) => {
        try { return await entry.engine[method](...args); }
        catch (error) { failed = true; throw error; }
      };
      return {
        transcribe: call('transcribe'), align: call('align'),
        async close() {
          if (closed) return;
          closed = true;
          options.signal?.removeEventListener('abort', abort);
          try {
            if (failed || options.signal?.aborted) { await dispose(entry); return; }
            await entry.engine.reset();
            entry.options = undefined;
            entry.leased = false;
            scheduleIdle(entry);
          } catch (error) { await dispose(entry); throw error; }
        }
      };
    },
    async shutdown() {
      shuttingDown = true;
      await dispose(cached);
    }
  };
}
