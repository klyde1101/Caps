// Pure per-session atomic snapshot Undo/Redo history with 500ms inline-edit coalescing.
// Pressing Ctrl+Z / Ctrl+Y before the coalescing timer fires flushes the pending state first
// so the just-typed text reverts cleanly and can be redone with Ctrl+Y.

function cloneSnapshot(snapshot) {
  return structuredClone(snapshot);
}

function snapshotsEqual(a, b) {
  if (!a || !b) return false;
  if (a.cues.length !== b.cues.length) return false;
  for (let i = 0; i < a.cues.length; i += 1) {
    const left = a.cues[i];
    const right = b.cues[i];
    if (
      left.id !== right.id
      || left.start !== right.start
      || left.end !== right.end
      || left.text !== right.text
      || (left.words?.length ?? 0) !== (right.words?.length ?? 0)
    ) {
      return false;
    }
    if (left.words) {
      for (let j = 0; j < left.words.length; j += 1) {
        if (
          left.words[j].text !== right.words[j].text
          || left.words[j].start !== right.words[j].start
          || left.words[j].end !== right.words[j].end
        ) {
          return false;
        }
      }
    }
  }
  return true;
}

export function createEditorHistory(initialSnapshot, {
  maxEntries = 100,
  coalesceMs = 500,
  setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = (id) => clearTimeout(id)
} = {}) {
  let past = [];
  let present = cloneSnapshot(initialSnapshot);
  let future = [];
  let pendingSnapshot = null;
  let pendingTimer = null;

  function cancelPendingTimer() {
    if (pendingTimer !== null) {
      clearTimer(pendingTimer);
      pendingTimer = null;
    }
  }

  function pushPast(snapshot) {
    past.push(snapshot);
    if (past.length > maxEntries) {
      past.splice(0, past.length - maxEntries);
    }
  }

  function flushPending() {
    cancelPendingTimer();
    if (!pendingSnapshot) return false;
    const candidate = pendingSnapshot;
    pendingSnapshot = null;
    if (snapshotsEqual(present, candidate)) return false;
    pushPast(present);
    present = candidate;
    future = [];
    return true;
  }

  function commit(nextSnapshot) {
    flushPending();
    const cloned = cloneSnapshot(nextSnapshot);
    if (snapshotsEqual(present, cloned)) {
      present = cloned;
      return false;
    }
    pushPast(present);
    present = cloned;
    future = [];
    return true;
  }

  function stageInline(nextSnapshot) {
    const cloned = cloneSnapshot(nextSnapshot);
    // Any new typing invalidates the redo branch immediately.
    future = [];
    pendingSnapshot = cloned;
    cancelPendingTimer();
    pendingTimer = setTimer(() => {
      pendingTimer = null;
      flushPending();
    }, coalesceMs);
  }

  function undo() {
    flushPending();
    if (!past.length) return null;
    future.push(present);
    present = past.pop();
    return cloneSnapshot(present);
  }

  function redo() {
    flushPending();
    if (!future.length) return null;
    pushPast(present);
    present = future.pop();
    return cloneSnapshot(present);
  }

  function reset(nextSnapshot) {
    cancelPendingTimer();
    pendingSnapshot = null;
    past = [];
    present = cloneSnapshot(nextSnapshot);
    future = [];
  }

  function dispose() {
    cancelPendingTimer();
    pendingSnapshot = null;
  }

  return {
    commit,
    stageInline,
    flushPending,
    undo,
    redo,
    reset,
    dispose,
    canUndo: () => past.length > 0 || (pendingSnapshot !== null && !snapshotsEqual(present, pendingSnapshot)),
    canRedo: () => future.length > 0,
    hasPending: () => pendingSnapshot !== null,
    getPresent: () => cloneSnapshot(pendingSnapshot ?? present),
    size: () => ({ past: past.length, future: future.length })
  };
}
