# Note di rilascio

## 5.4.4 · classifiche live

Le schede si aprono sul prezzo live e conservano la vista anche quando la board sposta lo screener a schermo intero. La graduatoria mostra la copertura e l’orario di mercato dell’ultima quotazione classificata. Il selettore del prezzo consente di consultare anche le stime all’ultima chiusura.

## 5.4.3 · classifiche nello screener a schermo intero

Le classifiche azioni algsto ed etfalgsto si aprono nel livello visibile della board anche quando Trade Republic espande lo screener. I collegamenti diretti selezionano lo screener in primo piano. Per le osservazioni esterne l’app verifica anche i pacchetti datati di ogni mezz’ora.

## 5.4.2 · schede Algsto e variazioni osservate

Nella board le schede **azioni algsto** ed **etfalgsto** si aprono dalla barra sopra le schede native o dai collegamenti diretti. Le cinque variazioni osservate confrontano prezzi a 15, 30, 60 e 120 minuti e a 12 ore. Ogni confronto indica fonte, mercato e orario. La visualizzazione distingue le quotazioni Trade Republic aggiornate dalle ultime osservazioni datate.

## 5.4.1 · previsioni storiche su azioni ed ETF

Le schede **azioni algsto** e **etfalgsto** ricalcolano rendimento del prezzo, netto atteso, probabilità di utile e decimo percentile del netto a una settimana, tre mesi, sei mesi e un anno. Il selettore distingue la quotazione denaro/lettera corrente dalla valutazione all’ultima chiusura e l’utente può cambiare il capitale.

Il modello combina finestre di uno, tre e cinque anni quando la storia lo consente. Ogni riga riporta origine dei prezzi, copertura e confronto alla scadenza. La graduatoria si aggiorna con il prezzo e con nuove chiusure ammissibili. Il confronto con il 9 dicembre 2025 usa un universo ricostruito dal catalogo corrente. Le previsioni sono simulazioni retrospettive, con ipotesi su costi, fiscalità e distribuzioni. Il rapporto pubblicato accanto al manifest presenta anche l’errore della previsione a prezzo invariato.


## 5.3.11 — verifica del rendimento al limite di perdita

Quando il netto del modello precedente si arrotonda a −100,00%, la verifica controlla il patrimonio finale prima dell’arrotondamento e la coerenza con il valore mostrato. Un patrimonio negativo o privo dei dati necessari fa fallire il controllo.

## 5.3.10 — variazione giornaliera

Il confronto dei prezzi del ticker verifica anche la scala monetaria. Il dettaglio giornaliero segnala quando l’ultimo scambio supera i due minuti.

## 5.3.9 — aggiornamenti intraday

Le schede riusano i grafici giornalieri ricevuti da Trade Republic. Le chiusure di barra utilizzabili hanno un orario esplicito quando il dato è ritardato. Il confronto a 15 minuti richiede due prezzi con riferimento verificabile.

## 5.3.8 — Azioni selezione 2 ed ETF selezione 2

Le due schede mostrano fianco a fianco i netti attesi a 1 anno, 3 anni e 5 anni. In entrambe trovi anche le stime a 7 giorni e 1 mese, la probabilità di utile e il decimo percentile per ciascun periodo. Le variazioni osservate a 15, 30, 60 e 120 minuti e a 12 ore confrontano due prezzi dello strumento con riferimento temporale verificabile. Le preferenze di visualizzazione si salvano separatamente per azioni ed ETF.

## 5.3.7 — Azioni selezione 2

La vista azionaria riunisce i cinque orizzonti di netto atteso, le probabilità di utile e gli scenari sfavorevoli. Il P10 è la soglia al di sotto della quale cade il 10% degli esiti simulati. Il margine netto al prezzo attuale usa il capitale e il periodo scelti, il prezzo lettera in euro e lo spread osservato. Le colonne di performance stimata misurano la variazione cumulata del solo prezzo. La capacità predittiva rimane da misurare su esiti effettivi a scadenza.

## 5.3.6 — Rialzo atteso

Nelle due schede Rialzi recenti si può scegliere il periodo prospettico fra 7 giorni, 1 mese, 3 mesi e 1 anno. La stima misura la variazione cumulata del prezzo rispetto alla lettera corrente in euro. La finestra del rialzo già osservato si seleziona separatamente.

## 5.3.5 — Rialzi recenti

Le schede ETF e Azioni rialzi recenti permettono di scegliere 15, 20, 60, 90 e 120 minuti. La classifica usa la variazione percentuale osservata rispetto al prezzo iniziale dell’intervallo. Lo userscript si aggiorna attraverso lo stesso URL delle versioni precedenti.

## 5.3.4 — sincronizzazione passiva del portafoglio

Aggiunto il content script isolato per il pannello visibile e riconciliato, con inoltro attraverso l’host nativo e destinatario TR Segnali verificato. Nessun nuovo permesso Chrome, navigazione automatica o ordine. La copertura globale e il costo fiscale rimangono sconosciuti quando non osservati. I moduli nativi transitivi sono inclusi con il layout relativo effettivo; un lock fra processi impedisce transazioni duplicate. Configurazioni, cache, chiavi e dati personali rimangono esclusi. La matematica dello screener resta quella della 5.3.3. Il tooltip compatto facilita la lettura senza cambiare i valori.

Validazione della cartella pubblicata: 210 test passati, 9 gruppi di regressione dati e controlli sintattici superati. Il 9 dicembre 2026 sono stati riletti e confrontati tutti i 15 file runtime installati; versione e aggiornamenti live dello screener sono stati osservati dopo il reload. La ricezione sul singolo telefono richiede una conferma distinta.

## 5.3.3 — valuta nella risposta nativa

La risposta osservata homeInstrumentExchange usa anche `currency: {id: "EUR"}`. Il lettore riconosce questa forma mantenendo il vincolo alla stessa sede di negoziazione; dati contraddittori o incompleti restano n.d. I metadati negativi si riprovano dopo 30 secondi, senza aspettare sei ore.

Quattro nuove fixture minime prive di payload personali portano la suite a 146 test superati; regressioni dati e verifiche sintattiche superate. Nessun aggiornamento del modello finanziario o dei dati dell’account.

## 5.3.2 — quotazioni eseguibili e indicatori espliciti

Le classifiche Selezione 2 usano bid/ask EUR recenti e coerenti, ricalcolo a lotti e scadenza delle quotazioni. Sono disponibili quattro proiezioni cumulative del prezzo, distinte dal netto, e colonne di rischio osservato e qualità dei dati. Convenienza e rapporto guadagno/perdita separano valore visualizzato, componenti e chiavi di ordinamento nell’export. Le ipotesi fiscali sono esplicite; i dati insufficienti restano n.d.

Verifiche locali della release: 142 test automatici, 9 gruppi di regressione dati e 8 gruppi di quarantena (questi ultimi dentro un test), più due fixture Chromium. La verifica locale non dimostra accuratezza predittiva e non certifica l’attivazione sul PC. Il monitor del dataset e il raccoglitore di contesto da fonti ufficiali sono inclusi come codice, senza dati o configurazioni personali.

## 5.3.0 — storico

Le schede «Azioni selezione 2» ed «ETF selezione 2» ordinano per guadagno netto medio atteso, con capitale modificabile. La probabilità di guadagno è calcolata sullo stesso esito dopo imposte e costi: non moltiplica una seconda volta il rendimento. Media, mediana e quantili sono distinti.

Il bollo PG è separato dalla base imponibile e sottratto dopo le imposte. Rimane una stima sui valori attesi alle scadenze annuali/finali, pagata a parte senza simulare disinvestimenti. Il costo dello spread osservato sul prezzo medio è convertito nel rapporto denaro/lettera. Gli altri indicatori conservano le proprie ipotesi e, quando previsto, il capitale originale.

La scheda crypto utilizza un modello separato, con dati EUR e borsa coerenti, bid/ask recenti e un'aliquota di scenario modificabile. I controlli walk-forward selezionano un segnale storico; non costituiscono calibrazione indipendente delle probabilità. La barra mostra «Stime non validate».

L'export raccoglie l'universo disponibile degli endpoint e delle cache, conserva le varianti originali e dichiara coperture parziali. Le righe ETF ricevute vengono conservate prima del merge con vecchie cache. Conteggi, dati mancanti, provenienza e stato della validazione sono inclusi nel CSV/JSON. Il trasferimento usa blocchi confermati dall'host; dieci minuti senza avanzamento causano un timeout, mentre la creazione finale dei file resta visibile.

La quarantena documentata mantiene i dati grezzi, escludendo dai calcoli alias d'indice contestati, rendimenti storici antecedenti a una data di lancio verificata e specifici campi fondamentali non riconciliati. Le fonti sono in `DATA_QUALITY_EVIDENCE` e nell'export. Una storia insufficiente non viene scambiata per un rendimento effettivo a tre/cinque anni; un orizzonte futuro non viene disabilitato automaticamente per questo motivo.

Validazione portabile: `npm test` esegue 54 test e 17 gruppi di regressione dati/quarantena; `npm run check` verifica la sintassi dei quattro file JavaScript. Le fixture sono sintetiche o frammenti di codice, senza dati dell'account. Questi test verificano aritmetica, gestione dei dati e interfaccia: **la capacità predittiva PG non è dimostrata**.

Questo commit conserva i sorgenti. Non avvia installazioni, ordini o caricamenti dei dati locali. Un commento personale nel vecchio host nativo è stato sostituito con una descrizione tecnica, senza modificare il comportamento.

## 5.3.1 — identità durante il riordino

Le righe virtuali possono riutilizzare i nodi aggiornando solo attributi e testo. Gli indicatori si ridisegnano dopo il render, controllano ISIN e contesto nativo e mostrano n.d. se l’identità è incoerente. Il nuovo observer ignora le scritte degli indicatori per evitare cicli. Nessuna modifica alle previsioni o ai dati finanziari.

Dieci test aggiuntivi e una prova Chromium verificano riuso nodi, conflitti, recupero e assenza di cicli; il controllo sul PC resta distinto.
