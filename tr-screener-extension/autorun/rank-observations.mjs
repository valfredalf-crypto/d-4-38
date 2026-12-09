import {byExpectedNet} from './mobile/segnali/screen-rankings.mjs';
const horizons = [['1w', 7], ['3m', 91], ['1y', 365]];
const day = 86400000;
const recent = (t, now) => Number.isSafeInteger(t) && t > 0 && t <= now && now - t <= day;

export function rankedSourceGroups(members, assetType, sourceScreen, membershipAsOf, now) {
  return horizons.map(([key, horizonDays]) => {
    const estimates = [];
    for (const [isin, member] of members) {
      const f = member.forecasts?.[key];
      if (f?.comparable !== true || !recent(f.forecastAt, now)) continue;
      estimates.push({isin, name:member.name || isin, assetType, sourceScreen, membershipAsOf, horizonDays,
        capitalEUR:5000, netEUR:f.netEUR, p10EUR:f.p10EUR, p90EUR:f.p90EUR, probability:f.probability,
        sampledAt:f.forecastAt, forecastSource:'screener_pg', eligibleForPurchase:false});
    }
    return {assetType, sourceScreen, membershipAsOf, horizonDays, population:estimates.length,
      leaders:estimates.sort(byExpectedNet).slice(0,5)};
  });
}

// A new membership proof may supersede an older one. Keep an observation only
// while its ISIN is still in that same verified screen and the book is dated.
export function latestObservations(prior, observed, members, now) {
  const latest = new Map();
  const past = prior?.schema === 1 && Array.isArray(prior.rows) ? prior.rows : [];
  for (const r of [...past, ...observed]) {
    const proof = members.get(r.assetType+'|'+r.isin);
    if (!recent(proof, now) || !recent(r.quoteAt, now) || r.membershipAsOf > proof) continue;
    const key = r.assetType+'|'+r.horizonDays+'|'+r.isin;
    if ((latest.get(key)?.quoteAt ?? 0) <= r.quoteAt) latest.set(key, {...r, membershipAsOf:proof});
  }
  return [...latest.values()];
}
