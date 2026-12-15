// Window long transcripts while keeping one scrolling table and variable row heights.
export function createCueList(body, pane, makeRow) {
  let cues = [], heights = [], tops = [0], first = -1, last = -1;
  let mounted = new Map();
  let topSpacer = null, bottomSpacer = null;

  const rebuild = () => { tops = [0]; for (const height of heights) tops.push(tops.at(-1) + height); };
  function locate(y) { let lo = 0, hi = cues.length; while (lo < hi) { const mid = lo + hi >>> 1; if (tops[mid + 1] < y) lo = mid + 1; else hi = mid; } return lo; }

  function makeSpacer(height) {
    const tr = body.ownerDocument.createElement('tr');
    const td = body.ownerDocument.createElement('td');
    td.colSpan = 4;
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
      existing.firstElementChild.style.height = `${height}px`;
      if (existing.parentNode !== body) body.insertBefore(existing, insertBeforeNode);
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

  function render(force = false) {
    const start = cues.length > 200 ? Math.max(0, locate(pane.scrollTop) - 12) : 0;
    const end = cues.length > 200 ? Math.min(cues.length, locate(pane.scrollTop + pane.clientHeight) + 20) : cues.length;
    if (!force && start === first && end === last) return;

    if (force) {
      mounted.clear();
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
        const row = makeRow(cues[i]);
        mounted.set(i, row);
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

    // Remove rows that scrolled outside [start, end) without detaching rows that remain visible.
    for (const [index, row] of mounted) {
      if (index < start || index >= end) {
        row.remove();
        mounted.delete(index);
      }
    }

    topSpacer = syncSpacer(topSpacer, start > 0 ? tops[start] : 0, body.firstChild);
    bottomSpacer = syncSpacer(bottomSpacer, end < cues.length ? Math.max(0, tops.at(-1) - tops[end]) : 0, null);

    const created = [];
    // Insert newly entering rows in order while keeping existing rows untouched in the DOM.
    let anchor = bottomSpacer;
    for (let i = end - 1; i >= start; i -= 1) {
      let row = mounted.get(i);
      if (!row) {
        row = makeRow(cues[i]);
        mounted.set(i, row);
        created.push([i, row]);
        body.insertBefore(row, anchor);
      }
      anchor = row;
    }

    if (mounted.size && ![...mounted.values()].some(row => row.tabIndex === 0)) {
      mounted.get(start).tabIndex = 0;
    }

    first = start;
    last = end;
    if (created.length) measureRows(created, start);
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
    set(next) { cues = next; heights = cues.map(() => 56); rebuild(); first = last = -1; pane.scrollTop = 0; render(true); },
    ensureCue(index) { const n = cues.findIndex(cue => cue.index === index); if (n < 0 || n >= first && n < last) return; pane.scrollTop = tops[n]; render(); }
  };
}
