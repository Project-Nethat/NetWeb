/** Streaming UTF-8 + ANSI/VT100 CSI/OSC escape sequence parser. */

const PALETTE_8 = [
  '#1f1f1f', '#e5a3a3', '#9bd1a9', '#e2c68a',
  '#a9c4e2', '#c8a9e2', '#9bd1d1', '#d4d0c8',
];
const PALETTE_BRIGHT = [
  '#737373', '#f2b8b8', '#b5e3c1', '#f0daa3',
  '#bfd6f0', '#dac0f0', '#b5e3e3', '#f5f5f5',
];

function applySgr(buf, params) {
  const list = params.length ? params : [0];
  const st = buf.state;
  for (let i = 0; i < list.length; i++) {
    const p = list[i];
    if (p === 0) { st.fg = null; st.bg = null; st.bold = false; }
    else if (p === 1) st.bold = true;
    else if (p === 22) st.bold = false;
    else if (p >= 30 && p <= 37) st.fg = PALETTE_8[p - 30];
    else if (p === 39) st.fg = null;
    else if (p >= 40 && p <= 47) st.bg = PALETTE_8[p - 40];
    else if (p === 49) st.bg = null;
    else if (p >= 90 && p <= 97) st.fg = PALETTE_BRIGHT[p - 90];
    else if (p >= 100 && p <= 107) st.bg = PALETTE_BRIGHT[p - 100];
  }
}

export function createAnsiParser(buf) {
  const decoder = new TextDecoder('utf-8', { fatal: false });
  let mode = 'text'; // 'text' | 'esc' | 'csi' | 'osc'
  let csiBuf = '';

  function handleCsi(finalCh, raw) {
    const clean = raw.replace(/^[?>]/, '');
    const nums = clean ? clean.split(';').map((x) => (x === '' ? 0 : parseInt(x, 10) || 0)) : [];
    const st = buf.state;
    const n1 = nums[0] || 1;

    switch (finalCh) {
      case 'm': applySgr(buf, nums); break;
      case 'A': st.cy = Math.max(0, st.cy - n1); break;
      case 'B': st.cy = Math.min(st.rows - 1, st.cy + n1); break;
      case 'C': st.cx = Math.min(st.cols - 1, st.cx + n1); break;
      case 'D': st.cx = Math.max(0, st.cx - n1); break;
      case 'G': st.cx = Math.max(0, Math.min(st.cols - 1, n1 - 1)); break;
      case 'H':
      case 'f':
        st.cy = Math.max(0, Math.min(st.rows - 1, (nums[0] || 1) - 1));
        st.cx = Math.max(0, Math.min(st.cols - 1, (nums[1] || 1) - 1));
        break;
      case 'J': buf.clearScreen(nums[0] || 0); break;
      case 'K': buf.clearLine(nums[0] || 0); break;
      case 's': st.savedX = st.cx; st.savedY = st.cy; break;
      case 'u': st.cx = st.savedX; st.cy = st.savedY; break;
      default: break;
    }
    st.dirty = true;
  }

  function feedText(text) {
    const st = buf.state;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      const code = text.charCodeAt(i);

      if (mode === 'text') {
        if (code === 0x1b) mode = 'esc';
        else if (ch === '\r') { st.cx = 0; st.dirty = true; }
        else if (ch === '\n') buf.newline();
        else if (ch === '\b') { if (st.cx > 0) st.cx--; st.dirty = true; }
        else if (ch === '\t') { st.cx = Math.min(st.cols - 1, ((st.cx >> 3) + 1) << 3); st.dirty = true; }
        else if (code >= 0x20 && code !== 0x7f) buf.putChar(ch);
      } else if (mode === 'esc') {
        if (ch === '[') { mode = 'csi'; csiBuf = ''; }
        else if (ch === ']') mode = 'osc';
        else if (ch === 'c') { buf.reset(); mode = 'text'; }
        else mode = 'text';
      } else if (mode === 'csi') {
        if (code >= 0x40 && code <= 0x7e) {
          handleCsi(ch, csiBuf);
          mode = 'text';
        } else {
          csiBuf += ch;
        }
      } else if (mode === 'osc') {
        if (code === 0x07) mode = 'text';
        else if (code === 0x1b) mode = 'esc';
      }
    }
  }

  return {
    feedBytes(uint8) {
      feedText(decoder.decode(uint8, { stream: true }));
    },
    feedText,
  };
}
