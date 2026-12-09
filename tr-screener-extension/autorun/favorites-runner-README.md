# Preferiti: rapporti osservati

Il runner legge `mobile/private/favorites-observed.json` e la cronologia compatta
`favorites-observed-history-YYYY-MM-DD.json` (giorno Europe/Rome). Il bridge è
responsabile di questi file: la fonte corrente arriva ogni minuto, la cronologia
conserva un campione ogni 30 minuti per lista/slot (massimo 96 MiB al giorno).
`favorites-history-health.json` espone ritardi, copertura mancante e avvisi di
conservazione; il runner li include nel rapporto. Il browser è l'unico componente che modifica la
lista ufficiale. Nessuna API del conto viene chiamata dal runner.
`favorites-source-health.json` distingue login richiesto e fonte indisponibile:
un evento più recente della fonte conservata blocca la classifica e lo screenshot,
senza cambiare l'orario dei vecchi dati. Il recupero richiede una nuova lettura
valida; una ricevuta di trasporto non rende freschi prezzi scaduti.

## Installazione e orari

Dipendenze: Node 20+, `favorites-observed.mjs`, `favorites-schedule.mjs`,
`favoriti-report-push.mjs`, il modulo mobile-sync già installato, entrambi gli
helper `capture-favorites.ps1` / `capture-favorites-window.ps1` e l'infrastruttura
Web Push privata già configurata. Non copiare chiavi o sottoscrizioni nel repo.

- Anteprima locale senza screenshot/invio/Drive: `node revisione-preferiti.mjs --preview`.
- Esecuzione di uno slot: `node revisione-preferiti.mjs`.
- Preparazione attività disabilitata: `powershell -NoProfile -File install-favorites-task.ps1`.
- Attivazione dopo verifica integrata: aggiungere `-Activate` allo stesso comando.

L'installer richiede l'utente interattivo normale e il fuso Windows di Roma
`W. Europe Standard Time`. Non cambia fuso o privilegi. Crea esclusivamente
`TR-Segnali-Preferiti-30min` con 32 trigger giornalieri 07:30, 08:00, …, 23:00.
L'attività non parte se l'utente non ha una sessione desktop; serve per screenshot
e mount Drive. Non modifica l'attività di revisione portafoglio. Alle 23:00 il
rapporto include entrambi i riepiloghi giornalieri in un unico invio.

## Archivi e prove

Ogni slot ha directory privata `mobile/private/revisioni-preferiti/YYYY-MM-DD_HH-mm`:
`source.json` (input immutabile), `report.json`, `report.txt`, PNG solo se autentico,
`manifest.json` (hash/dimensioni), `receipt.json` (esito canali). I dati del report
restano immutabili ai retry; solo i canali incompleti vengono ritentati. La ricevuta
push per slot/destinatario impedisce doppi invii accettati e non ripete gli invii
con esito ambiguo. HTTP 201 significa accettazione dal servizio, non ricezione iPhone.

Il riepilogo include solo veri Preferiti con variazione giornaliera >1%, prezzi
con fonte/sede/valuta comparabili e due tempi a circa 30 minuti. Mancanza baseline,
login scaduto, screenshot non verificabile e dati vecchi restano esiti espliciti.
Una fonte bloccata non causa screenshot della pagina login. Il massimo giornaliero
è solo quello osservato nei campioni semiorari conservati e nella lettura corrente,
non il massimo completo della seduta. Eventuali picchi tra i campioni non sono
ricostruiti. Un archivio mancante, il limite di 96 MiB o un errore di scrittura
restano visibili nel rapporto, anche quando il dato corrente è valido.

## Verifica della destinazione Drive

Il marker `mobile/private/codex-favorites-drive-verifica.json` deve essere creato
solo dopo verifica API di proprietà/destinazione e dello stesso sentinel nel cloud:

```json
{
  "schema": 1,
  "kind": "favorites-drive-owner-verification",
  "normalUser": true,
  "verified": "G:\\Il mio Drive\\analisi preferiti",
  "folderId": "ID_REALE_VERIFICATO",
  "folderUrl": "https://drive.google.com/drive/folders/ID_REALE_VERIFICATO",
  "verifiedAt": 0,
  "verification": "drive_api_content_sha256",
  "sentinel": {"name":"codex-favorites-sentinel.txt","bytes":0,"sha256":"HASH_REALE_VERIFICATO"}
}
```

Il codice ricontrolla bytes e hash del sentinel locale prima di ogni copia. Copia
solo JSON/TXT/PNG e manifest del rapporto, senza `source.json`, altri file privati,
portafoglio o credenziali. Il manifest viene scritto per ultimo dopo verifica degli
hash. Non sovrascrive un file Drive esistente con contenuto diverso. Un conflitto
rimane `slot_conflict`, mai un successo. `mirrored_locally` conferma solo la copia
locale verificata; l'effettivo upload sul cloud va confermato separatamente dal
connettore Drive. Il link notificato è quello della cartella già verificata.

Il payload TR Segnali usa il formato `info` già supportato e rimane entro 3000 byte.
Conserva tutte le 20 righe ISIN/% dei confronti 30 minuti (se idonee); se i riepiloghi
aggiuntivi di fine giornata superano il budget, ne dichiara il numero omesso e
rimanda al rapporto completo. Nessun invio e-mail viene aggiunto.
