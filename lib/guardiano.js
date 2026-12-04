// Guardiano dei dati live: in orario di borsa, se si fermano avvisa sul telefono e fa ripartire il flusso su GitHub.
import { isMarketHours } from '../scripts/live-loop.js';

export const GUARD = {
  stale: 45 * 60e3, // oltre: avviso e, se nessun flusso è attivo, nuovo avvio
  stuck: 120 * 60e3, // oltre: un flusso attivo da più di `oldRun` è considerato bloccato
  oldRun: 100 * 60e3, // più del primo giro, che può durare 90 minuti
  repeat: 3 * 3600e3, // l'avviso si ripete ogni 3 ore finché i dati restano fermi
};

// runs: [{ id, status, startedAt }] del flusso «Dati live», oppure null se non leggibili
export function guard(generatedAt, runs, state = {}, now = Date.now()) {
  const age = now - Date.parse(generatedAt);
  const open = isMarketHours(new Date(now)) && isMarketHours(new Date(now - GUARD.stale));
  const out = { cancel: [], dispatch: false, message: null, state: { ...state } };
  if (age < GUARD.stale) {
    if (state.alertAt) out.message = { kind: 'info', tag: 'live', title: '✅ Dati live ripartiti', body: 'I segnali di acquisto e di vendita sono di nuovo attivi.' };
    delete out.state.alertAt;
    return out;
  }
  if (!open) return out;
  if (runs) {
    const active = runs.filter((r) => r.status !== 'completed');
    if (age > GUARD.stuck) out.cancel = active.filter((r) => r.status === 'in_progress' && now - Date.parse(r.startedAt) > GUARD.oldRun).map((r) => r.id);
    out.dispatch = active.length === out.cancel.length;
  }
  if (!state.alertAt || now - state.alertAt >= GUARD.repeat) {
    const min = Number.isFinite(age) ? Math.round(age / 60e3) : null;
    out.message = { kind: 'info', tag: 'live', title: '⚠️ Dati live fermi', body: `${min ? `Ultimo aggiornamento ${min} minuti fa` : 'Data dell’ultimo aggiornamento sconosciuta'}: finché non ripartono non arrivano segnali.${out.dispatch ? ' Riavvio automatico avviato.' : ''}` };
    out.state.alertAt = now;
  }
  return out;
}
