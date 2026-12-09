# Aggiornamento Algsto

Il comando raccoglie storici EUR pubblici, ricalcola le stime e il confronto con un prezzo invariato, poi scrive un canale locale verificato. Il catalogo iniziale contiene 11.000 azioni e 2.955 strumenti del gruppo ETF esportato il 9 dicembre 2026. Le uniche colonne sono ISIN e tipo. Gli ETC ed ETN confermati rimangono nel conteggio di copertura con il motivo dell'esclusione dalle classifiche ETF. Per includere gli strumenti entrati in catalogo in seguito, passare un nuovo elenco pubblico con `--catalog elenco.csv`.

Servono Python 3.11 o successivo, Node 18 o successivo e accesso HTTPS e WSS alle fonti. Dal percorso di questa directory:

```sh
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
node --test algsto-model.test.cjs
.venv/bin/python refresh.py --state /var/lib/algsto/work --output /var/lib/algsto/channel
```

Su Windows il comando Python dell'ambiente virtuale è `.venv\Scripts\python.exe`. Sostituire i percorsi di esempio con directory scrivibili con spazio sufficiente per master di borsa, archivi storici e distribuzioni calcolate. Per una verifica circoscritta si può usare un catalogo di prova con lo stesso formato.

## Ricalcolo quotidiano

Eseguire lo stesso comando ogni giorno, per esempio alle 05:15 UTC quando sono presenti i dati conclusi del giorno prima. In crontab, impostare prima `CRON_TZ=UTC` se questa opzione è supportata e sostituire i percorsi con quelli scelti.

```cron
15 5 * * * /opt/algsto/.venv/bin/python /opt/algsto/refresh.py --state /var/lib/algsto/work --output /var/lib/algsto/channel >> /var/log/algsto-refresh.log 2>&1
```

Il cutoff automatico è la mezzanotte UTC del giorno di esecuzione. Il replay principale parte dalla data corrispondente un anno prima. Gli altri tre replay partono a intervalli di tre mesi. Il parametro `--as-of` fissa l'istante UTC e `--anchor` fissa la data di origine. Un cutoff futuro viene rifiutato. Un archivio pubblico acquisito oggi può contenere revisioni anche per gli anni precedenti.

```sh
.venv/bin/python refresh.py --as-of 2026-12-09T15:00:00Z --anchor 2025-12-09 --state work --output channel
.venv/bin/python refresh.py --as-of 2026-12-09T15:00:00Z --anchor 2025-12-09 --state work --output replay --offline
```

Il secondo comando riusa i file archiviati per la stessa combinazione di cutoff, catalogo, fonte e data di origine. I manifest SHA-256 devono coincidere se i sorgenti, gli input e il motore sono identici. Conservare la directory della raccolta per ripetere una data storica anche dopo una revisione a monte. Una nuova esecuzione con gli stessi parametri riprende le richieste già completate e riutilizza i calcoli con identica impronta. Un nuovo giorno apre un archivio separato. La raccolta completa, specialmente quella settimanale via WebSocket, può durare più di un'ora. Il comando usa un file di blocco per evitare due aggiornamenti simultanei della stessa raccolta.

## Fonti e copertura

- `--source exchange` scarica dalle pagine ufficiali i master di Xetra e Börse Frankfurt, seleziona associazioni univoche per ISIN, tipo, valuta di negoziazione EUR e sede attiva, e verifica separatamente il simbolo, la sede e la valuta nella risposta giornaliera di Yahoo Finance. Una sede alternativa viene valutata se la principale offre una storia breve o assente. Le serie delle due sedi vengono conservate separatamente.
- `--source tr` usa le richieste pubbliche `homeInstrumentExchange` e `aggregateHistoryLight`. Il grafico deve provenire dalla sede associata da Trade Republic a quello stesso ISIN e avere valuta EUR verificata. La chiusura settimanale entra nello storico al termine del periodo. Il parametro `--rate` regola le sottoscrizioni al secondo. Un limite esplicito del provider interrompe il comando.
- L'impostazione predefinita `both` tenta entrambe le fonti per il catalogo. I buchi, gli strumenti senza prezzi documentati e gli esiti storici non maturati sono riportati nel rapporto. La lista pubblica delle classificazioni ETC/ETN viene integrata con le nuove classificazioni univoche presenti nei master scaricati. Un conflitto con una classificazione ETF esplicita richiede revisione della mappatura.
- La normale raccolta qui fornita usa prezzi senza distribuzioni documentate. In questi casi il netto comprende l'effetto sul solo prezzo. Se nella directory della raccolta sono presenti supplementi `algsto-supplement/chart` o `algsto-supplement/justetf` nel formato del loro manifest, il normalizzatore può leggerli. Le esclusioni per problemi di precisione justETF valgono solo per quel provider. I supplementi e la precedente selezione di storici in valute estere non vengono scaricati da questo aggiornamento minimo. La copertura delle distribuzioni può quindi differire da quella del primo rilascio.
- Il catalogo corrente introduce un bias di sopravvivenza nel replay storico. Il numero di origini maturate, gli errori rispetto alla baseline, la qualità delle probabilità e i mancanti sono consultabili in `backtest.json`. Il metodo, le ipotesi e le basi di comparazione sono dettagliati in `MODEL.md`.

## Consegna al canale dell'app

La directory di destinazione contiene `index.json` e `snapshots/<id>/manifest.json`, il rapporto di verifica e i blocchi di righe. L'aggiornamento verifica ogni hash, dimensione e ISIN e confronta l'insieme degli strumenti con il catalogo. Il cambio di indice è atomico sullo stesso filesystem. Il codice impedisce che una data più vecchia sovrascriva l'indice più recente. Ogni raccolta conserva in `receipt.json` l'ora di cutoff, le date dei replay, gli SHA-256 del catalogo, del motore e dei manifest delle fonti.

Per alimentare un sito o un ramo di dati, consegnare al suo processo di distribuzione soltanto `snapshots/<id>/` e poi `index.json`. Il processo deve verificare il riferimento SHA-256 dell'indice e pubblicare gli oggetti prima di aggiornare l'indice. I master e le quotazioni raccolte rimangono nell'archivio di lavoro. Codice Node e bundle app devono usare la stessa sorgente `algsto-model.cjs`. Un eventuale seed puntato a un sito si ottiene con `--base-url https://esempio.invalid/percorso`. Il comando prepara i file localmente. La schedulazione e l'aggancio al canale pubblico dipendono dall'ambiente di distribuzione.

Il comando autonomo per consegnare i soli snapshot validati e i dettagli di configurazione del ramo dati sono descritti in [DISTRIBUTION.md](DISTRIBUTION.md).
