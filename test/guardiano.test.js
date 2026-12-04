import test from 'node:test';
import assert from 'node:assert/strict';
import { guard } from '../lib/guardiano.js';

const now = Date.parse('2026-12-04T10:00:00Z'); // venerdì, borsa aperta
const ago = (min) => new Date(now - min * 60e3).toISOString();

test('dati freschi: nessuna azione', () => {
  assert.deepEqual(guard(ago(10), [], {}, now), { cancel: [], dispatch: false, message: null, state: {} });
});

test('dati fermi senza flusso attivo: avviso una volta e riavvio', () => {
  const a = guard(ago(60), [{ id: 1, status: 'completed', startedAt: ago(90) }], {}, now);
  assert.equal(a.dispatch, true);
  assert.match(a.message.title, /fermi/);
  assert.equal(guard(ago(75), [], a.state, now + 15 * 60e3).message, null);
  const back = guard(ago(1), [], a.state, now);
  assert.match(back.message.title, /ripartiti/);
  assert.equal(back.state.alertAt, undefined);
});

test('flusso attivo: si aspetta il primo giro, si annulla solo se bloccato', () => {
  const run = [{ id: 7, status: 'in_progress', startedAt: ago(60) }];
  assert.deepEqual([guard(ago(130), run, {}, now).cancel, guard(ago(130), run, {}, now).dispatch], [[], false]);
  const old = [{ id: 7, status: 'in_progress', startedAt: ago(150) }];
  assert.deepEqual([guard(ago(130), old, {}, now).cancel, guard(ago(130), old, {}, now).dispatch], [[7], true]);
  assert.deepEqual(guard(ago(60), old, {}, now).cancel, []);
});

test('fuori orario o appena aperta la borsa: niente avvisi', () => {
  for (const t of ['2026-12-05T10:00:00Z', '2026-12-04T06:10:00Z', '2026-12-04T23:00:00Z']) {
    const r = guard('2026-12-04T02:00:00Z', [], {}, Date.parse(t));
    assert.deepEqual([r.dispatch, r.message], [false, null], t);
  }
});

test('stato dei flussi non leggibile: solo avviso', () => {
  const r = guard(ago(200), null, {}, now);
  assert.equal(r.dispatch, false);
  assert.ok(r.message);
});
