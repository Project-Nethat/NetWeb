/** Cell grid buffer with cursor, scrollback & SGR attribute state. */

export function createScreenBuffer(cols = 100, rows = 28, maxScrollback = 800) {
  const emptyCell = () => ({ ch: ' ', fg: null, bg: null, bold: false });
  const makeRow = (c) => Array.from({ length: c }, emptyCell);

  const st = {
    cols,
    rows,
    cx: 0,
    cy: 0,
    savedX: 0,
    savedY: 0,
    fg: null,
    bg: null,
    bold: false,
    lines: Array.from({ length: rows }, () => makeRow(cols)),
    scrollback: [],
    dirty: true,
  };

  function scrollUp() {
    const top = st.lines.shift();
    st.scrollback.push(top);
    if (st.scrollback.length > maxScrollback) st.scrollback.shift();
    st.lines.push(makeRow(st.cols));
  }

  function newline() {
    st.cy++;
    if (st.cy >= st.rows) {
      st.cy = st.rows - 1;
      scrollUp();
    }
    st.dirty = true;
  }

  function putChar(ch) {
    if (st.cx >= st.cols) {
      st.cx = 0;
      newline();
    }
    st.lines[st.cy][st.cx] = { ch, fg: st.fg, bg: st.bg, bold: st.bold };
    st.cx++;
    st.dirty = true;
  }

  function clearLine(mode = 0) {
    const row = st.lines[st.cy];
    if (mode === 2) {
      for (let i = 0; i < st.cols; i++) row[i] = emptyCell();
    } else if (mode === 1) {
      for (let i = 0; i <= Math.min(st.cx, st.cols - 1); i++) row[i] = emptyCell();
    } else {
      for (let i = st.cx; i < st.cols; i++) row[i] = emptyCell();
    }
    st.dirty = true;
  }

  function clearScreen(mode = 2) {
    if (mode === 2 || mode === 3) {
      st.lines = Array.from({ length: st.rows }, () => makeRow(st.cols));
      if (mode === 3) st.scrollback = [];
      st.cx = 0;
      st.cy = 0;
    } else if (mode === 0) {
      clearLine(0);
      for (let r = st.cy + 1; r < st.rows; r++) st.lines[r] = makeRow(st.cols);
    } else if (mode === 1) {
      clearLine(1);
      for (let r = 0; r < st.cy; r++) st.lines[r] = makeRow(st.cols);
    }
    st.dirty = true;
  }

  function reset() {
    st.fg = null;
    st.bg = null;
    st.bold = false;
    clearScreen(3);
  }

  function resize(newCols, newRows) {
    if (newCols === st.cols && newRows === st.rows) return;
    const next = Array.from({ length: newRows }, (_, r) => {
      const old = st.lines[r] || [];
      return Array.from({ length: newCols }, (_, c) => old[c] || emptyCell());
    });
    st.cols = newCols;
    st.rows = newRows;
    st.lines = next;
    st.cx = Math.min(st.cx, newCols - 1);
    st.cy = Math.min(st.cy, newRows - 1);
    st.dirty = true;
  }

  return {
    state: st,
    putChar,
    newline,
    clearLine,
    clearScreen,
    reset,
    resize,
  };
}
