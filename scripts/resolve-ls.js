// Prezzi e storico come in Trade Republic: TR esegue su LS Exchange. Per ogni strumento con ISIN che non prende già i prezzi da
// LS, cerca lo strumento su LS Exchange e, se ha storico sufficiente, quotazione recente e dati coerenti, lo scrive in
// data/ls-map.json (ISIN → id su LS): da lì in poi quotazione e storico arrivano da LS (vedi listInstruments, priceSymbol).
// Solo dati pubblici del sito ls-x.de: nessun accesso al conto. Uso: node scripts/resolve-ls.js
// Va eseguito dal PC e a ritmo lento (es. LS_MIN_INTERVAL_MS=1500 LS_CONCURRENCY=1): dopo qualche centinaio di richieste
// ravvicinate la protezione del sito risponde 403 a tutto l'indirizzo. Lo fa già, poco per volta, scripts/aggiorna-tr.js.
import fs from 'node:fs';
import { listInstruments, loadLsMap } from '../lib/store.js';
import { isLsSymbol, compareSeries, lsDown } from '../lib/ls.js';
import { checkLsListing } from '../lib/ls-feed.js';

const OUT = process.env.LS_MAP || 'data/ls-map.json';
const map = loadLsMap();
const todo = listInstruments().filter((i) => i.isin && i.type !== 'crypto' && i.source !== 'radar' && !isLsSymbol(i.symbol));
const stat = { onLs: 0, absent: 0, noHistory: 0, stale: 0, jumps: 0, short: 0, different: 0, retry: 0 };
for (const [k, it] of todo.entries()) {
  if (lsDown()) {
    stat.retry += todo.length - k;
    console.log('LS Exchange non risponde (403): mi fermo qui, il resto al prossimo giro.');
    break;
  }
  const r = await checkLsListing(it);
  if (r.retry) stat.retry++;
  else if (r.drop) {
    delete map[it.isin];
    stat[r.drop]++;
  } else {
    map[it.isin] = r.id;
    stat.onLs++;
    if (r.current && compareSeries(r.current, r.ls).ok === false) stat.different++;
  }
}
const sorted = Object.fromEntries(Object.keys(map).sort().map((isin) => [isin, map[isin]]));
fs.writeFileSync(OUT, JSON.stringify(sorted).replace(/,"/g, ',\n"') + '\n');
console.log(`Strumenti controllati: ${todo.length}. Prezzi da LS Exchange: ${stat.onLs} (di cui ${stat.different} con livello o andamento diverso dalla fonte precedente).`);
console.log(`Restano sulla fonte attuale: non quotati su LS ${stat.absent}, senza storico ${stat.noHistory}, quotazione ferma ${stat.stale}, dati con salti ${stat.jumps}, storico LS troppo corto ${stat.short}; da riprovare ${stat.retry}.`);
