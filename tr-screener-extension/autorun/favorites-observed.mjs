/** Pure observed-price rules. No network, trades, watchlist writes or persistence. */
export const FAVORITES_POLICY = Object.freeze({
  timezone: 'Europe/Rome', dailyThresholdPct: 1, intervalMinutes: 30,
  baselineToleranceMs: 90000, maxQuoteAgeMs: 120000, maxMembershipAgeMs: 120000,
  limit: 10, startsAt: '07:30', endsAt: '23:00',
});

const MINUTE = 60000;
const ISIN = /^[A-Z]{2}[A-Z0-9]{9}[0-9]$/;
const DAILY_SOURCE = 'Trade Republic ticker.last / ticker.pre';
const TRADE_SOURCE = 'Trade Republic ticker.last';
const SNAPSHOT_SOURCE = 'Trade Republic authenticated watchlist API v2';
export const FAVORITES_PANEL_SOURCE = 'Trade Republic visible Favorites panel';
export function visibleFavoritesSample(snapshot) {
  const f = snapshot?.favoritesSource;
  return snapshot?.source === FAVORITES_PANEL_SOURCE &&
    /^\/boards\/[A-Za-z0-9_-]+\/?$/.test(snapshot.sourcePath || '') &&
    f?.complete === false && f.total === null && f.authenticated === true &&
    f.identityVerified === true && f.statusVerified === true &&
    /^panel-[a-z0-9]+-[0-9]+$/.test(f.listId || '') &&
    /^\s*(preferiti|favou?rites?)\s*$/i.test(f.listName || '') &&
    f.identityBasis === 'visible instrument identities in a labelled native Favorites panel' &&
    Array.isArray(f.items) && f.items.length > 0;
}
const dateFormat = new Intl.DateTimeFormat('en-GB', {
  timeZone: FAVORITES_POLICY.timezone, year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});
const validTime = n => Number.isSafeInteger(n) && n > 0 && n <= 8640000000000000;
const text = s => typeof s === 'string' && s.length > 0;
const assetClass = row => ['ETF', 'stock', 'crypto'].includes(row?.assetClass) ? row.assetClass : 'unknown';
const identity = row => ({isin: row.isin, name: String(row.name || row.isin), assetClass: assetClass(row)});
const dayCache = new Map();
function romeDay(at) {
  const minute = Math.floor(at / MINUTE);
  if (!dayCache.has(minute)) {
    if (dayCache.size >= 4096) dayCache.clear();
    dayCache.set(minute, romeClock(at).day);
  }
  return dayCache.get(minute);
}

export function romeClock(at) {
  if (!validTime(at)) throw new TypeError('An explicit positive millisecond timestamp is required');
  const p = Object.fromEntries(dateFormat.formatToParts(at).map(x => [x.type, x.value]));
  return {day: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}:${p.second}`,
    minuteOfDay: Number(p.hour) * 60 + Number(p.minute), second: Number(p.second)};
}

/** Scheduling labels only; no assumption that a market trades on a weekend. */
export function favoritesSchedule(at) {
  const clock = romeClock(at), m = clock.minuteOfDay;
  const withinWindow = m >= 450 && m <= 1380;
  const halfHourMinute = Math.floor(m / 30) * 30;
  const slot = `${String(Math.floor(halfHourMinute / 60)).padStart(2, '0')}:${String(halfHourMinute % 60).padStart(2, '0')}`;
  return {...clock, timezone: FAVORITES_POLICY.timezone, withinWindow,
    halfHourSlot: withinWindow ? `${clock.day}T${slot}[Europe/Rome]` : null,
    halfHourBoundary: withinWindow && m % 30 === 0,
    hourlyFavoritesBoundary: withinWindow && m % 60 === 30,
    endOfDayBoundary: m === 1380, everyDay: true};
}

// Compare the supplied decimal prices, not a rounded percentage or the binary
// artefact (101 / 100 - 1) * 100 === 1.0000000000000009.
function decimal(value) {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  if (typeof value === 'number' && !Number.isFinite(value)) return null;
  const s = String(value).trim();
  if (s.length > 80) return null;
  const m = /^(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(s);
  if (!m) return null;
  const exponent = Number(m[3] || 0), scale = (m[2] || '').length - exponent;
  if (!Number.isSafeInteger(exponent) || Math.abs(scale) > 40) return null;
  let n = BigInt(m[1] + (m[2] || '')), d = 1n;
  if (scale >= 0) d = 10n ** BigInt(scale); else n *= 10n ** BigInt(-scale);
  if (n <= 0n || !(Number(s) > 0) || !Number.isFinite(Number(s))) return null;
  return {n, d};
}
function ratio(last, first) {
  const a = decimal(last), b = decimal(first);
  if (!a || !b) return null;
  const n = a.n * b.d, d = b.n * a.d;
  return {valuePct: Number(n - d) / Number(d) * 100, positive: n > d,
    aboveOne: n * 100n > d * 101n, equal: n === d};
}
function samePrice(a, b) { return ratio(a, b)?.equal === true; }
function originalPrice(record, field) {
  const raw = record?.[field + 'Decimal'];
  if (raw == null) return record?.[field];
  return typeof raw === 'string' && decimal(raw) && Number(raw) === Number(record[field]) ? raw : null;
}

/** The result is recomputed from native ticker.last/pre evidence, never trusted
 * merely because a caller labelled a row fresh. Stale values stay labelled. */
export function dailyEvidence(record, isin, asOf) {
  const missing = reason => ({status: 'missing', reason, valuePct: null, aboveOne: null});
  if (!validTime(asOf)) return missing('invalid_as_of');
  if (!record || record.isin !== isin || !ISIN.test(isin) || record.source !== DAILY_SOURCE ||
      record.unit !== 'percent_price_return' || !text(record.referenceBasis) || !text(record.exchange) ||
      !/^[A-Z]{3}$/.test(record.currency || '')) return missing('daily_identity_or_provenance_missing');
  const r = ratio(originalPrice(record, 'lastPrice'), originalPrice(record, 'previousClose'));
  if (!r || !Number.isFinite(r.valuePct) || !Number.isFinite(record.valuePct) ||
      Math.abs(record.valuePct - r.valuePct) > 1e-8) return missing('daily_price_or_percentage_conflict');
  if (!validTime(record.tradeAt) || !validTime(record.receivedAt) ||
      record.tradeAt > record.receivedAt || record.receivedAt > asOf ||
      (record.referenceReportedAt != null && (!validTime(record.referenceReportedAt) || record.referenceReportedAt > record.receivedAt)))
    return missing('daily_timestamp_invalid');
  const fresh = asOf - record.tradeAt <= FAVORITES_POLICY.maxQuoteAgeMs && romeDay(record.tradeAt) === romeDay(asOf);
  return {...record, valuePct: r.valuePct, status: fresh ? 'fresh' : 'stale',
    aboveOne: fresh ? r.aboveOne : null, reason: fresh ? null : 'daily_stale_or_previous_day'};
}

function snapshotState(snapshot, asOf, allowVisibleSample = false) {
  const partial = allowVisibleSample && visibleFavoritesSample(snapshot);
  if (!validTime(asOf) || snapshot?.schema !== 1 || snapshot.kind !== 'favorites-observed-snapshot' ||
      (!partial && snapshot.source !== SNAPSHOT_SOURCE) || !validTime(snapshot.capturedAt) || snapshot.capturedAt > asOf ||
      !Array.isArray(snapshot.instruments)) return {ok: false, reason: 'snapshot_invalid'};
  const f = snapshot.favoritesSource;
  if (!f || !text(f.listId) || f.statusVerified !== true || f.authenticated === false || (!partial && f.complete !== true) || !Array.isArray(f.items) ||
      f.items.some(i => !ISIN.test(i)) || new Set(f.items).size !== f.items.length)
    return {ok: false, reason: 'favorites_identity_or_complete_membership_missing'};
  if (!/^\s*(preferiti|favou?rites?)\s*$/i.test(f.listName || '') && f.identityVerified !== true)
    return {ok: false, reason: 'favorites_list_identity_not_verified'};
  if (!validTime(f.checkedAt) || f.checkedAt > snapshot.capturedAt || asOf - f.checkedAt > FAVORITES_POLICY.maxMembershipAgeMs)
    return {ok: false, reason: 'favorites_membership_stale'};
  return {ok: true, partial, id: f.listId, members: new Set(f.items)};
}
function instrumentIndex(snapshot) {
  const rows = new Map(), conflicts = new Set();
  for (const row of snapshot?.instruments || []) {
    if (!row || !ISIN.test(row.isin || '')) continue;
    if (rows.has(row.isin)) { conflicts.add(row.isin); rows.delete(row.isin); }
    else if (!conflicts.has(row.isin)) rows.set(row.isin, row);
  }
  return {rows, conflicts};
}
function snapshotDaily(row, snapshot, asOf) {
  if (row?.daily?.receivedAt > snapshot.capturedAt)
    return {status: 'missing', reason: 'daily_received_after_snapshot', valuePct: null, aboveOne: null};
  return dailyEvidence(row?.daily, row?.isin, asOf);
}

/** Returns a plan only. The caller must attest absence, successful API write and
 * official read-back before creating an automatic-confirmed ownership entry. */
export function planFavoritesUpdate({snapshot, asOf = snapshot?.capturedAt, ledger = {entries: []}} = {}) {
  const state = snapshotState(snapshot, asOf), result = {schema: 1, kind: 'favorites-update-plan', asOf,
    watchlistId: snapshot?.favoritesSource?.listId || null, status: state.ok ? 'ready' : 'blocked',
    add: [], remove: [], preserve: [], exclusions: [], coverage: {catalogComplete: snapshot?.coverage?.catalogComplete === true}};
  if (!state.ok) { result.reason = state.reason; return result; }
  const {rows, conflicts} = instrumentIndex(snapshot), evidence = new Map();
  for (const row of rows.values()) {
    const daily = snapshotDaily(row, snapshot, asOf); evidence.set(row.isin, daily);
    if (daily.status !== 'fresh') { result.exclusions.push({isin: row.isin, reason: daily.reason}); continue; }
    if (daily.aboveOne && !state.members.has(row.isin)) result.add.push({...identity(row), dailyPct: daily.valuePct});
  }
  for (const isin of conflicts) result.exclusions.push({isin, reason: 'duplicate_instrument_conflict'});
  const entries = Array.isArray(ledger?.entries) ? ledger.entries : [];
  for (const isin of state.members) {
    const claims = entries.filter(e => e?.isin === isin && e.watchlistId === state.id);
    const owned = claims.length === 1 && claims[0].ownership === 'automatic-confirmed' &&
      claims[0].beforeAbsent === true && claims[0].postSucceeded === true && claims[0].afterPresent === true &&
      claims[0].manualProtected === false && !claims[0].revokedAt &&
      validTime(claims[0].confirmedAt) && claims[0].confirmedAt <= asOf;
    const daily = evidence.get(isin);
    if (owned && daily?.status === 'fresh' && daily.aboveOne === false) {
      result.remove.push({...identity(rows.get(isin)), dailyPct: daily.valuePct, reason: 'confirmed_automatic_favorite_no_longer_above_one'});
    } else result.preserve.push({isin, reason: !owned ? 'manual_or_unproven_ownership' :
      !daily || daily.status !== 'fresh' ? 'missing_or_stale_daily_preserved' : 'still_above_one'});
  }
  result.add.sort((a, b) => b.dailyPct - a.dailyPct || a.isin.localeCompare(b.isin));
  result.remove.sort((a, b) => a.isin.localeCompare(b.isin));
  result.coverage = {...result.coverage, catalogRows: rows.size + conflicts.size,
    verifiedFavorites: state.members.size, freshDaily: [...evidence.values()].filter(d => d.status === 'fresh').length,
    aboveOne: [...evidence.values()].filter(d => d.aboveOne === true).length,
    missingOrStaleDaily: [...evidence.values()].filter(d => d.status !== 'fresh').length, conflictingRows: conflicts.size};
  return result;
}

function dailyTrade(row, asOf) {
  const daily = dailyEvidence(row.daily, row.isin, asOf);
  if (daily.status !== 'fresh') return null;
  return {isin: row.isin, time: daily.tradeAt, price: originalPrice(daily, 'lastPrice'), receivedAt: daily.receivedAt,
    exchange: daily.exchange, currency: daily.currency, source: TRADE_SOURCE, basis: 'last_trade'};
}
function validTrade(o, isin, asOf, capturedAt) {
  if (!o || (o.isin != null && o.isin !== isin) || !decimal(o.price) ||
      o.source !== TRADE_SOURCE || o.basis !== 'last_trade' || !text(o.exchange) || !/^[A-Z]{3}$/.test(o.currency || '') ||
      !validTime(o.time) || !validTime(o.receivedAt) || o.time > o.receivedAt ||
      o.receivedAt > capturedAt || capturedAt > asOf || o.receivedAt - o.time > FAVORITES_POLICY.maxQuoteAgeMs) return false;
  return o.sessionDate == null || o.sessionDate === romeDay(o.time);
}
function seriesKey(o) { return [o.exchange, o.currency, o.source, o.basis, romeDay(o.time)].join('|'); }

function observedReturn(row, asOf, indexedSnapshots) {
  const end = dailyTrade(row, asOf);
  const no = reason => ({value: null, reason});
  if (!end || !validTrade(end, row.isin, asOf, asOf)) return no('fresh_last_trade_missing');
  const target = end.time - FAVORITES_POLICY.intervalMinutes * MINUTE;
  const key = seriesKey(end), points = new Map(), conflicts = new Set();
  let metadataMismatch = false;
  for (const {snapshot, rows} of indexedSnapshots) {
    const r = rows.get(row.isin);
    if (!r) continue;
    const d = dailyTrade(r, snapshot.capturedAt);
    for (const o of [...(Array.isArray(r.observations) ? r.observations : []), ...(d ? [d] : [])]) {
      if (!validTrade(o, row.isin, asOf, snapshot.capturedAt)) continue;
      if (seriesKey(o) !== key) { metadataMismatch = true; continue; }
      if (points.has(o.time) && !samePrice(points.get(o.time).price, o.price)) conflicts.add(o.time);
      else if (!points.has(o.time)) points.set(o.time, o);
    }
  }
  if (conflicts.has(end.time)) return no('conflicting_endpoint_prices');
  if (points.has(end.time) && !samePrice(points.get(end.time).price, end.price)) return no('conflicting_endpoint_prices');
  const inWindow = [...points.values()].filter(o => o.time <= target && target - o.time <= FAVORITES_POLICY.baselineToleranceMs)
    .sort((a, b) => b.time - a.time);
  if (!inWindow.length) return no(metadataMismatch ? 'comparable_30m_baseline_missing' : 'baseline_30m_missing');
  const start = inWindow[0];
  if (conflicts.has(start.time)) return no('conflicting_baseline_prices');
  if (start.time >= end.time) return no('two_distinct_trade_times_required');
  const r = ratio(end.price, start.price);
  if (!r || !Number.isFinite(r.valuePct)) return no('return_invalid');
  return {value: {...identity(row), returnPct: r.valuePct, dailyPct: dailyEvidence(row.daily, row.isin, asOf).valuePct,
    startAt: start.time, endAt: end.time, startPrice: Number(start.price), endPrice: Number(end.price),
    targetStartAt: target, actualIntervalMs: end.time - start.time, endpointAgeMs: asOf - end.time,
    baselineOffsetMs: target - start.time, exchange: end.exchange, currency: end.currency, source: end.source, basis: end.basis},
    positive: r.positive, reason: r.positive ? null : 'non_positive_30m_return'};
}

function ranked(rows, key) {
  return rows.filter(r => Number.isFinite(r[key]) && r[key] > 0)
    .sort((a, b) => b[key] - a[key] || a.isin.localeCompare(b.isin)).slice(0, FAVORITES_POLICY.limit)
    .map((r, i) => ({rank: i + 1, ...r}));
}
function dailySummary(indexedSnapshots, state, asOf) {
  const day = romeDay(asOf), eligible = new Set(), records = new Map(), conflicts = new Set();
  let validSnapshots = 0;
  for (const {snapshot, rows} of [...indexedSnapshots].sort((a, b) => a.snapshot.capturedAt - b.snapshot.capturedAt)) {
    if (romeDay(snapshot.capturedAt) !== day) continue;
    const historicalState = snapshotState(snapshot, snapshot.capturedAt, true);
    if (!historicalState.ok || historicalState.id !== state.id) continue;
    validSnapshots++;
    for (const isin of new Set([...historicalState.members, ...eligible])) {
      const row = rows.get(isin);
      if (!row) continue;
      if (!['ETF', 'stock'].includes(assetClass(row))) continue;
      const d = dailyEvidence(row.daily, row.isin, snapshot.capturedAt);
      if (d.status !== 'fresh' || romeDay(d.tradeAt) !== day) continue;
      if (historicalState.members.has(row.isin) && d.aboveOne) eligible.add(row.isin);
      const key = [row.isin, assetClass(row), d.exchange, d.currency, d.source, d.referenceBasis].join('|');
      const prior = records.get(row.isin);
      const previousClose = originalPrice(d, 'previousClose');
      if (prior && (prior.key !== key || !samePrice(prior.previousClose, previousClose))) { conflicts.add(row.isin); continue; }
      const r = {...identity(row), dailyPct: d.valuePct, at: d.tradeAt, price: Number(d.lastPrice),
        previousClose: Number(d.previousClose), exchange: d.exchange, currency: d.currency, source: d.source};
      if (!prior) records.set(row.isin, {key, previousClose, points: new Map([[d.tradeAt, r]])});
      else {
        const old = prior.points.get(d.tradeAt);
        if (old && old.price !== r.price) conflicts.add(row.isin);
        else prior.points.set(d.tradeAt, r);
      }
    }
  }
  const finalRows = {ETF: [], stock: []}, maxima = {ETF: [], stock: []};
  let unavailableFinal = 0;
  for (const isin of eligible) {
    if (conflicts.has(isin)) continue;
    const points = [...(records.get(isin)?.points.values() || [])].sort((a, b) => a.at - b.at);
    if (!points.length) continue;
    const final = points.at(-1), peak = points.reduce((a, b) => b.dailyPct > a.dailyPct ? b : a);
    const shared = {observationCount: points.length, firstObservedAt: points[0].at, lastObservedAt: final.at,
      completeDayCoverage: false, scope: 'in_favorites_above_one_at_least_once_today'};
    if (asOf - final.at <= FAVORITES_POLICY.maxQuoteAgeMs)
      finalRows[final.assetClass].push({...final, ...shared, observedDailyPct: final.dailyPct, label: 'ultima variazione giornaliera osservata'});
    else unavailableFinal++;
    maxima[peak.assetClass].push({...peak, ...shared, observedDailyPct: peak.dailyPct, peakAt: peak.at,
      latestObservedDailyPct: final.dailyPct, latestObservedAt: final.at,
      label: 'massimo rialzo giornaliero tra le osservazioni raccolte'});
  }
  return {day, finalDaily: {ETF: ranked(finalRows.ETF, 'observedDailyPct'), stock: ranked(finalRows.stock, 'observedDailyPct')},
    maximumObservedDaily: {ETF: ranked(maxima.ETF, 'observedDailyPct'), stock: ranked(maxima.stock, 'observedDailyPct')},
    coverage: {validSnapshots, qualifiedInstruments: eligible.size, conflictingSeries: conflicts.size,
      unavailableFreshFinal: unavailableFinal, completeDayCoverage: false},
    disclaimer: 'Massimo osservato nel campione raccolto, non massimo assoluto della seduta. La variazione finale richiede un prezzo recente; non è una chiusura ufficiale né una previsione.'};
}

/** history contains prior raw snapshots, not prior ranking/report output. */
export function buildFavoritesReport({snapshot, asOf = snapshot?.capturedAt, history = []} = {}) {
  const state = snapshotState(snapshot, asOf, true);
  const result = {schema: 1, kind: 'favorites-observed-report', asOf,
    day: validTime(asOf) ? romeClock(asOf).day : null, watchlistId: snapshot?.favoritesSource?.listId || null,
    status: state.ok ? 'partial' : 'blocked', schedule: validTime(asOf) ? favoritesSchedule(asOf) : null,
    interval: {minutes: 30, baselineToleranceMs: FAVORITES_POLICY.baselineToleranceMs, maxQuoteAgeMs: FAVORITES_POLICY.maxQuoteAgeMs,
      formula: '(endPrice / startPrice - 1) * 100', baselineRelativeTo: 'actual_endpoint_time'},
    rankings: {ETF: [], stock: []}, exclusions: [], coverage: {}, endOfDay: null};
  if (!state.ok) { result.reason = state.reason; return result; }
  const snapshots = [...(Array.isArray(history) ? history : []), snapshot].filter(s =>
    s?.schema === 1 && s.kind === 'favorites-observed-snapshot' && s.source === snapshot.source &&
    (!state.partial || s.sourcePath === snapshot.sourcePath && visibleFavoritesSample(s)) &&
    validTime(s.capturedAt) && s.capturedAt <= asOf && s.favoritesSource?.listId === state.id && Array.isArray(s.instruments));
  const indexedSnapshots = snapshots.map(snapshot => ({snapshot, ...instrumentIndex(snapshot)}));
  const baselineSnapshots = indexedSnapshots.filter(({snapshot}) => snapshot.capturedAt >=
    asOf - FAVORITES_POLICY.intervalMinutes * MINUTE - FAVORITES_POLICY.baselineToleranceMs - FAVORITES_POLICY.maxQuoteAgeMs);
  const {rows, conflicts} = instrumentIndex(snapshot), eligible = {ETF: [], stock: []};
  const c = {catalogComplete: snapshot.coverage?.catalogComplete === true,
    upstream: snapshot.coverage || {}, catalogRows: rows.size + conflicts.size, verifiedFavorites: state.members.size,
    favoritesWithInstrument: 0, freshDaily: 0, aboveOne: 0, unsupportedAssetClass: 0, staleDaily: 0,
    missingDaily: 0, comparable30m: 0, positive30m: 0, missing30m: 0, excludedConflicts: 0,
    membershipScope: state.partial ? 'visible_verified_sample' : 'complete_list',
    totalFavorites: state.partial ? null : state.members.size, completeFavoriteCoverage: false, notForecast: true};
  for (const isin of state.members) {
    if (conflicts.has(isin)) { c.excludedConflicts++; result.exclusions.push({isin, reason: 'duplicate_instrument_conflict'}); continue; }
    const row = rows.get(isin);
    if (!row) { c.missingDaily++; result.exclusions.push({isin, reason: 'favorite_not_in_snapshot'}); continue; }
    c.favoritesWithInstrument++;
    const daily = snapshotDaily(row, snapshot, asOf);
    if (daily.status !== 'fresh') {
      c[daily.status === 'stale' ? 'staleDaily' : 'missingDaily']++;
      result.exclusions.push({isin, reason: daily.reason}); continue;
    }
    c.freshDaily++;
    if (!daily.aboveOne) { result.exclusions.push({isin, reason: 'daily_not_strictly_above_one'}); continue; }
    c.aboveOne++;
    const cls = assetClass(row);
    if (!['ETF', 'stock'].includes(cls)) { c.unsupportedAssetClass++; result.exclusions.push({isin, reason: 'not_etf_or_stock'}); continue; }
    const observed = observedReturn(row, asOf, baselineSnapshots);
    if (!observed.value) { c.missing30m++; result.exclusions.push({isin, reason: observed.reason}); continue; }
    c.comparable30m++;
    if (!observed.positive) { result.exclusions.push({isin, reason: observed.reason}); continue; }
    c.positive30m++; eligible[cls].push(observed.value);
  }
  c.completeFavoriteCoverage = !state.partial && c.missingDaily + c.staleDaily + c.excludedConflicts + c.missing30m + c.unsupportedAssetClass === 0;
  result.status = c.completeFavoriteCoverage ? 'ready' : 'partial';
  result.coverage = c;
  result.rankings = {ETF: ranked(eligible.ETF, 'returnPct'), stock: ranked(eligible.stock, 'returnPct')};
  result.endOfDay = dailySummary(indexedSnapshots, state, asOf);
  return result;
}
