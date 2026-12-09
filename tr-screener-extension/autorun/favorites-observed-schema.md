# Preferiti: rialzi osservati, versione 1

`favorites-observed.mjs` è un motore deterministico senza accesso a rete, conto,
file, timer o notifiche. Non genera ordini e non modifica i preferiti. Tutti gli
orari sono millisecondi Unix forniti dal chiamante. Il calendario operativo del
report è tutti i giorni, 07:30–23:00 `Europe/Rome`; il calendario non rende
recenti i prezzi vecchi e non presume che il mercato sia aperto nel weekend.

## Interfacce

```js
buildFavoritesReport({snapshot, asOf = snapshot.capturedAt, history = []})
planFavoritesUpdate({snapshot, asOf = snapshot.capturedAt, ledger = {entries: []}})
dailyEvidence(record, isin, asOf)
favoritesSchedule(asOf)
romeClock(asOf)
```

`asOf` è l'ora effettiva di valutazione. Il runner conserva separatamente lo slot
previsto per la deduplicazione delle consegne. `history` è un array di snapshot
grezzi precedenti, anche compatti con `observations: []`, e non di report già
calcolati. Devono restare schema, kind, source, capturedAt, favoritesSource e daily.

## Snapshot JSON di ingresso

Esempio sintetico; gli ISIN nel codice di test non identificano investimenti reali.

```json
{
  "schema": 1,
  "kind": "favorites-observed-snapshot",
  "source": "Trade Republic authenticated watchlist API v2",
  "capturedAt": 1796824800000,
  "favoritesSource": {
    "listId": "favorite-list-a",
    "listName": "Preferiti",
    "items": ["DE0000000001"],
    "checkedAt": 1796824800000,
    "statusVerified": true,
    "authenticated": true,
    "complete": true
  },
  "coverage": {"catalogComplete": false},
  "instruments": [{
    "isin": "DE0000000001",
    "name": "Strumento sintetico",
    "assetClass": "ETF",
    "daily": {
      "isin": "DE0000000001",
      "status": "fresh",
      "lastPrice": "102",
      "previousClose": "100",
      "valuePct": 2,
      "tradeAt": 1796824800000,
      "receivedAt": 1796824800000,
      "referenceReportedAt": null,
      "exchange": "TIB",
      "currency": "EUR",
      "source": "Trade Republic ticker.last / ticker.pre",
      "unit": "percent_price_return",
      "referenceBasis": "previous-close field from the same ticker"
    },
    "observations": [{
      "price": "100",
      "time": 1796823000000,
      "receivedAt": 1796823000000,
      "exchange": "TIB",
      "currency": "EUR",
      "source": "Trade Republic ticker.last",
      "basis": "last_trade"
    }]
  }]
}
```

`assetClass` ammette `ETF`, `stock`, `crypto`, `unknown`. Le classifiche richieste
contengono solo ETF e azioni. Il piano può aggiungere qualsiasi categoria per cui
esista evidenza giornaliera valida; non inventa il dato crypto che il collector
nativo non acquisisce. La copertura del catalogo viene dichiarata, mai dedotta
dall'assenza di errori nei record ricevuti.

La watchlist deve essere completa, letta ufficialmente negli ultimi 120 secondi
e denominata Preferiti/Favorites. Un nome diverso richiede `identityVerified:
true`, attestazione del chiamante che l'ID è la lista già verificata. Non scegliere
la prima watchlist come ripiego. Le modifiche dei membri possono essere orarie;
la lettura di verifica per il report è semioraria. `authenticated: false` blocca.

`daily` conserva integralmente i campi di `dailyTickerEvidence` nativo, compresi
ISIN, unità e base di riferimento. Lo stato viene ricalcolato dal prezzo e dagli
orari reali: l'etichetta `fresh` ricevuta non basta. La soglia è strettamente
`lastPrice * 100 > previousClose * 101`, confrontando decimali esatti. Un valore
pari a +1% non entra per un errore binario come 1.0000000000000009%. Il prezzo
assente o vecchio non diventa zero e non autorizza la rimozione di un preferito.

Per `observations`, `receivedAt` deve essere quello originale; non attribuire
l'ora dello snapshot a un vecchio scambio. Sono accettati solo scambi reali
`Trade Republic ticker.last`/`last_trade`, con ritardo di ricezione massimo
120 secondi e valuta esplicita. Non importare `regS`: contiene anche prezzi
datati all'ora di ricezione e barre senza provenienza/valuta conservate. È
utilizzabile il record nativo IndexedDB `lastTrades`, traducendo `ex` in
`exchange`. `sessionDate` opzionale, se presente, deve coincidere con il giorno
Roma dello scambio. Non mescolare midpoint, barre, sedi o valute diverse.

## Classifica a 30 minuti

L'universo è la watchlist corrente verificata, ristretto a strumenti con
variazione giornaliera ora superiore a +1%. L'ultimo prezzo di `daily` è
l'estremo finale reale. La base cercata è lo scambio più recente **non successivo
a `daily.tradeAt - 30 minuti`**, con tolleranza massima 90 secondi. Nessuna
interpolazione. Si confrontano la medesima sede, valuta, fonte, natura di prezzo
e giornata Roma. La formula è `(prezzo finale / prezzo iniziale - 1) * 100`,
non la differenza in punti percentuali fra due variazioni giornaliere.

`rankings.ETF` e `rankings.stock` contengono al massimo dieci rialzi positivi,
ordinati per `returnPct` decrescente. Non si aggiungono righe per raggiungere
dieci. Ogni riga riporta `rank`, `isin`, `name`, `assetClass`, `returnPct`,
`dailyPct`, `startAt`, `endAt`, `startPrice`, `endPrice`, `actualIntervalMs`,
`endpointAgeMs`, `targetStartAt`, `baselineOffsetMs`, `exchange`, `currency`,
`source`, `basis`. L'intervallo reale può essere 30–31,5 minuti ed è esplicito.

Il report ha `status` ready/partial/blocked, `coverage` con conteggi e
`exclusions` con motivi; non etichettare una classifica vuota come tutti strumenti
fermi. L'assenza della base è `baseline_30m_missing`, non rendimento 0%.

## Riepilogo della giornata

`endOfDay.finalDaily.{ETF,stock}` mostra l'ultima variazione giornaliera osservata
con prezzo entro 120 secondi dall'ora del report. Non è automaticamente la
chiusura ufficiale della borsa. `maximumObservedDaily.{ETF,stock}` mostra invece
il massimo fra i campioni giornalieri raccolti, con `peakAt`, `observationCount`,
`latestObservedAt` e `latestObservedDailyPct` separati. Entrambe riportano
`observedDailyPct`, `dailyPct`, `at` e metadati dello strumento.

Sono inclusi gli strumenti che almeno una volta quel giorno erano contemporaneamente
nei preferiti verificati e sopra +1%; l'ultimo dato può essere successivo alla
loro rimozione. Date precedenti e altre watchlist restano separate. Cambiamenti
di sede, valuta, base di chiusura o prezzi conflittuali escludono la serie.
`completeDayCoverage` resta false: i campioni non dimostrano il massimo assoluto
di tutta la seduta. Il runner invia questo riepilogo alle 23:00 italiane.

## Ledger e piano di modifica

```json
{"entries":[{
  "watchlistId":"favorite-list-a", "isin":"DE0000000001",
  "ownership":"automatic-confirmed", "beforeAbsent":true,
  "postSucceeded":true, "afterPresent":true,
  "confirmedAt":1796824800000, "manualProtected":false
}]}
```

Il chiamante crea questa prova soltanto dopo assenza verificata prima, POST
riuscito e presenza verificata mediante successiva lettura ufficiale. Un esito
incerto non attribuisce proprietà automatica. `planFavoritesUpdate` non modifica
il ledger: restituisce `add`, `remove`, `preserve`, `exclusions` e `coverage`.
Rimuove soltanto una singola proprietà automatica confermata per l'esatto ID
watchlist quando un dato fresco verifica un rialzo non più superiore a +1%.
Membri manuali, proprietà ignote/duplicate/revocate, dati assenti o vecchi
restano intatti. Una rimozione va comunque verificata dal chiamante.
