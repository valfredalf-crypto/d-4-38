import test from 'node:test';
import assert from 'node:assert/strict';
import { amountIn, cleanName, parseShotText, shotIndex, matchShotName, sureMatch, applyShot } from '../public/js/portfolio-shot.js';

const LIST = [
  { symbol: 'LS:1', isin: 'IE00B4L5Y983', name: 'Core MSCI World USD (Acc)', type: 'etf' },
  { symbol: 'LS:2', isin: 'IE00B0M62Q58', name: 'MSCI World USD (Dist)', type: 'etf' },
  { symbol: 'LS:3', isin: 'LU1681038326', name: 'NASDAQ 100 USD (Acc)', type: 'etf' },
  { symbol: 'LS:4', isin: 'US0378331005', name: 'Apple', type: 'stock' },
  { symbol: 'LS:5', isin: 'US5949181045', name: 'Microsoft', type: 'stock' },
  { symbol: 'LS:6', isin: 'US2546871060', name: 'Walt Disney', type: 'stock' },
  { symbol: 'LS:7', isin: 'CA25472W1059', name: 'Walt Disney (CDR)', type: 'stock' },
  { symbol: 'LS:8', isin: 'DE0007164600', name: 'SAP', type: 'stock' },
  { symbol: 'BTC-EUR', name: 'Bitcoin', type: 'crypto' },
  { symbol: 'LS:9', isin: 'US0378331005', name: 'Apple', type: 'stock' }, // stesso ISIN, altro simbolo
];
const IDX = shotIndex(LIST);

test('importi in euro: formato italiano, percentuali escluse', () => {
  assert.equal(amountIn('Apple 1.234,56 €').value, 1234.56);
  assert.equal(amountIn('Apple 1.234,56 €').index, 6);
  assert.equal(amountIn('SAP 987,00 € +3,20 %').value, 987);
  assert.equal(amountIn('▲ 12,34 %'), null);
  assert.equal(amountIn('Bitcoin 12 345,67 EUR').value, 12345.67);
  assert.equal(amountIn('€ 250,00').value, 250);
  assert.equal(amountIn('Microsoft'), null);
});

test('testo dello screenshot → posizioni, senza totali e liquidità', () => {
  const text = ['Portafoglio', '12.345,67 €', '▲ 123,45 € · 1,01 %', 'Investimenti', '@ Core MSCI World USD (Acc) 5.000,10 €', '+4,20 %', '| Apple 1.234,56 €', '▼ 0,80 %', 'Walt Disney', '987,00 €', 'Liquidità 250,00 €', 'Liquidita 250,00 €', 'Microsoft 0,00 €'].join('\n');
  assert.deepEqual(parseShotText(text).map((r) => [r.name, r.amount]), [['Core MSCI World USD (Acc)', 5000.1], ['Apple', 1234.56], ['Walt Disney', 987]]);
  assert.deepEqual(parseShotText(''), []);
  assert.equal(cleanName('© | Apple .'), 'Apple');
  assert.equal(cleanName('3M'), '3M');
});

test('abbinamento dei nomi: classi del fondo, errori di lettura, nomi troncati', () => {
  const top = (n) => matchShotName(n, IDX)[0]?.inst.isin ?? matchShotName(n, IDX)[0]?.inst.symbol;
  assert.equal(top('Core MSCI World USD (Acc)'), 'IE00B4L5Y983');
  assert.equal(top('MSCI World USD (Dist)'), 'IE00B0M62Q58');
  assert.equal(top('NASDAQ 100 USD (Acc)'), 'LU1681038326');
  assert.equal(top('Micros0ft'), 'US5949181045'); // una lettera letta male
  assert.equal(top('Walt Disn'), 'US2546871060'); // nome troncato
  assert.equal(top('Bitcoin'), 'BTC-EUR');
  assert.deepEqual(matchShotName('Zzzz Qqqq', IDX), []);
  assert.equal(matchShotName('Apple', IDX).length, 1); // stesso ISIN una volta sola
  assert.equal(sureMatch(matchShotName('Apple', IDX)), true);
  assert.equal(sureMatch(matchShotName('Walt Disney', IDX)), true); // il titolo, non il certificato
  assert.equal(sureMatch(matchShotName('World', IDX)), false); // troppo vago: due fondi alla pari
  assert.equal(sureMatch([]), false);
  // una lettera diversa non basta per un abbinamento sicuro (es. «Liquidita» letto al posto di «Liquidia»)
  const near = shotIndex([{ symbol: 'L', isin: 'US53635D2027', name: 'Liquidia', type: 'stock' }]);
  assert.equal(matchShotName('Liquidita', near)[0].score, 0.8);
  assert.equal(sureMatch(matchShotName('Liquidita', near)), false);
  assert.equal(sureMatch(matchShotName('Liquidia', near)), true);
  // due fondi con le stesse parole: vince, ed è sicuro, solo quello con il nome identico a quello letto
  const twins = shotIndex([{ symbol: 'A', isin: 'IE000SB4G4I4', name: 'Nasdaq-100 USD (Acc)', type: 'etf' }, { symbol: 'B', isin: 'LU1681038326', name: 'NASDAQ 100 USD (Acc)', type: 'etf' }]);
  assert.equal(matchShotName('NASDAQ 100 USD (Acc)', twins)[0].inst.isin, 'LU1681038326');
  assert.equal(sureMatch(matchShotName('NASDAQ 100 USD (Acc)', twins)), true);
  assert.equal(sureMatch(matchShotName('Nasdaq 100 Usd (Acc)', twins)), false);
});

test('applicazione al portafoglio: sostituire o aggiornare', () => {
  const base = { capital: 1000, years: [5], rows: [{ isin: 'IE00B4L5Y983', name: 'x', amount: 1000, ter: 0.002, cagr: 0.07, tax: 0.26, mdd: null, manual: ['cagr'] }], stocks: [{ isin: 'US5949181045', name: 'Microsoft', amount: 300 }], bonds: [] };
  const pos = [{ inst: LIST[0], amount: 5000.1 }, { inst: LIST[3], amount: 1234.56 }, { inst: LIST[8], amount: 50 }, { inst: LIST[3], amount: 100 }];
  const rep = applyShot(JSON.parse(JSON.stringify(base)), pos, 'replace');
  assert.deepEqual(rep.portfolio.rows.map((r) => [r.isin, r.amount]), [['IE00B4L5Y983', 5000.1]]);
  assert.deepEqual(rep.portfolio.stocks.map((r) => [r.isin, r.amount]), [['US0378331005', 1334.56], ['BTC-EUR', 50]]); // Apple due volte: somma
  assert.equal(rep.added, 3);
  assert.deepEqual(rep.portfolio.years, [5]);
  const mer = applyShot(JSON.parse(JSON.stringify(base)), pos.slice(0, 2), 'merge');
  assert.deepEqual(mer.portfolio.rows.map((r) => [r.isin, r.amount, r.cagr]), [['IE00B4L5Y983', 5000.1, 0.07]]); // importo aggiornato, il resto intatto
  assert.deepEqual(mer.portfolio.stocks.map((r) => r.isin), ['US5949181045', 'US0378331005']);
  assert.deepEqual([mer.added, mer.updated], [1, 1]);
  assert.equal(applyShot(base, [{ inst: LIST[3], amount: 0 }], 'merge').added, 0);
});
