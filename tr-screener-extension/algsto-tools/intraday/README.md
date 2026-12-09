# Rendimenti intraday osservati

Il processo misura la variazione percentuale di due prezzi in euro per lo stesso ISIN, fonte, sede e base di prezzo, distanti esattamente 15, 30, 60, 120 o 720 minuti. Usa chiusure di barre completate Xetra e Francoforte distribuite da Yahoo Finance e mid price pubblici di LS Exchange. Per ogni intervallo seleziona la coppia disponibile più recente. Una quotazione storica può essere diversa dal prezzo denaro o lettera mostrato da Trade Republic. Orari e sedi accompagnano le singole misure.

Con Python 3.11 o successivo, Git, la base IANA dei fusi orari e accesso HTTPS alle fonti, avvia dalla radice del repository

```sh
python tr-screener-extension/algsto-tools/intraday/refresh-recent.py --state /percorso/stato
```

Per aggiornare il canale aggiungi `--publish`. Il processo Git richiede credenziali autorizzate al ramo dedicato `algsto-intraday` nel repository `valfredalf-crypto/d-4-38`. La cartella di stato conserva master, ricevute, archivi delle quotazioni, hash delle fonti e risultati delle letture di verifica. Un blocco su file protegge le esecuzioni concorrenti. Ogni esecuzione usa il proprio intervallo UTC di mezz'ora e può riprendere le raccolte interrotte allo stesso intervallo. Il rapporto locale riporta per fonte quanti strumenti erano ammissibili, quanti sono stati interrogati, quanti hanno prezzi confrontabili e quali richieste hanno ricevuto un diniego. In caso di errore 401 o 403, LS Exchange viene sospesa per 24 ore. Le limitazioni 429 rispettano l'attesa richiesta dal servizio. I dati verificati prima dell'errore e quelli dell'altra fonte possono comunque aggiornare il canale. Se entrambe le fonti risultano prive di osservazioni il canale conserva l'ultima pubblicazione.

Un aggiornamento recupera anche delle coppie dell'ultimo snapshot verificato, quando il prezzo finale risale al massimo a quattro giorni prima e nessuna nuova coppia altrettanto recente è disponibile. Prezzi, orari, sede, base e risoluzione di ogni coppia rimangono quelli dell'osservazione originale. Il rapporto indica quante coppie provengono dallo snapshot precedente. Il client attribuisce lo stato di ultima osservazione verificata a queste misure. L'automazione esterna avvia il comando alla frequenza configurata.

Il master del giorno è ottenuto dalle fonti ufficiali Deutsche Börse con verifiche di ISIN, MIC, valuta, categoria e stato attivo. Il catalogo è quello in `../catalog.csv`. Il mapping aggiuntivo di LS Exchange contiene solo ISIN pubblici, categoria e identificativo pubblico della sede. Il collector verifica nuovamente strumento, valuta, serie e orari del grafico. Le lacune rimangono assenti quando i due prezzi richiesti non sono disponibili.

Il ramo dati espone `v1/index.json` e un file `recent-<sha12>.json`. L'indice contiene l'ora di raccolta, dimensione del JSON decodificato, SHA-256 e conteggio degli ISIN. Il risultato è riproducibile con i due registri di raccolta attraverso `combine.py` e `publish-recent.py prepare`. La verifica rilegge indice e payload dal commit GitHub, dal CDN immutabile e dal canale di distribuzione.
