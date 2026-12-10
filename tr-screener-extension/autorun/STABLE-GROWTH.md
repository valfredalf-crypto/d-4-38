# Filtro del trend settimanale Trade Republic

La regola corrente `tr-native-5d-trend-v1` valuta i nuovi acquisti nei report,
nelle notifiche e nelle copie inviate a TR Segnali. Usa il grafico nativo
`aggregateHistoryLight` con `range: 5d`, richiesto per l'ISIN sulla sede TIB.
La richiesta autenticata, l'anagrafica dello strumento e la quotazione
denaro/lettera devono concordare su ISIN, sede e valuta EUR. La risposta del
grafico può omettere questi tre campi: in tal caso la provenienza si lega
alla richiesta e al listing verificato, senza inventare metadati nel payload.

Occorrono almeno 36 barre OHLC native completate, distribuite su quattro date
con almeno sei barre ciascuna e senza buchi intragiornalieri oltre due
cadenze. Il periodo deve coprire almeno tre giorni. Rendimento e pendenza
logaritmica stimata devono essere positivi; il punteggio pendenza meno indice
Ulcer meno metà dell'arretramento massimo deve essere positivo.
L'arretramento massimo non può superare il 3%, l'indice Ulcer l'1,5% e la
flessione dell'ultima giornata lo 0,5%. Il grafico deve essere acquisito
entro 15 minuti, la sua ultima barra entro due ore e il book entro due minuti.
Le soglie sono operative iniziali, non validate come predittori di guadagno.

L'algoritmo usa l'intero percorso osservato, compresi massimi e minimi delle
barre, e rifiuta barre sintetiche, dati alterati e salti di scala evidenti.
Una crescita passata non garantisce il rendimento futuro. L'OHLC del provider
può rappresentare quotazioni anziché scambi; per acquistare restano necessari
il book corrente, il controllo dei costi, delle imposte e del rischio.
Se il grafico è assente o incompleto il candidato resta un riferimento
informativo, non diventa una proposta corrente.

Il modulo `weekly-trend-evidence.mjs` conserva osservazioni e digest SHA-256
in `mobile/private/stable-weekly-trend.json`. I vecchi dati intraday
12/24/72 ore restano archivio diagnostico ma non determinano l'idoneità
settimanale. Le simulazioni storiche restano datate e distinte dai nuovi
acquisti. Nessuna regola modifica il conto o invia ordini.
