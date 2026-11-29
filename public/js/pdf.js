// Scheda dello strumento in PDF, senza librerie esterne: il file si costruisce nel browser (anche sul telefono) e resta
// leggibile ovunque. Testo vero (selezionabile) con i caratteri standard Helvetica; i grafici entrano come immagini JPEG.
// Funzioni pure: il contenuto arriva come elenco di «blocchi» (titoli, riquadri, tabelle, barre, immagini), già estratti
// dalla scheda; la misura del testo si può passare da fuori (nel browser: canvas), altrimenti si usa una stima.

export const PDF_PAGE = { w: 595.28, h: 841.89, margin: 36 };

// Caratteri di Windows-1252 fuori da Latin-1 (i soli, oltre a Latin-1, che i caratteri standard del PDF sanno scrivere)
const CP1252 = { 0x20ac: 0x80, 0x201a: 0x82, 0x0192: 0x83, 0x201e: 0x84, 0x2026: 0x85, 0x2020: 0x86, 0x2021: 0x87, 0x02c6: 0x88, 0x2030: 0x89, 0x0160: 0x8a, 0x2039: 0x8b, 0x0152: 0x8c, 0x017d: 0x8e, 0x2018: 0x91, 0x2019: 0x92, 0x201c: 0x93, 0x201d: 0x94, 0x2022: 0x95, 0x2013: 0x96, 0x2014: 0x97, 0x02dc: 0x98, 0x2122: 0x99, 0x0161: 0x9a, 0x203a: 0x9b, 0x0153: 0x9c, 0x017e: 0x9e, 0x0178: 0x9f };
// Simboli usati nelle schede che quei caratteri non hanno: si scrivono in chiaro invece di sparire
const SUBST = { '−': '-', '→': '->', '←': '<-', '≥': '>=', '≤': '<=', '≈': '~', '≠': '!=', 'γ': 'gamma', 'β': 'beta', 'σ': 'sigma', 'μ': 'mu', '⅓': '1/3', '⅔': '2/3', '✓': 'OK', '✔': 'OK', '✅': 'OK', '✗': 'NO', '✕': 'x', '⚠': '(!)', '⭐': '*', '☆': '*', '★': '*', '▲': '^', '▼': 'v', ' ': ' ', ' ': ' ', ' ': ' ', ' ': ' ', '‑': '-', '‐': '-', '∞': 'infinito' };

/** Testo ripulito: solo caratteri che il PDF sa scrivere; i simboli noti diventano parole, gli altri (emoji) si tolgono. */
export function pdfClean(text) {
  let out = '';
  for (const ch of String(text ?? '').normalize('NFC')) {
    if (SUBST[ch] != null) {
      out += SUBST[ch];
      continue;
    }
    const c = ch.codePointAt(0);
    if (c === 9 || c === 10 || c === 13) out += ' ';
    else if (c < 32 || (c >= 0x7f && c < 0xa0)) continue;
    else if (c < 0x100 || CP1252[c] != null) out += ch;
    else if (c < 0x2000) out += '?'; // lettera di un altro alfabeto
    // oltre: emoji, frecce, selettori di variante → niente
  }
  return out.replace(/ {2,}/g, ' ').trim();
}

/** Stringa PDF tra parentesi: byte Windows-1252, quelli non ASCII in ottale (il file resta ASCII tranne le immagini). */
export function pdfString(clean) {
  let out = '(';
  for (const ch of clean) {
    const u = ch.codePointAt(0);
    const b = u < 0x100 ? u : CP1252[u];
    if (b == null) continue;
    if (b === 0x28 || b === 0x29 || b === 0x5c) out += '\\' + String.fromCharCode(b);
    else if (b < 0x80) out += String.fromCharCode(b);
    else out += '\\' + b.toString(8).padStart(3, '0');
  }
  return out + ')';
}

// Stima della larghezza del testo (frazione del corpo) quando non c'è una misura vera: lettere strette, larghe, maiuscole, cifre
const NARROW = new Set("iIjl.,;:!|'` ftr()[]/\\-·");
const WIDE = new Set('mwMW%@—½');
export function approxWidth(text, size, bold = false) {
  let w = 0;
  for (const ch of text) w += NARROW.has(ch) ? 0.3 : WIDE.has(ch) ? 0.86 : ch >= 'A' && ch <= 'Z' ? 0.68 : 0.556;
  return w * size * (bold ? 1.05 : 1);
}

/** Va a capo sulle parole entro `width`; una parola più lunga della riga si spezza. */
export function wrapText(text, width, size, bold, measure = approxWidth) {
  const clean = pdfClean(text);
  if (!clean) return [];
  const lines = [];
  let cur = '';
  const push = () => {
    if (cur) lines.push(cur);
    cur = '';
  };
  for (let word of clean.split(' ')) {
    const tryLine = cur ? cur + ' ' + word : word;
    if (measure(tryLine, size, bold) <= width) {
      cur = tryLine;
      continue;
    }
    push();
    while (measure(word, size, bold) > width && word.length > 1) {
      let n = word.length - 1;
      while (n > 1 && measure(word.slice(0, n), size, bold) > width) n--;
      lines.push(word.slice(0, n));
      word = word.slice(n);
    }
    cur = word;
  }
  push();
  return lines;
}

const COLORS = { text: [0.086, 0.125, 0.173], muted: [0.365, 0.4, 0.451], pos: [0.016, 0.471, 0.341], neg: [0.706, 0.137, 0.094], line: [0.85, 0.87, 0.9], bar: [0.059, 0.463, 0.431], soft: [0.94, 0.95, 0.96] };
const n2 = (x) => (Math.round(x * 100) / 100).toString();
const rgb = (c) => c.map(n2).join(' ');
const toneColor = (tone, muted) => (tone === 'pos' ? COLORS.pos : tone === 'neg' ? COLORS.neg : muted ? COLORS.muted : COLORS.text);

/**
 * Costruisce il PDF. doc = { title, sub, meta, footer, blocks }.
 * Blocchi: { type:'h', text } · { type:'p', text, size?, muted?, bold?, tone? } · { type:'kpis', items:[{ k, v, h, tone }] } ·
 * { type:'table', head:[cella]|null, rows:[[cella]] } con cella = { text, num?, tone?, bold?, muted? } ·
 * { type:'bars', rows:[{ label, value, pct, neg?, tone? }] } · { type:'image', jpeg:Uint8Array, w, h }.
 * Restituisce un Uint8Array (application/pdf).
 */
export function buildPdf(doc, { measure = approxWidth } = {}) {
  const { w: PW, h: PH, margin: M } = PDF_PAGE;
  const W = PW - 2 * M;
  const bottom = M + 22; // spazio del piè di pagina
  const pages = [];
  const images = [];
  let page = null;
  let y = 0;
  const newPage = () => {
    page = { ops: [] };
    pages.push(page);
    y = PH - M;
  };
  const ensure = (h) => {
    if (!page || y - h < bottom) newPage();
  };
  const text = (str, x, yy, size, { bold = false, color = COLORS.text, align = 'left', width = 0 } = {}) => {
    const clean = pdfClean(str);
    if (!clean) return;
    let px = x;
    if (align === 'right') px = x + width - measure(clean, size, bold);
    else if (align === 'center') px = x + (width - measure(clean, size, bold)) / 2;
    page.ops.push(`BT /${bold ? 'F2' : 'F1'} ${n2(size)} Tf ${rgb(color)} rg ${n2(px)} ${n2(yy)} Td ${pdfString(clean)} Tj ET`);
  };
  const rule = (x1, yy, x2, color = COLORS.line, width = 0.5) => page.ops.push(`${rgb(color)} RG ${n2(width)} w ${n2(x1)} ${n2(yy)} m ${n2(x2)} ${n2(yy)} l S`);
  const rect = (x, yy, w, h, color) => page.ops.push(`${rgb(color)} rg ${n2(x)} ${n2(yy)} ${n2(w)} ${n2(h)} re f`);
  const box = (x, yy, w, h, color = COLORS.line) => page.ops.push(`${rgb(color)} RG 0.5 w ${n2(x)} ${n2(yy)} ${n2(w)} ${n2(h)} re S`);
  /** Paragrafo che può proseguire sulla pagina dopo. */
  const para = (str, { size = 8.5, bold = false, color = COLORS.text, x = M, width = W, gap = 4 } = {}) => {
    const lh = size * 1.32;
    for (const line of wrapText(str, width, size, bold, measure)) {
      ensure(lh);
      y -= lh;
      text(line, x, y + lh * 0.24, size, { bold, color });
    }
    y -= gap;
  };

  newPage();
  // intestazione
  para(doc.title || 'Scheda', { size: 16, bold: true, gap: 2 });
  if (doc.sub) para(doc.sub, { size: 9, color: COLORS.muted, gap: 1 });
  if (doc.meta) para(doc.meta, { size: 8, color: COLORS.muted, gap: 4 });
  rule(M, y, M + W);
  y -= 8;

  const imageSize = (b) => {
    const scale = Math.min(W / b.w, 230 / b.h);
    return [b.w * scale, b.h * scale];
  };
  const blocks = (doc.blocks || []).filter(Boolean);
  for (let bi = 0; bi < blocks.length; bi++) {
    const b = blocks[bi];
    if (b.type === 'h') {
      // un titolo non resta solo in fondo alla pagina: se dopo c'è un grafico o un gruppo di barre, vanno insieme
      const next = blocks[bi + 1];
      const after = next?.type === 'image' && next.w > 0 && next.h > 0 ? imageSize(next)[1] + 8 : next?.type === 'bars' ? Math.min((next.rows || []).length, 12) * 15 + 6 : 24;
      ensure(24 + after);
      y -= 6;
      para(b.text, { size: 11, bold: true, gap: 3 });
    } else if (b.type === 'p') {
      const size = b.size || 8.5;
      para(b.text, { size, bold: !!b.bold, color: toneColor(b.tone, b.muted), gap: 4 });
    } else if (b.type === 'kpis') {
      const gap = 8;
      const cw = (W - gap) / 2;
      const pad = 6;
      const cells = (b.items || []).map((it) => ({
        k: wrapText(it.k, cw - 2 * pad, 7.5, false, measure),
        v: wrapText(it.v, cw - 2 * pad, 11.5, true, measure),
        h: wrapText(it.h, cw - 2 * pad, 7, false, measure),
        tone: it.tone,
      }));
      const height = (c) => 2 * pad + c.k.length * 9.5 + c.v.length * 14.5 + c.h.length * 8.8;
      for (let i = 0; i < cells.length; i += 2) {
        const row = cells.slice(i, i + 2);
        const rh = Math.min(Math.max(...row.map(height)), PH - M - bottom);
        ensure(rh + 6);
        row.forEach((c, k) => {
          const x = M + k * (cw + gap);
          box(x, y - rh, cw, rh);
          let yy = y - pad;
          for (const line of c.k) {
            yy -= 9.5;
            text(line, x + pad, yy + 2.2, 7.5, { color: COLORS.muted });
          }
          for (const line of c.v) {
            yy -= 14.5;
            text(line, x + pad, yy + 3.4, 11.5, { bold: true, color: toneColor(c.tone) });
          }
          for (const line of c.h) {
            yy -= 8.8;
            if (yy < y - rh + 1) break; // riquadro più alto di una pagina: il testo in eccesso si tronca
            text(line, x + pad, yy + 2.1, 7, { color: COLORS.muted });
          }
        });
        y -= rh + 6;
      }
      y -= 2;
    } else if (b.type === 'table') {
      const size = 7.8;
      const lh = size * 1.3;
      const padX = 4;
      const all = [...(b.head ? [b.head] : []), ...(b.rows || [])];
      const nCol = Math.max(0, ...all.map((r) => r.length));
      if (!nCol) continue;
      const sum = (a) => a.reduce((t, x) => t + x, 0);
      const colMax = (fn) => Array.from({ length: nCol }, (_, c) => Math.max(0, ...all.map((r) => (r[c] ? fn(pdfClean(r[c].text)) : 0))) + 2 * padX + 1);
      const nat = colMax((t) => measure(t, size, true)); // tutto su una riga
      const least = colMax((t) => Math.max(0, ...t.split(' ').map((w) => measure(w, size, true)))); // la parola più lunga non si spezza
      // Se la tabella non entra: ogni colonna parte dalla sua parola più lunga, poi lo spazio che resta va prima alle
      // colonne a cui ne manca poco (numeri, etichette brevi restano su una riga), il resto alle colonne di testo lungo.
      let widths = nat.slice();
      if (sum(nat) > W) {
        widths = least.slice();
        let room = W - sum(least);
        if (room < 0) widths = least.map((x) => (x * W) / sum(least));
        else {
          const order = nat.map((x, c) => [x - least[c], c]).sort((a, b) => a[0] - b[0]);
          order.forEach(([want, c], k) => {
            const give = Math.min(want, room / (order.length - k));
            widths[c] += give;
            room -= give;
          });
        }
      }
      const xs = widths.reduce((acc, x) => [...acc, acc[acc.length - 1] + x], [M]);
      const drawRow = (r, head) => {
        const lines = r.map((cell, c) => (cell ? wrapText(cell.text, widths[c] - 2 * padX, size, head || !!cell.bold, measure) : []));
        const rh = Math.max(1, ...lines.map((l) => l.length)) * lh + 5;
        ensure(rh);
        lines.forEach((ls, c) => {
          const cell = r[c];
          ls.forEach((line, k) => text(line, xs[c] + padX, y - 3 - (k + 1) * lh + lh * 0.26, size, { bold: head || !!cell.bold, color: head ? COLORS.text : toneColor(cell.tone, cell.muted), align: cell.num ? 'right' : 'left', width: widths[c] - 2 * padX }));
        });
        y -= rh;
        rule(M, y, xs[nCol], head ? COLORS.muted : COLORS.line, head ? 0.7 : 0.4);
      };
      if (b.head) {
        ensure(lh * 3 + 12);
        drawRow(b.head, true);
      }
      for (const r of b.rows || []) {
        const before = pages.length;
        drawRow(r, false);
        if (pages.length !== before && b.head) {
          // la riga è finita su una pagina nuova: l'intestazione si ripete sopra di lei
          page.ops.length = 0;
          y = PH - M;
          drawRow(b.head, true);
          drawRow(r, false);
        }
      }
      y -= 6;
    } else if (b.type === 'bars') {
      const size = 8;
      const labelW = W * 0.5;
      const valueW = 52;
      const barX = M + labelW + 6;
      const barW = W - labelW - valueW - 12;
      for (const r of b.rows || []) {
        const lines = wrapText(r.label, labelW, size, false, measure);
        const rh = Math.max(1, lines.length) * size * 1.3 + 4;
        ensure(rh);
        lines.forEach((line, k) => text(line, M, y - (k + 1) * size * 1.3 + 2, size));
        const by = y - size * 1.3 + 0.5;
        rect(barX, by, barW, 6, COLORS.soft);
        const pct = Math.max(0, Math.min(100, Number(r.pct) || 0));
        if (pct > 0) rect(barX, by, (barW * pct) / 100, 6, r.neg ? COLORS.neg : COLORS.bar);
        text(r.value, M + W - valueW, y - size * 1.3 + 2, size, { bold: true, color: toneColor(r.tone), align: 'right', width: valueW });
        y -= rh;
      }
      y -= 4;
    } else if (b.type === 'image' && b.jpeg?.length && b.w > 0 && b.h > 0) {
      const [iw, ih] = imageSize(b);
      ensure(ih + 6);
      images.push(b);
      page.ops.push(`q ${n2(iw)} 0 0 ${n2(ih)} ${n2(M)} ${n2(y - ih)} cm /Im${images.length} Do Q`);
      y -= ih + 6;
    }
  }

  // piè di pagina su ogni pagina
  pages.forEach((pg, k) => {
    page = pg;
    rule(M, M + 16, M + W);
    const foot = wrapText(doc.footer || '', W - 60, 6.8, false, measure).slice(0, 2);
    foot.forEach((line, i) => text(line, M, M + 7 - i * 8.4, 6.8, { color: COLORS.muted }));
    text(`${k + 1} / ${pages.length}`, M, M + 7, 6.8, { color: COLORS.muted, align: 'right', width: W });
  });

  // ---- file: oggetti, tabella dei riferimenti, coda
  const enc = (s) => {
    const a = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) a[i] = s.charCodeAt(i) & 0xff;
    return a;
  };
  const chunks = [];
  let size = 0;
  const offsets = [];
  const put = (data) => {
    const a = typeof data === 'string' ? enc(data) : data;
    chunks.push(a);
    size += a.length;
  };
  const obj = (id, body, stream) => {
    offsets[id] = size;
    put(`${id} 0 obj\n${body}\n`);
    if (stream) {
      put('stream\n');
      put(stream);
      put('\nendstream\n');
    }
    put('endobj\n');
  };
  put('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n');
  const firstImg = 5;
  const firstPage = firstImg + images.length;
  const infoId = firstPage + pages.length * 2;
  const pageId = (k) => firstPage + k * 2;
  obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
  obj(2, `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, k) => `${pageId(k)} 0 R`).join(' ')}] >>`);
  obj(3, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  obj(4, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
  images.forEach((im, k) => obj(firstImg + k, `<< /Type /XObject /Subtype /Image /Width ${Math.round(im.w)} /Height ${Math.round(im.h)} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${im.jpeg.length} >>`, im.jpeg));
  const xobj = images.length ? ` /XObject << ${images.map((_, k) => `/Im${k + 1} ${firstImg + k} 0 R`).join(' ')} >>` : '';
  pages.forEach((pg, k) => {
    const content = enc(pg.ops.join('\n'));
    obj(pageId(k), `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PW} ${PH}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >>${xobj} >> /Contents ${pageId(k) + 1} 0 R >>`);
    obj(pageId(k) + 1, `<< /Length ${content.length} >>`, content);
  });
  obj(infoId, `<< /Title ${pdfString(pdfClean(doc.title || 'Scheda'))} /Producer (TR Monte Carlo) >>`);
  const xref = size;
  let table = `xref\n0 ${infoId + 1}\n0000000000 65535 f \n`;
  for (let id = 1; id <= infoId; id++) table += `${String(offsets[id]).padStart(10, '0')} 00000 n \n`;
  put(table);
  put(`trailer\n<< /Size ${infoId + 1} /Root 1 0 R /Info ${infoId} 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  const out = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}
