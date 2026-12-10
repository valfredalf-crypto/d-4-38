# Filtro delle proposte di riallocazione

La regola `stable-observed-12h24h-v1` si applica ai nuovi acquisti nei report,
nelle notifiche e nelle copie inviate all'app. Non modifica quote detenute,
conto, prezzi originali, report storici o avvisi di rischio.

Occorrono rialzi positivi a 12 e 24 ore trascorse, arretramento massimo 1%,
calo massimo 0,5% per barra OHLC nativa di 10 minuti, al massimo due episodi
di calo almeno 0,3% e ultima ora non negativa. Il controllo è conservativo
rispetto all'ordine ignoto dei massimi e minimi intrabar. La copertura delle
sedute deve essere almeno 90%, senza buchi oltre 15 minuti a mercato aperto,
con ultimo dato e quotazioni correnti entro due minuti. Le soglie sono
criteri operativi, non risultati di validazione predittiva.

Il filtro richiede identità, sede, valuta, base di prezzo e calendario
documentati. Non ammette due soli prezzi, barre sintetiche o riempimento
dei periodi chiusi. Un mercato chiuso non produce una nuova proposta corrente.
Le copie archiviate rimangono datate e non sono riproposte come acquisti attuali.

`balanced-candidates.mjs` conserva automaticamente 48 ore dei veri OHLC
già acquisiti dal feed nativo, con risoluzione originale, ricevute e SHA-256.
L'archivio `mobile/private/stable-intraday-observations.json` non è una prova
di ammissibilità. Al 10 dicembre 2026 TIB fornisce barre da 10 minuti ma
`tradingTimes` è nullo: il calendario completo e la base di prezzo non sono
indipendentemente riconciliati. Perciò il sistema non converte automaticamente
questo archivio in `stable-growth-evidence.json`. In assenza di prove complete,
esclude il candidato e comunica il motivo; non inventa un giudizio di stabilità.

L'installer scarica da un commit immutabile gli otto file dichiarati nel
manifest, verifica hash e sintassi, rifiuta modifiche concorrenti e conserva
backup degli originali. Senza `-Apply` effettua soltanto la preparazione.
Il manifest e l'installer non contengono portafogli, credenziali o sottoscrizioni push.
