# Distribuzione degli snapshot Algsto

Il canale dati dell'app è il ramo Git `algsto-data`. Il manifest, il rapporto di verifica e le distribuzioni per ISIN sono file JSON pubblici. Gli storici giornalieri e lo stato di lavoro del generatore rimangono nella directory locale indicata con `--state`. Il publisher richiede Python 3.11 e Git con credenziali autorizzate al ramo e ai tag del repository `valfredalf-crypto/d-4-38`.

## Dal calcolo alla pubblicazione

Eseguire prima `refresh.py` come descritto nel README. Sostituire `/var/lib/algsto/channel` con il percorso passato a `--output` e `DIGEST` con lo SHA-256 del manifest riportato dal generatore.

```sh
python3 publish-snapshot.py check --source /var/lib/algsto/channel --manifest-sha256 DIGEST
python3 publish-snapshot.py plan --source /var/lib/algsto/channel --manifest-sha256 DIGEST
python3 publish-snapshot.py publish --source /var/lib/algsto/channel --manifest-sha256 DIGEST --receipt /var/lib/algsto/published.json
```

Per l'esecuzione programmata, concatenare generazione e pubblicazione con `&&`, registrare entrambe le uscite e inviare l'avviso operativo se il processo termina con codice diverso da zero. Il flag facoltativo `--manifest-sha256` permette di confrontare una ricevuta indipendente. In sua assenza il publisher prende il digest da `index.json` e controlla i byte di ogni file referenziato. La configurazione dell'identità Git e delle credenziali appartiene al servizio che esegue il comando. Un runner GitHub Actions necessita del permesso `contents: write` per pubblicare.

Il controllo locale verifica ISIN con cifra di controllo, duplicati, numero e integrità degli shard, schema dei risultati, ancoraggio del replay, esclusioni ETC/ETN, casi senza storico e concordanza del rapporto. `plan` verifica il ramo remoto e prepara il nuovo albero in una directory temporanea locale. `publish` rende disponibile prima un commit immutabile con tag `algsto-snapshot-<snapshotId>`. Rilegge dal CDN tutti i JSON e verifica SHA-256, dimensioni, tipo MIME e CORS. Solo dopo questi controlli avanza il ramo dati con un push fast-forward.

Il file corrente è disponibile a questo indirizzo:

```text
https://cdn.jsdelivr.net/gh/valfredalf-crypto/d-4-38@algsto-data/public/segnali/algsto/v1/index.json
```

Il manifest immutabile si ottiene sostituendo `COMMIT` e `SNAPSHOT` nell'indirizzo seguente. Il campo `file` di ciascuno shard è relativo alla directory del manifest. Sul canale CDN ogni shard è un oggetto JSON con campo `algstoGzip`, contenente in base64 il JSON canonico compresso con gzip RFC 1952. Manifest, index e rapporto si leggono direttamente. La dimensione e lo SHA-256 nel manifest si riferiscono ai byte canonici decodificati. Il mirror GitHub Pages contiene la versione in chiaro.

```text
https://cdn.jsdelivr.net/gh/valfredalf-crypto/d-4-38@COMMIT/public/segnali/algsto/v1/snapshots/SNAPSHOT/manifest.json
```

## Conservazione e ripresa

La vista corrente del ramo contiene il nuovo snapshot e quello immediatamente precedente. Il publisher esige un istante `asOf` crescente e un identificativo nuovo. Confronta la dimensione totale dei file dell'albero con 45.000.000 byte per mantenere margine rispetto al limite di 50 MB osservato sul percorso GitHub di jsDelivr. Uno snapshot precedente resta leggibile via commit originario e tag. I commit storici rimangono antenati del ramo. Il primo snapshot della versione 5.4.0 è ancorato al commit di rilascio, anche quando il tag periodico viene usato solo per gli aggiornamenti successivi.

Se due processi pubblicano contemporaneamente, il push normale impedisce di sostituire il commit dell'altro processo. Ripetere il comando dopo aver controllato lo snapshot più recente. Un tag già presente con identico albero e genitore permette di riprendere una pubblicazione interrotta. Il controllo finale rilegge l'URL pubblico corrente. Il CDN può servire temporaneamente la precedente copia anche dopo l'avanzamento del ramo e la richiesta di aggiornamento della cache. In questo caso ripetere il controllo sull'esatto commit della ricevuta o ricavato dal ramo con `git ls-remote`.

```sh
python3 publish-snapshot.py verify --source /var/lib/algsto/channel --commit COMMIT --manifest-sha256 DIGEST
```

Gli aggiornamenti periodici avvengono sul canale CDN già autorizzato dalla pagina Trade Republic. Il mirror Pages e il userscript incorporano lo snapshot della rispettiva release dell'app. Il relativo workflow di rilascio gestisce i nuovi pacchetti dell'app separatamente.
