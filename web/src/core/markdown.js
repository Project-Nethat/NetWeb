/**
 * markdown.js — Lightweight, XSS-safe Markdown-to-HTML renderer for the Readwire Wiki.
 *
 * Supports:
 *   - Headings (#, ##, ###, ####)
 *   - Fenced code blocks (```lang ... ```)
 *   - Tables (| col | col |)
 *   - Blockquotes (> ...)
 *   - Ordered (1. ...) and Unordered (- / * ...) lists
 *   - Inline **bold**, *italic*, `code`, and [links](url)
 *   - Horizontal rules (---)
 */
import { escapeHtml } from './dom.js';

function renderInline(raw) {
  let s = escapeHtml(raw);
  // Inline code first so asterisks/underscores inside code aren't italicized
  s = s.replace(/`([^`]+)`/g, '<code class="wiki-inline-code">$1</code>');
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/\*([^*]+)\*/g, '<em>$1</em>');
  s = s.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2" target="_blank" rel="noopener" style="color:var(--accent);">$1</a>');
  return s;
}

export function renderMarkdown(mdText) {
  const lines = String(mdText || '').replace(/\r\n/g, '\n').split('\n');
  const out = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Fenced code block
    if (line.trim().startsWith('```')) {
      const lang = escapeHtml(line.trim().slice(3).trim());
      i++;
      const codeLines = [];
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(escapeHtml(lines[i]));
        i++;
      }
      if (i < lines.length) i++;
      out.push(
        `<pre class="console-out selectable mono" style="margin:10px 0;padding:10px 12px;overflow-x:auto;border:1px solid var(--border);" data-lang="${lang}">${codeLines.join('\n')}</pre>`,
      );
      continue;
    }

    // Horizontal rule
    if (/^\s*---+\s*$/.test(line)) {
      out.push('<hr style="border:none;border-top:1px solid var(--border);margin:14px 0;">');
      i++;
      continue;
    }

    // Headings
    const hm = line.match(/^(#{1,4})\s+(.+)$/);
    if (hm) {
      const lvl = hm[1].length;
      const styles = {
        1: 'margin:0 0 10px;font-size:20px;border-bottom:1px solid var(--border);padding-bottom:6px;',
        2: 'margin:18px 0 8px;font-size:15px;color:var(--accent);border-bottom:1px solid rgba(255,255,255,0.06);padding-bottom:4px;',
        3: 'margin:14px 0 6px;font-size:13px;font-weight:700;',
        4: 'margin:10px 0 4px;font-size:12px;font-weight:700;color:var(--text-secondary);',
      };
      out.push(`<h${lvl} style="${styles[lvl]}">${renderInline(hm[2])}</h${lvl}>`);
      i++;
      continue;
    }

    // Markdown table
    if (line.trim().startsWith('|') && i + 1 < lines.length && /^\s*\|[\s:-]+\|/.test(lines[i + 1])) {
      const parseCells = (row) => row.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
      const headers = parseCells(line);
      i += 2; // skip header + separator
      const rows = [];
      while (i < lines.length && lines[i].trim().startsWith('|')) {
        rows.push(parseCells(lines[i]));
        i++;
      }
      const th = headers.map((h) => `<th style="text-align:left;padding:6px 8px;border:1px solid var(--border);background:var(--surface-elevated);">${renderInline(h)}</th>`).join('');
      const trs = rows.map((r) => `<tr>${r.map((c) => `<td style="padding:5px 8px;border:1px solid var(--border);vertical-align:top;">${renderInline(c)}</td>`).join('')}</tr>`).join('');
      out.push(`<div style="overflow-x:auto;margin:10px 0;"><table style="width:100%;border-collapse:collapse;font-size:12px;"><thead><tr>${th}</tr></thead><tbody>${trs}</tbody></table></div>`);
      continue;
    }

    // Blockquote
    if (line.trim().startsWith('>')) {
      const bqLines = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        bqLines.push(renderInline(lines[i].trim().replace(/^>\s?/, '')));
        i++;
      }
      out.push(`<blockquote style="margin:10px 0;padding:8px 12px;border-left:3px solid var(--accent);background:rgba(255,255,255,0.02);font-size:12.5px;">${bqLines.join('<br>')}</blockquote>`);
      continue;
    }

    // Unordered list
    if (/^\s*[-*]\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
        items.push(`<li style="margin:3px 0;">${renderInline(lines[i].replace(/^\s*[-*]\s+/, ''))}</li>`);
        i++;
      }
      out.push(`<ul style="margin:6px 0 10px 20px;padding:0;font-size:12.5px;line-height:1.55;">${items.join('')}</ul>`);
      continue;
    }

    // Ordered list
    if (/^\s*\d+\.\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(`<li style="margin:3px 0;">${renderInline(lines[i].replace(/^\s*\d+\.\s+/, ''))}</li>`);
        i++;
      }
      out.push(`<ol style="margin:6px 0 10px 20px;padding:0;font-size:12.5px;line-height:1.55;">${items.join('')}</ol>`);
      continue;
    }

    // Blank line
    if (!line.trim()) {
      i++;
      continue;
    }

    // Paragraph (coalesce consecutive plain lines)
    const pLines = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !lines[i].trim().startsWith('#') &&
      !lines[i].trim().startsWith('```') &&
      !lines[i].trim().startsWith('>') &&
      !lines[i].trim().startsWith('|') &&
      !/^\s*[-*]\s+/.test(lines[i]) &&
      !/^\s*\d+\.\s+/.test(lines[i]) &&
      !/^\s*---+\s*$/.test(lines[i])
    ) {
      pLines.push(renderInline(lines[i]));
      i++;
    }
    out.push(`<p style="margin:0 0 8px;font-size:12.5px;line-height:1.6;">${pLines.join(' ')}</p>`);
  }

  return out.join('\n');
}
