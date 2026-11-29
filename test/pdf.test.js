import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPdf, pdfClean, pdfString, wrapText, approxWidth, PDF_PAGE } from '../public/js/pdf.js';
import { cardFileName } from '../public/js/watch.js';

const latin = (bytes) => Buffer.from(bytes).toString('latin1');

test('testo del PDF: simboli fuori dai caratteri standard scritti in chiaro, emoji tolte', () => {
  assert.equal(pdfClean('−45,0% → 6.583 €'), '-45,0% -> 6.583 €');
  assert.equal(pdfClean('γ=0,5 · β 0,93 · ≥ 0% · ⅓ azioni · ½ ETF'), 'gamma=0,5 · beta 0,93 · >= 0% · 1/3 azioni · ½ ETF');
  assert.equal(pdfClean('📈 +12%  ⭐ Condividi\n«nome»'), '+12% * Condividi «nome»');
  assert.equal(pdfClean('⚠ rischio ✓ fisco'), '(!) rischio OK fisco');
  assert.equal(pdfClean(null), '');
  // stringa PDF: parentesi e barra protette, euro e lettere accentate in ottale (Windows-1252)
  assert.equal(pdfString('a(b)c\\'), '(a\\(b\\)c\\\\)');
  assert.equal(pdfString('€ è'), '(\\200 \\350)');
  assert.ok(/^[\x20-\x7e]*$/.test(pdfString(pdfClean('perché – «così» … 10 €'))), 'la stringa resta ASCII');
});

test('testo del PDF: a capo sulle parole entro la larghezza, parole troppo lunghe spezzate', () => {
  const lines = wrapText('uno due tre quattro cinque sei sette otto nove dieci', 60, 8);
  assert.ok(lines.length > 1);
  for (const l of lines) assert.ok(approxWidth(l, 8) <= 60, l);
  assert.equal(lines.join(' '), 'uno due tre quattro cinque sei sette otto nove dieci');
  const long = wrapText('x'.repeat(80), 50, 8);
  assert.ok(long.length > 1);
  assert.equal(long.join(''), 'x'.repeat(80));
  assert.deepEqual(wrapText('', 100, 8), []);
  // la misura passata da fuori (nel browser: canvas) decide dove si va a capo
  assert.equal(wrapText('aa bb cc', 100, 8, false, (t) => t.length * 40).length, 3);
});

test('scheda in PDF: file valido, testo, colori, tabelle, barre, immagini e più pagine', () => {
  const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 0xff, 0xd9]);
  const kpi = (k) => ({ k: `Indicatore ${k}`, v: k % 2 ? '+12,3%' : '−4,5%', tone: k % 2 ? 'pos' : 'neg', h: 'nota '.repeat(30) });
  const doc = {
    title: 'Primaris (REIT) — prova',
    sub: 'LS:1 · CA74167K1093 · Azione',
    meta: 'Scheda esportata il 29/11/2026, 02:10',
    footer: 'Stime del modello TR Monte Carlo, non una raccomandazione di investimento.',
    blocks: [
      { type: 'kpis', items: Array.from({ length: 19 }, (_, k) => kpi(k)) },
      { type: 'h', text: 'Ventaglio Monte Carlo (2000 scenari)' },
      { type: 'image', jpeg, w: 800, h: 400 },
      { type: 'p', text: '5–95% · 25–75% · mediana', size: 7.5, muted: true },
      { type: 'h', text: 'Probabilità di rendimento netto a 1 anno' },
      { type: 'bars', rows: [{ label: 'in perdita', value: '33%', pct: 32.6, neg: true }, { label: 'almeno pari (≥ 0%)', value: '67%', pct: 67.4 }] },
      { type: 'h', text: 'Prospettive delle partecipazioni' },
      { type: 'table', head: [{ text: 'Titolo' }, { text: 'Peso', num: true }, { text: 'Atteso / anno', num: true }], rows: Array.from({ length: 70 }, (_, k) => [{ text: `TIT${k}.DE` }, { text: '4,3%', num: true }, { text: '+17,9%', num: true, tone: 'pos' }]) },
      { type: 'table', head: null, rows: [[{ text: 'Recessione (mercato −30%) '.repeat(8) }, { text: '−27,9%', num: true, tone: 'neg' }, { text: 'Non vendere: sfruttare la flessibilità temporale fino al recupero. '.repeat(4), muted: true }]] },
      null,
      { type: 'sconosciuto', text: 'ignorato' },
    ],
  };
  const bytes = buildPdf(doc);
  assert.ok(bytes instanceof Uint8Array);
  const s = latin(bytes);
  assert.ok(s.startsWith('%PDF-1.4\n'));
  assert.ok(s.trimEnd().endsWith('%%EOF'));
  // la tabella dei riferimenti punta davvero all'inizio di ogni oggetto
  const xrefAt = Number(s.match(/startxref\n(\d+)\n%%EOF/)[1]);
  assert.equal(s.slice(xrefAt, xrefAt + 4), 'xref');
  const entries = [...s.slice(xrefAt).matchAll(/^(\d{10}) 00000 n $/gm)].map((m) => Number(m[1]));
  assert.ok(entries.length >= 8);
  entries.forEach((off, k) => assert.equal(s.slice(off, off + `${k + 1} 0 obj`.length), `${k + 1} 0 obj`));
  // ogni flusso ha la lunghezza dichiarata
  for (const m of s.matchAll(/\/Length (\d+) >>\nstream\n/g)) {
    const start = m.index + m[0].length;
    assert.equal(s.slice(start + Number(m[1]), start + Number(m[1]) + 10), '\nendstream');
  }
  const nPages = Number(s.match(/\/Type \/Pages \/Count (\d+)/)[1]);
  assert.ok(nPages >= 3, 'la scheda lunga va su più pagine');
  assert.equal((s.match(/\/Type \/Page /g) || []).length, nPages);
  assert.ok(s.includes(`/MediaBox [0 0 ${PDF_PAGE.w} ${PDF_PAGE.h}]`));
  assert.ok(s.includes('/BaseFont /Helvetica-Bold') && s.includes('/WinAnsiEncoding'));
  // contenuto: titolo, valori, intestazione della tabella ripetuta sulle pagine successive, piè di pagina numerato
  assert.ok(s.includes('(Primaris \\(REIT\\) \\227 prova) Tj'));
  assert.ok(s.includes('(+12,3%) Tj') && s.includes('(-4,5%) Tj'));
  assert.ok(s.includes('(TIT0.DE) Tj') && s.includes('(TIT69.DE) Tj'));
  assert.ok((s.match(/\(Titolo\) Tj/g) || []).length >= 2, 'intestazione ripetuta dopo il salto di pagina');
  assert.ok(s.includes(`(1 / ${nPages}) Tj`) && s.includes(`(${nPages} / ${nPages}) Tj`));
  assert.ok(s.includes('non una raccomandazione'));
  assert.ok(!s.includes('ignorato'));
  // verde per i valori positivi, rosso per i negativi
  assert.ok(/0\.02 0\.47 0\.34 rg [\d.]+ [\d.]+ Td \(\+12,3%\) Tj/.test(s));
  assert.ok(/0\.71 0\.14 0\.09 rg [\d.]+ [\d.]+ Td \(-4,5%\) Tj/.test(s));
  // immagine JPEG incorporata così com'è
  assert.ok(s.includes('/Subtype /Image /Width 800 /Height 400 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length 9 >>'));
  assert.ok(s.includes('/Im1 Do'));
  // niente testo fuori dalla pagina
  for (const m of s.matchAll(/rg ([\d.-]+) ([\d.-]+) Td/g)) {
    assert.ok(Number(m[1]) >= PDF_PAGE.margin - 0.5 && Number(m[1]) <= PDF_PAGE.w - PDF_PAGE.margin, `x ${m[1]}`);
    assert.ok(Number(m[2]) >= PDF_PAGE.margin - 4 && Number(m[2]) <= PDF_PAGE.h - PDF_PAGE.margin, `y ${m[2]}`);
  }
});

test('scheda in PDF: nelle tabelle strette i numeri restano su una riga e le parole non si spezzano', () => {
  const long = 'Guadagno netto medio su 2000 scenari (netto vero: 26% sulla plusvalenza alla vendita, nessun credito se in perdita, bollo 0,20%/anno, commissioni e spread)';
  const s = latin(
    buildPdf({
      title: 'T',
      blocks: [
        { type: 'table', head: null, rows: [[{ text: long }, { text: '+3767 €', num: true, tone: 'pos' }], [{ text: '= Netto Reale 5A (NR5)', bold: true }, { text: '+1951 €', num: true, bold: true }]] },
        { type: 'table', head: [{ text: 'Evento di mercato' }, { text: 'Impatto (β 0,93)', num: true }, { text: 'Capitale temporaneo', num: true }, { text: 'Tempo di recupero', num: true }, { text: 'Azione operativa' }], rows: [[{ text: 'Recessione + rischio proprio dello strumento (mercato −30%, volatilità propria 7%)' }, { text: '−32,7%', num: true }, { text: '6731,00 €', num: true }, { text: '≈ 58 mesi', num: true }, { text: 'È la «Perdita in stress test» della tabella: secondo la previsione usata per la probabilità di perdita, la probabilità di perdere almeno tanto entro 1 anno è 0%.', muted: true }]] },
        { type: 'h', text: 'Grafico' },
      ],
    }),
  );
  assert.ok(s.includes('(+3767 \\200) Tj') && s.includes('(+1951 \\200) Tj'), 'importo e simbolo dell’euro sulla stessa riga');
  assert.ok(s.includes('(6731,00 \\200) Tj') && s.includes('(~ 58 mesi) Tj') && s.includes('(-32,7%) Tj'));
  assert.ok(!/\(temporan\) Tj|\(eo\) Tj/.test(s), 'nessuna parola spezzata a metà');
  assert.ok(/\(Capitale( temporaneo)?\) Tj/.test(s) && /\((Capitale )?temporaneo\) Tj/.test(s));
});

test('scheda in PDF: il titolo di un grafico va sulla stessa pagina del grafico', () => {
  const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]);
  // paragrafi fino a lasciare in fondo alla pagina lo spazio per il titolo ma non per il grafico
  const blocks = [...Array.from({ length: 43 }, (_, k) => ({ type: 'p', text: `riga ${k}` })), { type: 'h', text: 'Ventaglio' }, { type: 'image', jpeg, w: 800, h: 400 }];
  const s = latin(buildPdf({ title: 'T', blocks }));
  const streams = [...s.matchAll(/stream\n([\s\S]*?)\nendstream/g)].map((m) => m[1]).filter((x) => x.includes(' Tj'));
  assert.equal(streams.length, 2);
  assert.ok(streams[0].includes('(riga 0) Tj') && streams[0].includes('(riga 42) Tj'), 'tutte le righe stanno nella prima pagina');
  assert.ok(!streams[0].includes('(Ventaglio) Tj'), 'il titolo non resta da solo in fondo alla prima pagina');
  assert.ok(streams[1].includes('(Ventaglio) Tj') && streams[1].includes('/Im1 Do'), 'titolo e grafico nella stessa pagina');
  // senza grafico dopo, lo stesso titolo sarebbe rimasto nella prima pagina
  const alone = latin(buildPdf({ title: 'T', blocks: [...blocks.slice(0, 44), { type: 'p', text: 'fine' }] }));
  assert.ok([...alone.matchAll(/stream\n([\s\S]*?)\nendstream/g)][0][1].includes('(Ventaglio) Tj'));
});

test('scheda in PDF: documento minimo e nome del file', () => {
  const s = latin(buildPdf({ title: 'X' }));
  assert.ok(s.includes('/Count 1'));
  assert.ok(s.includes('(X) Tj'));
  assert.ok(s.includes('(1 / 1) Tj'));
  const now = new Date(2026, 10, 29, 2, 10).getTime();
  assert.equal(cardFileName({ isin: 'CA74167K1093', name: 'Primaris REIT' }, now, 'pdf'), 'CA74167K1093 - Primaris REIT - 2026-11-29 0210.pdf');
  assert.equal(cardFileName({ isin: 'CA74167K1093', name: 'Primaris REIT' }, now), 'CA74167K1093 - Primaris REIT - 2026-11-29 0210.html');
});
