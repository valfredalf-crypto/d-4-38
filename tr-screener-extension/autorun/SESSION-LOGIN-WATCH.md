# Avvisi di sessione Trade Republic

`session-login-watch.mjs` controlla ogni 30 secondi il file locale `app-stato.json`.
Invia un avviso soltanto per un titolo esplicito «Trade Republic … accesso richiesto»,
ricevuto da non più di 120 secondi e non datato nel futuro, ogni giorno fra le
07:30 incluse e le 23:00 escluse di Europe/Rome. Non apre browser, non legge
credenziali, non effettua login, non modifica portafoglio o classifiche.

Lo schema attuale della sorgente contiene solo `t` e `titolo`: «collegato» e
«aggiornato» non provano autenticazione. Perciò il monitor non invia conferme
di accesso riuscito e registra `authentication_unverified` in quel caso.

Il mittente resta `tr-push.mjs`, con tag `tr-accesso`. Una ricevuta coerente
`accepted_by_push_service`, uscita 0, un solo destinatario accettato, nessun errore
e HTTP 2xx prova accettazione del servizio, non ricezione/import sull'iPhone.
Il tentativo viene salvato atomicamente prima di inviarlo. Esiti incerti e
tentativi interrotti non vengono reinviati automaticamente. Gli invii accettati
hanno promemoria dopo due ore; rifiuti espliciti hanno un intervallo di tre minuti.

## Installazione controllata

Occorre una copia completa e verificata di `tr-screener-extension`, inclusi
`autorun` e `tests`, sul PC. Il programma Node locale deve esistere e funzionare
con il medesimo utente interattivo del task originale. Non cambiare policy,
servizi di sicurezza o credenziali per superare eventuali blocchi.

Eseguire `autorun/install-session-login-monitor.ps1 -Mode Prepare` dalla copia
verificata (oppure indicare `-PackageRoot`). Il percorso dati predefinito è
`C:/Users/utente/Documents/TR-Screener-Autorun`, configurabile con `-RuntimeRoot`.
Prepare produce soltanto staging: riconosce esplicitamente il watchdog originale
con intervallo 180 secondi (`legacy-180s`) oppure quello aggiornato con ricevute
(`receipt-aware`). Rifiuta strutture ignote, guard già presenti e file cambiati.
Nel caso legacy aggiunge solo il coordinamento, preservando il resto del file.
Esegue i test Node, compresa l'esclusione tramite named pipe Windows, e i test
PowerShell del guard. I 26 assert sulle ricevute sono applicabili solo alla
variante `receipt-aware`.

Solo dopo Prepare concluso, eseguire lo stesso installer con `-Mode Install`,
gli stessi percorsi e nessuna modifica intermedia ai file. L'installer confronta
gli hash, salva backup privati, ferma temporaneamente il solo task originale e
i suoi processi watchdog, installa il guard e crea
`TR-Segnali-Session-Login-30sec` nell'account interattivo esistente, senza elevare
i privilegi. Dopo il primo heartbeat verificato riavvia il task originale,
senza modificarne definizione o azioni. Gli altri task non vengono toccati.

Il guard evita invii PS contemporanei quando il monitor Node è attivo (heartbeat
entro 90 secondi). Anche dopo un arresto Node rispetta le ricevute accettate,
gli esiti incerti e l'intervallo di retry. Node usa uno stato separato e importa
una sola volta la deduplicazione precedente da `stato.json`, letto soltanto.
Un file di stato invalido interrompe il monitor anziché azzerare gli invii.

## Verifica e ripristino

Confermare due letture di `session-login-health.json`, distanti almeno 30 secondi,
con `active:true`, stesso PID/start time e `ticks` e `t` crescenti. Verificare che
quel PID sia `node.exe` nella sessione interattiva, che il nuovo task sia Running
e che il task originale mantenga azioni/principal precedenti. Il valore della
sorgente può essere `stale_source` o `authentication_unverified`: non chiamarlo
login riuscito. Non inviare notifiche di prova per dimostrare l'avvio.

Se Install fallisce, rimuove il nuovo task, ferma soltanto il monitor interessato
e ripristina il watchdog originale. Se è già avvenuto un tentativo reale di push,
conserva stato e guard per evitare duplicazioni. Conserva il backup e riavvia
il task originale. Non ripetere una fase dall'esito remoto incerto: prima leggere
le ricevute della stessa esecuzione e i file/task realmente presenti.

Finché Remote Ops non restituisce l'esito dei comandi non installare, non
accodare tentativi e non dichiarare il monitor operativo. I test locali e la
pubblicazione GitHub non sostituiscono i due heartbeat sul PC.
