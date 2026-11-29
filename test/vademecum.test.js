import test from 'node:test';
import assert from 'node:assert/strict';
import { VM_SECTIONS, VM, vmBuy, vmSell, buyChecks, sellSignals } from '../public/js/vademecum.js';

// Azione che supera tutti i controlli del vademecum
const STOCK = { type: 'stock', leveraged: false, penny: false, pm6Now: 0.08, pGain: 0.62, y1: 0.07, y3: 0.2, y5: 0.35, eff: 0.3, riskAdj: 0.1, asym: 0.7, growth: 0.12, analysts: 12, anWarn: false, mcap: 5e9, price: 40, sellMedian: 0.01, sellP: 0.56 };
// ETF ampio ad accumulazione che supera tutti i controlli
const ETF = { type: 'etf', leveraged: false, penny: false, pm6Now: 0.06, pGain: 0.68, y1: 0.05, y3: 0.16, y5: 0.28, eff: 0.3, riskAdj: 0.11, asym: 0.62, acc: true, aum: 22e9, ter: 0.0007, top10: 0.21, holdings: true, global: false, sellMedian: 0.004, sellP: 0.55 };

test('vademecum: quattro sezioni, azioni ed ETF, acquisto e vendita', () => {
  assert.deepEqual(Object.keys(VM_SECTIONS), ['vmBuyStock', 'vmSellStock', 'vmBuyEtf', 'vmSellEtf']);
  assert.deepEqual(VM_SECTIONS.vmBuyStock, { type: 'stock', side: 'buy', label: 'Azioni da comprare' });
  assert.deepEqual(VM_SECTIONS.vmSellEtf, { type: 'etf', side: 'sell', label: 'ETF da vendere' });
  assert.equal(vmBuy(null), null);
  assert.equal(vmBuy({ type: 'crypto' }), null);
  assert.equal(vmSell({ type: 'crypto' }), null);
});

test('vademecum, acquisto azioni: tutti i controlli superati = 100%, ogni controllo mancato abbassa l’aderenza', () => {
  const full = vmBuy(STOCK);
  assert.equal(full.include, true);
  assert.equal(full.total, 13);
  assert.equal(full.passed, 13);
  assert.equal(full.pct, 1);
  assert.ok(full.checks.every((c) => c.ok && c.label && c.tag));
  // controlli di qualità mancati: resta in elenco, con aderenza più bassa
  const fewAn = vmBuy({ ...STOCK, analysts: 2 });
  assert.equal(fewAn.include, true);
  assert.equal(fewAn.passed, 12);
  assert.deepEqual(fewAn.checks.filter((c) => !c.ok).map((c) => c.key), ['an']);
  assert.ok(fewAn.score < full.score);
  assert.equal(vmBuy({ ...STOCK, anWarn: true }).passed, 12); // prezzo obiettivo poco attendibile
  assert.equal(vmBuy({ ...STOCK, growth: -0.02, mcap: 5e8 }).passed, 11);
  assert.equal(vmBuy({ ...STOCK, pm6Now: 0.03 }).passed, 12); // sale, ma meno del 5%
  assert.equal(vmBuy({ ...STOCK, asym: 1.4, riskAdj: -0.05 }).passed, 11);
  // soglie: 3 anni oltre il 10%, 5 anni oltre il 20% (su 10.000 €: 1.000 € e 2.000 €)
  assert.equal(VM.y3, 0.1);
  assert.equal(VM.y5, 0.2);
  const lowLong = vmBuy({ ...STOCK, y3: 0.08, y5: 0.15 });
  assert.equal(lowLong.include, true); // positivi: resta in elenco
  assert.equal(lowLong.passed, 11);
});

test('vademecum, acquisto: i controlli di base escludono dall’elenco', () => {
  assert.equal(vmBuy({ ...STOCK, pm6Now: -0.01 }).include, false); // il modello vede il prezzo scendere
  assert.equal(vmBuy({ ...STOCK, pm6Now: 0 }).include, false);
  assert.equal(vmBuy({ ...STOCK, pGain: 0.54 }).include, false);
  assert.equal(vmBuy({ ...STOCK, pGain: 0.55 }).include, true);
  assert.equal(vmBuy({ ...STOCK, y1: 0 }).include, false);
  assert.equal(vmBuy({ ...STOCK, y3: -0.01 }).include, false);
  assert.equal(vmBuy({ ...STOCK, y5: null }).include, false); // dato mancante: non si può dire che convenga
  assert.equal(vmBuy({ ...STOCK, penny: true, price: 0.3 }).include, false); // titolo a centesimi
  assert.equal(vmBuy({ ...ETF, leveraged: true }).include, false);
  assert.equal(vmBuy({ ...STOCK, pm6Now: NaN }).include, false);
});

test('vademecum, acquisto ETF: accumulazione, patrimonio, costo, diversificazione; soglie più severe per gli indici globali', () => {
  const full = vmBuy(ETF);
  assert.equal(full.include, true);
  assert.equal(full.total, 14);
  assert.equal(full.passed, 14);
  assert.deepEqual(vmBuy({ ...ETF, acc: false }).checks.filter((c) => !c.ok).map((c) => c.key), ['acc']);
  assert.deepEqual(vmBuy({ ...ETF, aum: 3e8, ter: 0.0045, top10: 0.6, holdings: false }).checks.filter((c) => !c.ok).map((c) => c.key), ['aum', 'ter', 'top10', 'hold']);
  // 700 milioni e TER 0,28%: basta per un ETF qualsiasi, non per un indice globale (1 miliardo, 0,25%)
  assert.equal(vmBuy({ ...ETF, aum: 7e8, ter: 0.0028 }).passed, 14);
  assert.equal(vmBuy({ ...ETF, aum: 7e8, ter: 0.0028, global: true }).passed, 12);
  assert.equal(buyChecks({ ...ETF, global: true }).find((c) => c.key === 'aum').label, 'Patrimonio di almeno 1 miliardo (indice globale)');
  // a parità di controlli superati decide il guadagno netto efficiente
  assert.ok(vmBuy({ ...ETF, eff: 0.35 }).score > vmBuy({ ...ETF, eff: 0.3 }).score);
  // un controllo in più conta sempre più dello spareggio
  assert.ok(vmBuy({ ...ETF, eff: 0.05 }).score > vmBuy({ ...ETF, eff: 0.9, acc: false }).score);
});

test('vademecum, vendita: segnale dell’app o previsione a 6 mesi oltre il 5% sotto il prezzo', () => {
  // strumento sano: nessun segnale, fuori dall'elenco
  const ok = vmSell(STOCK);
  assert.equal(ok.include, false);
  assert.equal(ok.passed, 0);
  assert.equal(ok.pct, 0);
  // segnale dell'app: netto più probabile ≤ 0 e probabilità di guadagno < 50%
  const app = vmSell({ ...STOCK, sellMedian: -0.01, sellP: 0.45 });
  assert.equal(app.include, true);
  assert.deepEqual(app.checks.filter((c) => c.ok).map((c) => c.key), ['app']);
  assert.equal(vmSell({ ...STOCK, sellMedian: -0.01, sellP: 0.5 }).include, false); // probabilità non sotto il 50%
  assert.equal(vmSell({ ...STOCK, sellMedian: 0.001, sellP: 0.4 }).include, false); // netto ancora positivo
  // previsione a 6 mesi: sotto il −5% entra, tra 0 e −5% no
  assert.equal(vmSell({ ...STOCK, pm6Now: -0.03 }).include, false);
  const d5 = vmSell({ ...STOCK, pm6Now: -0.07 });
  assert.equal(d5.include, true);
  assert.deepEqual(d5.checks.filter((c) => c.ok).map((c) => c.key), ['dir5']);
  const d10 = vmSell({ ...STOCK, pm6Now: -0.12 });
  assert.deepEqual(d10.checks.filter((c) => c.ok).map((c) => c.key), ['dir5', 'dir10']);
  assert.ok(d10.score > d5.score);
  // il segnale dell'app pesa più di un segnale qualsiasi
  assert.ok(app.pct > d5.pct);
  // più segnali accesi = più in alto
  const bad = vmSell({ ...STOCK, pm6Now: -0.15, sellMedian: -0.04, sellP: 0.38, y1: -0.05, y3: -0.02, y5: -0.1, eff: -0.2, riskAdj: -0.4, growth: -0.1 });
  assert.equal(bad.passed, bad.total);
  assert.equal(bad.pct, 1);
  assert.ok(bad.score > d10.score && bad.score > app.score);
  assert.ok(bad.checks.every((c) => c.tag));
  // a parità di segnali, prima la previsione peggiore
  assert.ok(vmSell({ ...STOCK, pm6Now: -0.09 }).score > vmSell({ ...STOCK, pm6Now: -0.06 }).score);
});

test('vademecum, vendita: senza previsione lo strumento non si giudica; per gli ETF conta il patrimonio', () => {
  assert.equal(vmSell({ ...STOCK, pm6Now: null, sellMedian: -0.1, sellP: 0.2 }).include, false);
  assert.equal(vmSell({ ...STOCK, penny: true, pm6Now: -0.5, sellMedian: -0.1, sellP: 0.2 }).include, false);
  assert.equal(vmSell({ ...ETF, leveraged: true, pm6Now: -0.5 }).include, false);
  assert.ok(sellSignals(STOCK).some((s) => s.key === 'growth') && !sellSignals(STOCK).some((s) => s.key === 'aum'));
  assert.ok(sellSignals(ETF).some((s) => s.key === 'aum') && !sellSignals(ETF).some((s) => s.key === 'growth'));
  const tiny = vmSell({ ...ETF, pm6Now: -0.06, aum: 6e7 });
  assert.deepEqual(tiny.checks.filter((c) => c.ok).map((c) => c.key), ['dir5', 'aum']);
  // uno strumento non può stare insieme tra quelli da comprare e quelli da vendere
  for (const v of [STOCK, ETF, { ...STOCK, pm6Now: -0.07 }, { ...ETF, sellMedian: -0.02, sellP: 0.4, y1: -0.01 }]) assert.ok(!(vmBuy(v).include && vmSell(v).include));
});
