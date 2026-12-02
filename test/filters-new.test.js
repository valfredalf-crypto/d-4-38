import test from 'node:test';
import assert from 'node:assert/strict';
import { INDICATORS, NEW_IND, activeFilters, passes } from '../public/js/filters.js';

test('filtri: tutti i nuovi indicatori sono filtrabili, ogni chiave una sola volta', () => {
  const keys = INDICATORS.map((i) => i.key);
  assert.equal(new Set(keys).size, keys.length);
  for (const k of ['gConf', 'meanRev', 'pv365x25', 'pv1095x25', 'pv1095x50']) assert.ok(keys.includes(k), k);
  // i pulsanti rapidi riguardano indicatori registrati, con la stessa unità (percentuale o rapporto)
  for (const [k, , levels, isPct] of NEW_IND) {
    const ind = INDICATORS.find((i) => i.key === k);
    assert.ok(ind && ind.pct === isPct && levels.length >= 3, k);
  }
});

test('filtri: crescita confermata e momentum «maggiore di» (in punti percentuali), rapporti «almeno»', () => {
  const a = activeFilters({ gConf: { min: '2' }, meanRev: { min: '0' }, pv1095x25: { min: '1.5' } });
  assert.deepEqual(a, [{ key: 'gConf', min: 0.02, max: null, strict: true }, { key: 'meanRev', min: 0, max: null, strict: true }, { key: 'pv1095x25', min: 1.5, max: null }]);
  assert.ok(passes({ gConf: 0.05, meanRev: 0.03, pv1095x25: 1.5 }, a)); // rapporto esattamente alla soglia: passa
  assert.ok(!passes({ gConf: 0.02, meanRev: 0.03, pv1095x25: 2 }, a)); // crescita confermata esattamente al 2%: non passa
  assert.ok(!passes({ gConf: 0.05, meanRev: 0, pv1095x25: 2 }, a)); // momentum a zero: non è «maggiore di 0»
  assert.ok(!passes({ gConf: 0.05, meanRev: 0.03, pv1095x25: null }, a)); // indicatore mancante: non passa
  // intervallo scritto a mano: minimo e massimo
  const b = activeFilters({ pv365x25: { min: '0,5', max: '1' } });
  assert.ok(passes({ pv365x25: 0.8 }, b) && !passes({ pv365x25: 1.2 }, b));
});
