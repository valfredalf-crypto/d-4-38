# Trade Republic Screener Sort (estensione Chrome) v5.1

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

Schede «Azioni selezionate» e «ETF selezionati» (v5.0-5.1)
- l'estensione riconosce ogni screener il cui nome contiene «selezionat» (azioni o ETF) e applica le soglie
  del documento «Filtri screener Trade Republic: cut-off per orizzonte»; barra in basso a sinistra per l'orizzonte
  6 mesi / 1 anno / 3 anni / 5 anni (passando il mouse sui pulsanti compaiono i criteri categorici)
- categorici (vanno rispettati tutti) solo gli indicatori piu importanti dell'orizzonte; gli altri criteri del documento
  fanno punteggio: ne serve almeno la meta fra quelli con il dato disponibile (dato mancante = neutro)
  - azioni 6M: nessun nuovo minimo 52S, posizione nel range 52S, prezzo vs SMA 150, crescita EPS trimestrale, RSI 14
  - azioni 1A: nessun nuovo minimo, range 52S, prezzo vs SMA 200, EPS trimestrale, EPS annuale, ROIC
  - azioni 3A: nessun nuovo minimo, range 52S, ROIC, EPS annuale, EPS trimestrale, ATR % 14
  - azioni 5A: come 3A + P/E
  - ETF: niente leva/short, TER (fino a 0,5% compreso anche a 5A), dimensione del fondo, proventi, range 52S;
    a 3A e 5A gli ETF a distribuzione sono ammessi solo se il netto atteso dopo le tasse (26% sui dividendi
    gia scontato) e nel 25% migliore di tutti gli ETF per quell'orizzonte (soglia ricalcolata ogni minuto,
    window.__trsortDistThr(orizzonte));
    SMA 200, RSI 14 e ADR 20 (storico giornaliero 1 anno) a punteggio
- universo azioni: capitalizzazione >= 1 Mld EUR e scambi medi su Trade Republic >= 10.000 EUR/giorno (~1.380 titoli);
  scaricato da TR in 2 richieste (~3 s); il cambio di orizzonte e immediato
- colonne "Punteggio documento 3 anni (%)" e "5 anni (%)" (solo nelle schede Azioni/ETF selezionati):
  % dei criteri del documento rispettati a 3 e 5 anni (categorici e a punteggio, solo quelli con il dato);
  verde >= 75%, arancione >= 50%, rosso sotto; clic sull'intestazione per ordinare
  a parita di punteggio: prima netto atteso medio 3 e 5 anni piu alto, poi prezzo piu conveniente
- netto atteso con la convenienza del prezzo d'acquisto attuale: scostamento dalla media a 200 giorni
  (limitato a +/-25%), di cui si ipotizza rientri il 5% a 3 mesi, 10% a 6 mesi, 15% a 1 anno, 30% a 3 anni, 40% a 5 anni
  (sotto la media aggiunge, sopra toglie); azioni: colonne TR, ETF: media 200 giorni dallo storico confrontata
  col prezzo live TR; se lo strumento e in calo (1 mese e 3 mesi negativi) il prezzo basso non da bonus e si
  sconta meta del ribasso a 3 mesi (in proporzione all'orizzonte)
- sempre tema chiaro (sfondo bianco) su app desktop, browser e iPhone: html[data-theme="light"] forzato; colori
  dell estensione per sfondo chiaro. Dove non c e una scheda salvata (nuovo dispositivo) il widget Screener apre
  "ETF selezionati" come nell app desktop
- VADEMECUM (doc utente "Vademecum_classifica_ETF_azioni"): schede "Azioni selezionate" ed "ETF selezionati" con
  passo 1 obbligatorio (azioni valore scambiato 5G > 300 k EUR, ETF dimensione > 50 Mln; scambi ETF non presenti nei
  dati TR), punteggio 2/1/0 per parametro x moltiplicatore di orizzonte, classi A/B/C (in lista A e B), colonne
  "Punteggio vademecum 6M/1A/3A/5A (%)" con classe e dettaglio nel tooltip, ordine per punteggio e poi netto atteso.
  Netto atteso 3M-5A = F6 azioni (dividendo + crescita EPS media max 15% + rivalutazione verso P/E del settore o 16)
  e F7 ETF (100 / P/E indice + 1,5 - TER), composto sull orizzonte e x 0,74 (imposta 26%)
- colonne "Andamento 1G/1S/3M/1A/3A (%)": crescita della retta di tendenza del grafico TR meno flessione media e
  meta della flessione massima (negativo se scende o ha forti flessioni)
- colonna "Prezzo / NAV (%)": n.d. = TR non fornisce il NAV di quell ETF
- colonna e filtro "Convenienza prezzo (% punti documento)" (azioni ed ETF), dal documento
  "Convenienza_prezzo_azioni_ETF": 2 punti conveniente / 1 neutro / 0 caro, parametri #1 e #2 doppi.
  Azioni: P/E vs mediana del settore, PEG (P/E / crescita EPS annuale), Prezzo/FCF, EV/EBITDA, upside prezzo
  obiettivo, P/B (banche e assicurazioni: P/B al primo posto), rendimento dividendo, posizione nel range 52S.
  ETF: TER, (P/E vs storico indice: non disponibile in TR), spread, dimensione, prezzo vs SMA 200G, range 52S,
  rendimento dividendo del portafoglio. Punteggio in % dei punti possibili coi dati disponibili; fasce azioni
  allargate (P/E vs settore 0,85/1,3; PEG 1,5/3; P/FCF 20/35; EV/EBITDA 10/18; P/B 2/6; range 20-60%) perche
  con quelle del documento il 49% delle azioni risultava caro. Il netto atteso usa questo punteggio: 50% = neutro,
  fino a +/-25% x quota di rientro dell'orizzonte; azioni care sui primi due parametri escluse da Azioni selezionate
- colonna e filtro "Ultimo prezzo / NAV (%)": ETF = prezzo live TR / NAV ufficiale TR (del giorno prima; non tutti
  gli ETF lo hanno in TR); azioni = prezzo / patrimonio netto per azione (P/B x 100)
- storico pluriennale limitato a +/-20% annuo e con peso 25% fino a 1 anno, 15% a 3 anni, 10% a 5 anni
  (dopo rialzi molto forti non viene proiettato nel futuro); ETF obbligazionari con rendimento TR oltre il 9%
  (dato anomalo) usano un valore prudente del 3,5%
- stessa vista ovunque: orizzonte, ordinamento e filtri si aggiornano subito in tutte le finestre (app desktop,
  schede del browser, altre bacheche); la scheda scelta nel widget Screener e il widget a tutto schermo vengono
  riapplicati a ogni bacheca (trsort.scrTab, trsort.expand, salvati anche nell'account Google)
- elenco ordinato per netto atteso dell'orizzonte scelto (clic su un'intestazione TR = ordinamento per quella colonna)
- modifiche al documento, verificate sul mercato TR del 7/12/2026: posizione nel range 52S a 3A e 5A >= 40% (invece di 20% e 10%).
  Con le soglie originali il gruppo 5 anni aveva il netto atteso a 5 anni uguale al mercato.
- v5.1: tolti 5 criteri a punteggio che nel mercato TR vanno contro il netto atteso o contano solo gli scambi su TR:
  volume acquisto/vendita, valore medio scambiato TR, upside vs prezzo obiettivo, giudizio analisti, current ratio
  (gruppi invariati salvo 1 titolo, meno dati da scaricare)
- verifica v5.1 (mediana del netto atteso, 1.380 azioni, 7/12/2026): mercato 6M 1,58% / 1A 2,71% / 3A 7,23% / 5A 13,20%;
  gruppo 6M 1,95% a 6 mesi (432 titoli), gruppo 1A 3,34% a 1 anno (291), gruppo 3A 10,44% a 3 anni (250),
  gruppo 5A 18,82% a 5 anni (143, il piu alto a 5 anni). A 6M e 1A i gruppi differiscono di pochi decimi:
  il modello non li distingue, per questo l'elenco e ordinato per il netto atteso dell'orizzonte.
- colonna «Variazione % oggi» subito dopo il nome negli screener azioni, filtrabile in % su tutto il mercato

Aggiornamento continuo e fluidita (v5.1)
- a borsa aperta (lun-ven 7:30-23:00, ora di Francoforte) gli screener azioni visibili, «Azioni selezionate» compresa,
  si ricaricano da TR ogni 5 minuti: un titolo che rientra nei filtri compare e l'elenco viene riordinato
- performance e netto atteso: righe visibili e prime 60 di ogni elenco ogni 20 minuti, le altre ogni ora
  (a borsa chiusa ogni 6 ore); riordino automatico quando arrivano dati nuovi
- ETF selezionati: aggiornati anche gli ETF oggi esclusi, cosi rientrano appena superano i filtri;
  le righe ETF (TER, dimensione, proventi) restano in memoria 24 h: dopo il primo caricamento l'apertura e immediata
- con piu finestre/schede Trade Republic aperte una sola (quella visibile) scarica i dati, le altre li leggono
- nessun nuovo disegno della tabella se righe e ordine non cambiano; controllo orario di borsa memorizzato
  (prima costava mezzo secondo ogni 2 s); profilo interno: window.__trsortProf() nella console
- impostazioni (ordinamento, filtri, orizzonte) salvate anche nell'account Google (chrome.storage.sync):
  ripristinate da sole su un PC nuovo con lo stesso account Chrome e la stessa cartella dell'estensione
- autorun: al login apre solo l'app desktop Trade Republic (PWA) e la riapre se viene chiusa o va in crash
- l'app desktop riapre l'ultima pagina usata (bacheca e scheda), anche dopo l'accesso; F5 e navigazione normale invariati
- niente si perde a chiusura o crash: impostazioni scritte subito nel browser e nell'account Google entro 5 s,
  dati di mercato salvati anche quando la finestra si chiude o va in secondo piano (al massimo si riscaricano)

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

