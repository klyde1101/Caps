// Window long transcripts while keeping one scrolling table, variable row heights,
// and stable cue.id DOM reconciliation so focus and scroll survive live mutations.
export function createCueList(body, pane, makeRow, updateRow = null) {
  let cues = [], heights = [], tops = [0], first = -1, last = -1;
  let mountedByKey = new Map();
  let topSpacer = null, bottomSpacer = null;
  let colSpan = 4;

  const cueKey = (cue, fallbackIndex) => cue?.id ?? `idx-${cue?.index ?? fallbackIndex}`;
  const rebuild = () => { tops = [0]; for (const height of heights) tops.push(tops.at(-1) + height); };
  function locate(y) {
    let lo = 0, hi = cues.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (tops[mid + 1] < y) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  function makeSpacer(height) {
    const tr = body.ownerDocument.createElement('tr');
    const td = body.ownerDocument.createElement('td');
    td.colSpan = colSpan;
    td.style.cssText = `height:${height}px;padding:0;border:0`;
    tr.setAttribute('aria-hidden', 'true');
    tr.append(td);
    return tr;
  }

  function syncSpacer(existing, height, insertBeforeNode) {
    if (height <= 0) {
      existing?.remove();
      return null;
    }
    if (existing) {
      existing.firstElementChild.colSpan = colSpan;
      existing.firstElementChild.style.height = `${height}px`;
      if (existing.parentNode !== body || existing.nextSibling !== insertBeforeNode) {
        body.insertBefore(existing, insertBeforeNode);
      }
      return existing;
    }
    const created = makeSpacer(height);
    body.insertBefore(created, insertBeforeNode);
    return created;
  }

  function measureRows(entries, expectedFirst) {
    requestAnimationFrame(() => {
      if (first !== expectedFirst) return;
      const connected = entries.filter(([, row]) => row.isConnected);
      const inputs = [];
      for (const [, row] of connected) {
        const input = row.querySelector('textarea');
        if (input) {
          input.style.height = '0px';
          inputs.push(input);
        }
      }
      const targetHeights = inputs.map((input) => {
        const border = getComputedStyle(input);
        return input.scrollHeight + parseFloat(border.borderTopWidth) + parseFloat(border.borderBottomWidth);
      });
      for (let i = 0; i < inputs.length; i += 1) {
        inputs[i].style.height = `${targetHeights[i]}px`;
      }
      let changed = false;
      for (const [index, row] of connected) {
        const nextHeight = row.getBoundingClientRect().height || 56;
        if (Math.abs((heights[index] ?? 56) - nextHeight) > 0.5) {
          heights[index] = nextHeight;
          changed = true;
        }
      }
      if (changed) {
        rebuild();
        if (topSpacer && first > 0) topSpacer.firstElementChild.style.height = `${tops[first]}px`;
        if (bottomSpacer && last < cues.length) bottomSpacer.firstElementChild.style.height = `${Math.max(0, tops.at(-1) - tops[last])}px`;
      }
    });
  }

  function render(force = false, { reconcile = false } = {}) {
    const start = cues.length > 200 ? Math.max(0, locate(pane.scrollTop) - 12) : 0;
    const end = cues.length > 200 ? Math.min(cues.length, locate(pane.scrollTop + pane.clientHeight) + 20) : cues.length;
    if (!force && !reconcile && start === first && end === last) return;

    if (force && !reconcile) {
      mountedByKey.clear();
      topSpacer = null;
      bottomSpacer = null;
      first = start;
      last = end;
      const fragment = body.ownerDocument.createDocumentFragment();
      if (start > 0) {
        topSpacer = makeSpacer(tops[start]);
        fragment.append(topSpacer);
      }
      const created = [];
      for (let i = start; i < end; i += 1) {
        const cue = cues[i];
        const key = cueKey(cue, i);
        const row = makeRow(cue);
        mountedByKey.set(key, row);
        created.push([i, row]);
        fragment.append(row);
      }
      if (created.length && !created.some(([, row]) => row.tabIndex === 0)) created[0][1].tabIndex = 0;
      if (end < cues.length) {
        bottomSpacer = makeSpacer(Math.max(0, tops.at(-1) - tops[end]));
        fragment.append(bottomSpacer);
      }
      body.replaceChildren(fragment);
      measureRows(created, start);
      return;
    }

    const desiredKeys = new Set();
    for (let i = start; i < end; i += 1) desiredKeys.add(cueKey(cues[i], i));

    // Remove rows no longer in the visible window.
    for (const [key, row] of mountedByKey) {
      if (!desiredKeys.has(key)) {
        row.remove();
        mountedByKey.delete(key);
      }
    }

    const firstRowBefore = body.firstChild === topSpacer ? topSpacer?.nextSibling ?? null : body.firstChild;
    topSpacer = syncSpacer(topSpacer, start > 0 ? tops[start] : 0, firstRowBefore);
    bottomSpacer = syncSpacer(bottomSpacer, end < cues.length ? Math.max(0, tops.at(-1) - tops[end]) : 0, null);

    const toMeasure = [];
    let anchor = bottomSpacer;
    for (let i = end - 1; i >= start; i -= 1) {
      const cue = cues[i];
      const key = cueKey(cue, i);
      let row = mountedByKey.get(key);
      if (row) {
        if (reconcile && updateRow) {
          updateRow(row, cue);
          toMeasure.push([i, row]);
        }
        if (row.nextSibling !== anchor) {
          body.insertBefore(row, anchor);
        }
      } else {
        row = makeRow(cue);
        mountedByKey.set(key, row);
        toMeasure.push([i, row]);
        body.insertBefore(row, anchor);
      }
      anchor = row;
    }

    if (mountedByKey.size && ![...mountedByKey.values()].some((row) => row.tabIndex === 0)) {
      const firstRow = mountedByKey.get(cueKey(cues[start], start));
      if (firstRow) firstRow.tabIndex = 0;
    }

    first = start;
    last = end;
    if (toMeasure.length) measureRows(toMeasure, start);
  }

  let scrollFrame = 0;
  pane.addEventListener('scroll', () => {
    if (scrollFrame) return;
    scrollFrame = requestAnimationFrame(() => {
      scrollFrame = 0;
      render();
    });
  }, { passive: true });

  return {
    set(next, { preserveScroll = false } = {}) {
      const prevHeightByKey = new Map();
      for (let i = 0; i < cues.length; i += 1) {
        prevHeightByKey.set(cueKey(cues[i], i), heights[i] ?? 56);
      }
      const prevScrollTop = pane.scrollTop;
      cues = next;
      heights = cues.map((cue, i) => prevHeightByKey.get(cueKey(cue, i)) ?? 56);
      rebuild();
      if (preserveScroll) {
        const maxScroll = Math.max(0, tops.at(-1) - pane.clientHeight);
        pane.scrollTop = Math.min(prevScrollTop, maxScroll);
        render(true, { reconcile: true });
      } else {
        first = last = -1;
        pane.scrollTop = 0;
        render(true, { reconcile: false });
      }
    },
    setColSpan(nextColSpan) {
      if (!Number.isInteger(nextColSpan) || nextColSpan < 1 || nextColSpan === colSpan) return;
      colSpan = nextColSpan;
      if (topSpacer?.firstElementChild) topSpacer.firstElementChild.colSpan = colSpan;
      if (bottomSpacer?.firstElementChild) bottomSpacer.firstElementChild.colSpan = colSpan;
    },
    ensureCue(indexOrId) {
      const n = cues.findIndex((cue) => cue.id === indexOrId || cue.index === indexOrId);
      if (n < 0 || (n >= first && n < last)) return;
      pane.scrollTop = tops[n];
      render();
    },
    getRow(key) {
      return mountedByKey.get(key) ?? null;
    }
  };
}
