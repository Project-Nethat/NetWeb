/** Maps browser KeyboardEvent to VT100/xterm input strings. */

export function encodeKeyEvent(e) {
  if (e.altKey && !e.ctrlKey && e.key.length === 1) {
    return `\x1b${e.key}`;
  }
  if (e.ctrlKey && !e.altKey) {
    if (e.key.length === 1) {
      const c = e.key.toUpperCase().charCodeAt(0);
      if (c >= 64 && c <= 95) return String.fromCharCode(c - 64);
    }
    return null;
  }

  switch (e.key) {
    case 'Enter':     return '\r';
    case 'Backspace': return '\x7f';
    case 'Tab':       return '\t';
    case 'Escape':    return '\x1b';
    case 'ArrowUp':   return '\x1b[A';
    case 'ArrowDown': return '\x1b[B';
    case 'ArrowRight':return '\x1b[C';
    case 'ArrowLeft': return '\x1b[D';
    case 'Home':      return '\x1b[H';
    case 'End':       return '\x1b[F';
    case 'Delete':    return '\x1b[3~';
    case 'PageUp':    return '\x1b[5~';
    case 'PageDown':  return '\x1b[6~';
    default:
      return e.key.length === 1 ? e.key : null;
  }
}
