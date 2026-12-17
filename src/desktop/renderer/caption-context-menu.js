// Subtitle Edit-style right-click context menu with Column > submenu,
// viewport clamping, and full keyboard navigation.

export function createCaptionContextMenu(menuElement) {
  let openState = null;
  let submenuEl = null;
  let submenuTrigger = null;

  function closeSubmenu() {
    if (submenuEl) {
      submenuEl.hidden = true;
      submenuEl.removeAttribute('data-open');
    }
    if (submenuTrigger) {
      submenuTrigger.setAttribute('aria-expanded', 'false');
    }
    submenuEl = null;
    submenuTrigger = null;
  }

  function close({ restoreFocus = false } = {}) {
    if (!openState) return;
    const prev = openState;
    openState = null;
    closeSubmenu();
    menuElement.hidden = true;
    menuElement.replaceChildren();
    document.removeEventListener('pointerdown', onDocumentPointerDown, true);
    document.removeEventListener('keydown', onDocumentKeyDown, true);
    window.removeEventListener('blur', onWindowBlur);
    window.removeEventListener('resize', onWindowBlur);
    prev.onClose?.();
    if (restoreFocus && prev.returnFocus?.isConnected) {
      prev.returnFocus.focus({ preventScroll: true });
    }
  }

  function onWindowBlur() {
    close();
  }

  function onDocumentPointerDown(event) {
    if (!openState) return;
    if (!menuElement.contains(event.target)) {
      close();
    }
  }

  function focusableButtons(container) {
    return [...container.querySelectorAll(':scope > button[role="menuitem"]:not(:disabled), :scope > button[role="menuitemcheckbox"]:not(:disabled), :scope > .context-submenu-wrap > button[role="menuitem"]:not(:disabled)')];
  }

  function positionSubmenu(trigger, panel) {
    panel.hidden = false;
    panel.setAttribute('data-open', 'true');
    const triggerRect = trigger.getBoundingClientRect();
    const panelRect = panel.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const fitsRight = triggerRect.right + panelRect.width + 8 <= vw;
    panel.style.left = fitsRight ? '100%' : 'auto';
    panel.style.right = fitsRight ? 'auto' : '100%';
    let top = -4;
    if (triggerRect.top + panelRect.height + 8 > vh) {
      top = Math.max(-triggerRect.top + 8, vh - triggerRect.top - panelRect.height - 8);
    }
    panel.style.top = `${top}px`;
  }

  function openSubmenu(trigger, panel, { focusFirst = false } = {}) {
    closeSubmenu();
    submenuTrigger = trigger;
    submenuEl = panel;
    trigger.setAttribute('aria-expanded', 'true');
    positionSubmenu(trigger, panel);
    if (focusFirst) {
      focusableButtons(panel)[0]?.focus();
    }
  }

  function onDocumentKeyDown(event) {
    if (!openState) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      if (submenuEl && submenuEl.contains(document.activeElement)) {
        const trigger = submenuTrigger;
        closeSubmenu();
        trigger?.focus();
        return;
      }
      close({ restoreFocus: true });
      return;
    }

    const activeContainer = submenuEl && submenuEl.contains(document.activeElement) ? submenuEl : menuElement;
    const items = focusableButtons(activeContainer);
    if (!items.length) return;
    const currentIndex = items.indexOf(document.activeElement);

    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      event.stopPropagation();
      const delta = event.key === 'ArrowDown' ? 1 : -1;
      const nextIndex = currentIndex < 0
        ? (delta > 0 ? 0 : items.length - 1)
        : (currentIndex + delta + items.length) % items.length;
      items[nextIndex].focus();
      return;
    }
    if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      event.stopPropagation();
      items[event.key === 'Home' ? 0 : items.length - 1].focus();
      return;
    }
    if (event.key === 'ArrowRight' && activeContainer === menuElement) {
      const wrap = document.activeElement?.closest('.context-submenu-wrap');
      const panel = wrap?.querySelector('.caption-context-submenu');
      if (panel) {
        event.preventDefault();
        event.stopPropagation();
        openSubmenu(document.activeElement, panel, { focusFirst: true });
      }
      return;
    }
    if (event.key === 'ArrowLeft' && activeContainer === submenuEl) {
      event.preventDefault();
      event.stopPropagation();
      const trigger = submenuTrigger;
      closeSubmenu();
      trigger?.focus();
    }
  }

  function buildColumnSubmenu(columns, onToggleColumn) {
    const panel = document.createElement('div');
    panel.className = 'caption-context-submenu';
    panel.setAttribute('role', 'menu');
    panel.setAttribute('aria-label', 'Visible columns');
    panel.hidden = true;

    for (const col of columns) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'context-menu-item';
      btn.setAttribute('role', 'menuitemcheckbox');
      btn.setAttribute('aria-checked', String(Boolean(col.visible)));
      btn.dataset.column = col.key;

      const check = document.createElement('span');
      check.className = 'context-menu-check';
      check.setAttribute('aria-hidden', 'true');
      check.textContent = col.visible ? '✓' : '';

      const label = document.createElement('span');
      label.className = 'context-menu-label';
      label.textContent = col.label;

      btn.append(check, label);
      btn.addEventListener('click', (event) => {
        event.stopPropagation();
        const nextVisible = !col.visible;
        col.visible = nextVisible;
        btn.setAttribute('aria-checked', String(nextVisible));
        check.textContent = nextVisible ? '✓' : '';
        onToggleColumn(col.key, nextVisible);
      });
      panel.append(btn);
    }
    return panel;
  }

  function open({ x, y, items = [], columns = [], columnsOnly = false, onAction, onToggleColumn, onClose, returnFocus } = {}) {
    close();
    menuElement.replaceChildren();

    if (columnsOnly) {
      for (const col of columns) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'context-menu-item';
        btn.setAttribute('role', 'menuitemcheckbox');
        btn.setAttribute('aria-checked', String(Boolean(col.visible)));
        btn.dataset.column = col.key;

        const check = document.createElement('span');
        check.className = 'context-menu-check';
        check.setAttribute('aria-hidden', 'true');
        check.textContent = col.visible ? '✓' : '';

        const label = document.createElement('span');
        label.className = 'context-menu-label';
        label.textContent = col.label;

        btn.append(check, label);
        btn.addEventListener('click', (event) => {
          event.stopPropagation();
          const nextVisible = !col.visible;
          col.visible = nextVisible;
          btn.setAttribute('aria-checked', String(nextVisible));
          check.textContent = nextVisible ? '✓' : '';
          onToggleColumn(col.key, nextVisible);
        });
        menuElement.append(btn);
      }
    } else {
      for (const item of items) {
        if (item.type === 'separator') {
          const sep = document.createElement('div');
          sep.className = 'context-menu-separator';
          sep.setAttribute('role', 'separator');
          menuElement.append(sep);
          continue;
        }
        if (item.type === 'columns') {
          const wrap = document.createElement('div');
          wrap.className = 'context-submenu-wrap';
          const trigger = document.createElement('button');
          trigger.type = 'button';
          trigger.className = 'context-menu-item context-menu-submenu-trigger';
          trigger.setAttribute('role', 'menuitem');
          trigger.setAttribute('aria-haspopup', 'menu');
          trigger.setAttribute('aria-expanded', 'false');

          const label = document.createElement('span');
          label.className = 'context-menu-label';
          label.textContent = item.label || 'Column';
          const caret = document.createElement('span');
          caret.className = 'context-menu-shortcut';
          caret.setAttribute('aria-hidden', 'true');
          caret.textContent = '▸';
          trigger.append(label, caret);

          const panel = buildColumnSubmenu(columns, onToggleColumn);
          trigger.addEventListener('pointerenter', () => openSubmenu(trigger, panel));
          trigger.addEventListener('click', (event) => {
            event.stopPropagation();
            if (submenuEl === panel) closeSubmenu();
            else openSubmenu(trigger, panel, { focusFirst: true });
          });
          wrap.addEventListener('pointerleave', () => closeSubmenu());
          wrap.append(trigger, panel);
          menuElement.append(wrap);
          continue;
        }

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `context-menu-item${item.danger ? ' danger' : ''}`;
        btn.setAttribute('role', 'menuitem');
        btn.dataset.action = item.id;
        btn.disabled = Boolean(item.disabled);
        if (item.title) btn.title = item.title;

        const label = document.createElement('span');
        label.className = 'context-menu-label';
        label.textContent = item.label;
        btn.append(label);

        if (item.shortcut) {
          const kbd = document.createElement('span');
          kbd.className = 'context-menu-shortcut';
          kbd.textContent = item.shortcut;
          btn.append(kbd);
        }

        btn.addEventListener('pointerenter', () => closeSubmenu());
        btn.addEventListener('click', (event) => {
          event.stopPropagation();
          if (btn.disabled) return;
          close();
          onAction?.(item.id);
        });
        menuElement.append(btn);
      }
    }

    menuElement.hidden = false;
    const rect = menuElement.getBoundingClientRect();
    const edge = 8;
    const left = Math.max(edge, Math.min(window.innerWidth - rect.width - edge, x));
    const top = Math.max(edge, Math.min(window.innerHeight - rect.height - edge, y));
    menuElement.style.left = `${left}px`;
    menuElement.style.top = `${top}px`;

    openState = { onClose, returnFocus };
    document.addEventListener('pointerdown', onDocumentPointerDown, true);
    document.addEventListener('keydown', onDocumentKeyDown, true);
    window.addEventListener('blur', onWindowBlur);
    window.addEventListener('resize', onWindowBlur);

    focusableButtons(menuElement)[0]?.focus({ preventScroll: true });
  }

  return {
    open,
    close,
    isOpen: () => Boolean(openState)
  };
}
