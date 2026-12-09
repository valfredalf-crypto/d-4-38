# Trade Republic Screener 5.3.11

The “Azioni selezione 2” and “ETF selezione 2” views group net returns, profit probabilities and downside estimates for the available investment horizons. The live net margin uses the selected capital and holding period with the current EUR quote. The 10th percentile is the threshold below which 10% of modeled outcomes fall.


The “Rialzo atteso” indicator estimates a price change from the current asking price over 7 days, 1 month, 3 months or 1 year. The forecast period has its own selector. The percentage excludes cash distributions, trading fees and taxes. Missing or stale quotes and insufficient model inputs show n.d. The model’s predictive accuracy has yet to be demonstrated.

The existing stock and ETF “Rialzi recenti” tabs show percentage price returns for the selected 15, 20, 60, 90 or 120 minute window. Select an interval to rank the observations from highest to lowest. Missing observations show n.d.

Previous desktop extension 5.3.4. Installation and live activation were verified on 9 December 2026: all 15 runtime file hashes matched the frozen build, and the reloaded app reported version 5.3.4 with active quote and ranking updates.

Selection 2 ranks conditional net gain or probability from fresh observed EUR bid/ask quotes. One roundtrip spread, capital-dependent fees, positive-gain tax and post-tax stamp provision are applied consistently. Missing, stale, contradictory or unsupported fixed-prior inputs are unavailable. Four cumulative prospective price-return columns exclude paid cash dividends, fees and capital-gains tax. Original columns remain configurable.

Streaming ranks refresh in batches and expire when quotes become stale. Coverage is limited to observed/subscribed instruments and is displayed explicitly. These uncalibrated multifactor/lognormal scenarios have no demonstrated predictive accuracy and cannot guarantee profit. Tax inputs are declared scenarios, not verified personal tax outcomes.

Quality fixes cover ETF yield units, P/E/P/B provenance, unsupported historical spans, PMA quote freshness and export display-vs-sort semantics. Raw inputs remain preserved. Crypto uses a separate model.

Validation: 210 local tests, 9 data regression groups, 8 quarantine groups, 2 real Chromium rendering fixtures; JavaScript syntax checked. Actual desktop activation and export checks are recorded separately after deployment.

The runtime package includes code only. It preserves local TR Segnali sender, account data, push keys, subscriptions, cache and exports. No order execution is added.

5.3.3 fixes a live-observed schema mismatch: venue-bound currency.id is accepted alongside currencyId/string currency; contradictory or malformed currency evidence remains unavailable. Negative metadata cache expires after 30 seconds.

TR Segnali sender source is included separately from the extension. It selects only the device explicitly identified in the local client configuration, keeps subscription keys on the PC, and suppresses unvalidated model trade alerts. Observed-price notices are deterministic interpretations of the original event, not forecasts or orders; lock-screen text omits financial details. Uploading these sources does not select a phone or send a notification.

5.3.4 adds an isolated, passive capture of the visible reconciled brokerage panel and sends the private snapshot through the existing native host to the explicitly selected TR Segnali device. No additional Chrome permission or origin is requested. The native modules are included under `autorun/mobile/`; install them beside the existing host with that relative layout. The existing private push runtime remains local and is required. A visible widget is not proof of complete account coverage; its UI purchase average is not promoted to certified tax basis. Reallocation stays blocked when the required information is absent. Cross-process locking prevents simultaneous native captures from duplicating delivery.
