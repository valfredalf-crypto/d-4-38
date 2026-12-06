# Trade Republic Screener Sort (estensione Chrome) v4.9

Vale in tutti gli Screener di app.traderepublic.com (ETF, azioni, crypto, bond) e nella PWA desktop:
- clic su qualsiasi intestazione = ordinamento crescente/decrescente (Performance = variazione di oggi)
- pulsante "Filtri colonne": un filtro per ogni colonna, salvato per screener
- colonne Perf. 1 settimana / 1 mese / 3 mesi / 1 anno / 3 anni / 5 anni (prezzi Trade Republic)
- colonne Netto atteso 3 mesi / 6 mesi / 1 anno / 3 anni / 5 anni (tutti gli screener, ETF compresi): valutazione (1/P/E, dividendo, P/B), CAPM (beta),
  storico 5/3/1 anni con shrinkage, penalita di volatilita (ATR % o escursione 52 settimane), momentum 12-1,
  vicinanza al massimo 52 settimane, inversione a 1 settimana; al netto di TER, imposta di bollo 0,2% annua,
  tasse sui dividendi (azioni italiane 26%, estere ~37% con ritenuta alla fonte, ETF a distribuzione 26%),
  spread denaro/lettera, commissioni 1 EUR acquisto + 1 EUR vendita e tassa sul guadagno (26%, titoli di Stato 12,5%, cripto 33%) (v4.9).
  Stima statistica, non una previsione certa.

Aggiornamento automatico
- prezzi live: continui (come l'app)
- performance e netto atteso: ogni 20 minuti a borsa aperta (lun-ven 7:30-23:00 ora di Francoforte), ogni 6 ore a borsa chiusa; crypto sempre 20 minuti
- riordino automatico ogni 60 secondi se si ordina per una colonna che cambia
- se la connessione dati dell'app cade, l'estensione apre una propria connessione ai prezzi pubblici di Trade Republic (v4.6)
- screener azioni: clic su qualsiasi colonna di Trade Republic (ADR %, ATR, MACD, RSI...) = ordinamento di TR su tutto il mercato (non solo sui 100 titoli caricati) (v4.8)
- screener azioni: i filtri delle colonne TR (e "Aggiungi filtro" su qualsiasi indicatore) li applica Trade Republic su tutto il mercato; percentuali in % (es. ADR % max 2 = 2%) (v4.8)
- cache condivisa tra finestre (app desktop e scheda Chrome)

Autorun (autorun/tr-watchdog.ps1, installato in Documenti\TR-Screener-Autorun): attivita pianificata "TR Screener - Autorun app" al login di Windows.
- apre l'app Trade Republic e la riapre se resta chiusa (controllo ogni 90 secondi)
- lun-ven alle 7:25 la porta in primo piano e la ricarica (se la sessione e scaduta compare l'accesso, con numero e PIN salvati in Chrome)
- l'estensione scrive lo stato nel titolo della finestra ("accesso richiesto" / "aggiornato HH:MM · n/tot");
  il watchdog lo legge e manda notifiche al telefono con l'app TR Segnali (autorun/tr-push.mjs): serve l'accesso (lun-ven 7-23, ogni 2 ore),
  TR Screener attivo (dopo l'accesso o all'apertura della borsa, una volta al giorno), indicatori fermi (oltre 45 minuti a borsa aperta).
- l'accesso lo conferma sempre l'utente dal telefono: nessuno script invia numero o PIN.

Installazione: cartella "TR Screener App" su Google Drive -> "Installa TR Screener.bat".

