/** Global keyboard shortcut matcher (skips inputs/terminal when appropriate). */

function normalizeCombo(e) {
  const parts = [];
  if (e.ctrlKey || e.metaKey) parts.push('Ctrl');
  if (e.shiftKey) parts.push('Shift');
  if (e.altKey) parts.push('Alt');
  const k = e.key.length === 1 ? e.key.toUpperCase() : e.key;
  parts.push(k);
  return parts.join('+');
}

export function attachShortcuts(commands, { onEscape } = {}) {
  const onKeyDown = (e) => {
    if (e.key === 'Escape') {
      if (onEscape?.(e)) {
        e.preventDefault();
        return;
      }
    }
    const inTerminal = !!e.target?.closest?.('.term-viewport');
    const inEditable = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target?.tagName || '');
    if (inTerminal && !e.altKey) return;

    const combo = normalizeCombo(e);
    for (const cmd of commands.list()) {
      if (!cmd.shortcut) continue;
      if (cmd.shortcut.toUpperCase() === combo.toUpperCase()) {
        if (inEditable && !e.ctrlKey && !e.metaKey && !e.altKey) continue;
        e.preventDefault();
        commands.run(cmd.id);
        return;
      }
    }
  };
  document.addEventListener('keydown', onKeyDown);
  return () => document.removeEventListener('keydown', onKeyDown);
}
