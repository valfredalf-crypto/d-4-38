# Trade Republic Screener Sort — 5.3.1

Estensione Chrome per gli Screener di `app.traderepublic.com` e per la relativa PWA desktop. Aggiunge ordinamento, filtri, indicatori e scenari di rendimento; utilizza la sessione dell'utente per leggere i dati disponibili.

**Le stime di rendimento non sono validate predittivamente.** I controlli automatici verificano dati e calcoli, senza dimostrare guadagni futuri o superiorità delle classifiche. Le probabilità sono condizionate alle ipotesi del modello.

## Funzioni principali

- Schede «Azioni selezione 2» ed «ETF selezione 2»: ordine per guadagno netto medio atteso; capitale modificabile, inizialmente 5.000 euro; orizzonti di 7 giorni, un mese, un anno, tre e cinque anni. La colonna preesistente a tre mesi resta disponibile.
- Imposte e costi applicati agli esiti del modello, con media, mediana, probabilità di guadagno e intervallo dal 10° al 90° percentile distinti. Le ipotesi fiscali, sui dividendi e sulla liquidità restano esplicite.
- Scheda crypto locale con modello separato e dati sufficienti obbligatori; dati mancanti o non coerenti producono `n.d.`.
- Esportazione CSV/JSON dell'universo disponibile, con provenienza, copertura, indicatori, valori mancanti e input del modello. Una pagina o cache parziale non viene dichiarata catalogo globale completo.
- Quarantena documentata dei campi contestati, senza cancellare o sostituire silenziosamente gli originali.

Le modifiche della versione sono descritte in [RELEASE-5.3.md](RELEASE-5.3.md).

## File e installazione

`content.js`, `bridge.js`, `bg.js` e `manifest.json` costituiscono l'estensione. Chrome può caricare questa cartella come estensione non pacchettizzata tramite la modalità sviluppatore. Usare il percorso di installazione già configurato quando si aggiorna una copia esistente: il suo identificativo dipende dal percorso.

`autorun/tr-push-host.mjs` è l'host Native Messaging già utilizzato per i servizi locali e per l'export. Va aggiornato nella cartella dell'host esistente. Gli script in `installer/` e `autorun/` documentano la configurazione Windows; configurazioni personali, credenziali e dati runtime restano sul PC. Il commit non esegue automaticamente questi script.

Il pacchetto in `ios/` rimane una variante distinta: questa versione riguarda l'estensione Chrome desktop.

## Test

Serve Node.js 20 o successivo; non sono necessarie dipendenze npm:

```sh
cd tr-screener-extension
npm test
npm run check
```

I test leggono i frammenti del codice distribuito. Coprono payoff netto, tasse per scenario, costi, probabilità, capitali diversi, crypto, paginazione, cache, quarantena dei dati e avanzamento dell'export. Non sono un backtest predittivo di PG: mancano serie storiche point-in-time dei suoi fondamentali e dei suoi segnali.

## Dati locali

Export, portafogli, log, cache e configurazioni private non fanno parte del repository. `.gitignore` esclude i principali percorsi runtime; controllare comunque i file preparati prima di ogni commit. I file CSV/JSON prodotti dall'app vanno conservati o condivisi separatamente secondo la propria scelta.
