# Trade Republic Screener Sort (estensione Chrome) v4.6

Vale in tutti gli Screener di app.traderepublic.com (ETF, azioni, crypto, bond) e nella PWA desktop:
- clic su qualsiasi intestazione = ordinamento crescente/decrescente (Performance = variazione di oggi)
- pulsante "Filtri colonne": un filtro per ogni colonna, salvato per screener
- colonne Perf. 1 settimana / 1 mese / 3 mesi / 1 anno / 3 anni / 5 anni (prezzi Trade Republic)
- colonne Netto atteso 3 mesi / 1 anno / 3 anni: valutazione (1/P/E, dividendo, P/B), CAPM (beta),
  storico 5/3/1 anni con shrinkage, penalita di volatilita (ATR o escursione 52 settimane), momentum 12-1,
  vicinanza al massimo 52 settimane, inversione a 1 settimana; al netto di TER, spread, commissione e tasse (26% / 12,5%).
  Stima statistica, non una previsione certa.

Aggiornamento automatico
- prezzi live: continui (come l'app)
- performance e netto atteso: ogni 20 minuti a borsa aperta (lun-ven 7:30-23:00 ora di Francoforte), ogni 6 ore a borsa chiusa; crypto sempre 20 minuti
- riordino automatico ogni 60 secondi se si ordina per una colonna che cambia
- se la connessione dati dell'app cade, l'estensione apre una propria connessione ai prezzi pubblici di Trade Republic (v4.6)
- cache condivisa tra finestre (app desktop e scheda Chrome)

Autorun (autorun/tr-watchdog.ps1): attivita pianificata "TR Screener - Autorun app" al login di Windows;
apre l'app Trade Republic e la riapre se resta chiusa (controllo ogni 90 secondi).

Installazione: cartella "TR Screener App" su Google Drive -> "Installa TR Screener.bat".
