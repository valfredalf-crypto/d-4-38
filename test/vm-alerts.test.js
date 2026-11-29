import test from 'node:test';
import assert from 'node:assert/strict';
import { VM_TOP, VM_MIN_PCT, VM_TRACK_DAYS, VM_TRACK_MAX, vmTop, evaluateVm } from '../public/js/vm-alerts.js';

const NOW = new Date(2026, 10, 30, 10, 0).getTime();
const DAY = 864e5;
const it = (symbol, gain, pct = 1, extra = {}) => ({ symbol, isin: 'XX' + symbol, name: 'Nome ' + symbol, pct, passed: Math.round(pct * 13), total: 13, gain, p: 0.8, ...extra });
const section = (top) => [{ key: 'vmBuyStock', label: 'Azioni da comprare', gainLabel: 'a 5 anni', top }];

test('notifiche vademecum: i primi tre per guadagno netto atteso, solo con aderenza di almeno l’85%', () => {
  assert.equal(VM_TOP, 3);
  assert.equal(VM_MIN_PCT, 0.85);
  const top = vmTop([it('A', 0.2), it('B', 0.5, 0.8), it('C', 0.35, 0.92), it('D', 0.3), it('E', -0.1), it('F', 0.25, 0.85), it('G', null)]);
  assert.deepEqual(top.map((x) => x.symbol), ['C', 'D', 'F']); // B ha il guadagno più alto ma aderenza 80%: fuori
  assert.deepEqual(vmTop([]), []);
  assert.deepEqual(vmTop(null), []);
  assert.equal(vmTop([it('A', 0.2), it('B', 0.2)]).length, 2);
});

test('notifiche vademecum, acquisto: chi entra tra i primi viene segnalato una volta al giorno', () => {
  const first = evaluateVm(section([it('A', 0.34), it('B', 0.3)]), {}, null, NOW);
  assert.deepEqual(first.alerts.map((a) => [a.symbol, a.level]), [['A', 'buy'], ['B', 'buy']]);
  assert.ok(first.alerts[0].title.includes('1° in «Azioni da comprare»'));
  assert.ok(first.alerts[0].text.includes('+34,0% a 5 anni') && first.alerts[0].text.includes('probabilità di guadagno 80%') && first.alerts[0].text.includes('13/13'));
  assert.ok(first.alerts[0].text.includes('non una raccomandazione'));
  assert.equal(first.alerts[0].isin, 'XXA');
  assert.deepEqual(first.state.tops, { vmBuyStock: ['A', 'B'] });
  assert.deepEqual(Object.keys(first.state.tracked), ['A', 'B']);
  // controllo successivo nello stesso giorno: chi c'era già non è una novità (stessa chiave, nessuna nuova notifica)
  const second = evaluateVm(section([it('A', 0.34), it('C', 0.31), it('B', 0.3)]), {}, first.state, NOW + 3600e3);
  assert.deepEqual(second.alerts.map((a) => [a.symbol, a.level]), [['A', 'top'], ['C', 'buy'], ['B', 'top']]);
  assert.equal(second.alerts[0].key, first.alerts[0].key);
  assert.ok(second.alerts[1].text.includes('Nuovo tra i primi'));
  assert.equal(second.state.tracked.A.at, NOW); // la data della prima segnalazione resta
  assert.equal(second.state.tracked.C.at, NOW + 3600e3);
});

test('notifiche vademecum, vendita: uno strumento già segnalato mostra il segnale di vendita dell’app', () => {
  const prev = evaluateVm(section([it('A', 0.34), it('B', 0.3)]), {}, null, NOW).state;
  const later = NOW + DAY;
  const tracked = {
    A: { name: 'Nome A', isin: 'XXA', sellApp: true, sellDir: true, stillBuy: false, signals: ['segnale app', '6 mesi < −5%', '1 anno'], pm6: -0.08 },
    B: { name: 'Nome B', isin: 'XXB', sellApp: false, sellDir: false, stillBuy: true, signals: [], pm6: 0.04 },
  };
  const r = evaluateVm(section([it('B', 0.3), it('C', 0.28)]), tracked, prev, later);
  const sell = r.alerts.filter((a) => a.level === 'sell');
  assert.equal(sell.length, 1);
  assert.equal(sell[0].symbol, 'A');
  assert.ok(sell[0].title.includes('segnale di vendita'));
  assert.ok(sell[0].text.includes('Segnalato il 30/11 in «Azioni da comprare»') && sell[0].text.includes('sotto il 50%') && sell[0].text.includes('segnale app, 6 mesi < −5%, 1 anno'));
  assert.ok(sell[0].text.includes('non un ordine'));
  assert.ok(!r.alerts.some((a) => a.symbol === 'B' && (a.level === 'sell' || a.level === 'warn'))); // B è sano
  assert.ok(r.state.tracked.A, 'resta sotto controllo anche dopo il segnale');
});

test('notifiche vademecum: calo previsto a 6 mesi e uscita dai controlli sono avvisi, non segnali di vendita', () => {
  const prev = evaluateVm(section([it('A', 0.34), it('B', 0.3), it('C', 0.29)]), {}, null, NOW).state;
  const tracked = {
    A: { name: 'Nome A', isin: 'XXA', sellApp: false, sellDir: true, stillBuy: false, signals: ['6 mesi < −5%'], pm6: -0.07 },
    B: { name: 'Nome B', isin: 'XXB', sellApp: false, sellDir: false, stillBuy: false, signals: [], pm6: -0.01 },
    C: { name: 'Nome C', isin: 'XXC', sellApp: false, sellDir: false, stillBuy: true, signals: [], pm6: 0.03 },
  };
  const r = evaluateVm(section([it('D', 0.4)]), tracked, prev, NOW + DAY);
  const warn = r.alerts.filter((a) => a.level === 'warn');
  assert.deepEqual(warn.map((a) => a.symbol), ['A', 'B']);
  assert.ok(warn[0].title.includes('calo previsto a 6 mesi') && warn[0].text.includes('−7,0%'));
  assert.ok(warn[1].title.includes('non supera più i controlli'));
  assert.equal(r.alerts.filter((a) => a.level === 'sell').length, 0);
  // C è uscito dai primi tre ma supera ancora i controlli: nessun avviso
  assert.ok(!r.alerts.some((a) => a.symbol === 'C'));
});

test('notifiche vademecum: più sezioni, scadenza del controllo e limite degli strumenti seguiti', () => {
  const sections = [
    { key: 'vmBuyStock', label: 'Azioni da comprare', gainLabel: 'a 5 anni', top: [it('A', 0.34)] },
    { key: 'vmBuyShort', label: 'Breve orizzonte: azioni ed ETF a leva da comprare', gainLabel: 'a 90 giorni', top: [it('L', 0.11, 0.91, { more: 'a 30 giorni +4,0%' })] },
  ];
  const r = evaluateVm(sections, {}, null, NOW);
  assert.deepEqual(r.alerts.map((a) => a.key), ['vmb:vmBuyStock:A:2026-11-30', 'vmb:vmBuyShort:L:2026-11-30']);
  assert.ok(r.alerts[1].text.includes('+11,0% a 90 giorni') && r.alerts[1].text.includes('a 30 giorni +4,0%'));
  assert.equal(r.state.tracked.L.key, 'vmBuyShort');
  // dopo 90 giorni uno strumento non più in elenco esce dal controllo
  const old = { tops: {}, tracked: { Z: { at: NOW - (VM_TRACK_DAYS + 1) * DAY, key: 'vmBuyStock' }, Y: { at: NOW - 5 * DAY, key: 'vmBuyStock' } } };
  const r2 = evaluateVm(section([]), { Z: { name: 'Z', sellApp: true, signals: [] }, Y: { name: 'Y', sellApp: true, signals: [] } }, old, NOW);
  assert.deepEqual(r2.alerts.map((a) => a.symbol), ['Y']);
  assert.deepEqual(Object.keys(r2.state.tracked), ['Y']);
  // al massimo 60 strumenti seguiti: restano quelli in elenco adesso e i più recenti
  const many = { tops: {}, tracked: Object.fromEntries(Array.from({ length: 80 }, (_, k) => ['S' + k, { at: NOW - k * 3600e3, key: 'vmBuyStock' }])) };
  const r3 = evaluateVm(section([it('S79', 0.3)]), {}, many, NOW);
  assert.equal(Object.keys(r3.state.tracked).length, VM_TRACK_MAX);
  assert.ok(r3.state.tracked.S79 && r3.state.tracked.S0 && !r3.state.tracked.S78);
});
