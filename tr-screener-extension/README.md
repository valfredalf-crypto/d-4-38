# Trade Republic Screener 5.3.3

Frozen desktop extension, not yet verified in the live browser at build time.

Selection 2 ranks conditional net gain or probability from fresh observed EUR bid/ask quotes. One roundtrip spread, capital-dependent fees, positive-gain tax and post-tax stamp provision are applied consistently. Missing, stale, contradictory or unsupported fixed-prior inputs are unavailable. Four cumulative prospective price-return columns exclude paid cash dividends, fees and capital-gains tax. Original columns remain configurable.

Streaming ranks refresh in batches and expire when quotes become stale. Coverage is limited to observed/subscribed instruments and is displayed explicitly. These uncalibrated multifactor/lognormal scenarios have no demonstrated predictive accuracy and cannot guarantee profit. Tax inputs are declared scenarios, not verified personal tax outcomes.

Quality fixes cover ETF yield units, P/E/P/B provenance, unsupported historical spans, PMA quote freshness and export display-vs-sort semantics. Raw inputs remain preserved. Crypto uses a separate model.

Validation: 162 local tests, 9 data regression groups, 8 quarantine groups, 2 real Chromium rendering fixtures; JavaScript syntax checked. Actual desktop activation and export checks are recorded separately after deployment.

The runtime package includes code only. It preserves local TR Segnali sender, account data, push keys, subscriptions, cache and exports. No order execution is added.

5.3.3 fixes a live-observed schema mismatch: venue-bound currency.id is accepted alongside currencyId/string currency; contradictory or malformed currency evidence remains unavailable. Negative metadata cache expires after 30 seconds.

TR Segnali sender source is included separately from the extension. It selects only the device explicitly identified in the local client configuration, keeps subscription keys on the PC, and suppresses unvalidated model trade alerts. Observed-price notices are deterministic interpretations of the original event, not forecasts or orders; lock-screen text omits financial details. Uploading these sources does not select a phone or send a notification.
