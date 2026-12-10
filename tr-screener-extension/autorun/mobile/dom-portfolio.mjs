/** Pure DOM extraction. No network, storage, orders, or embedded account data. */
const ISIN = /^[A-Z]{2}[A-Z0-9]{9}[0-9]$/;
const text = (v) => typeof v === 'string' ? v.replace(/[\u00a0\u202f]/g, ' ').trim() : '';
const nameKey = (v) => text(v).replace(/\s+/g, ' ');
const nonnegative = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0;

export function parseItalianNumber(value) {
  const s = text(value);
  if (!/^-?(?:\d+|\d{1,3}(?:\.\d{3})+|\d{1,3}(?: \d{3})+)(?:,\d+)?$/.test(s)) return null;
  const n = Number(s.replace(/[. ]/g, '').replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}

/** Only an entire value carrying an explicit EUR marker is accepted. */
export function parseEUR(value) {
  const s = text(value), m = /^(?:EUR|€)\s*(.+)$/.exec(s) || /^(.+?)\s*(?:EUR|€)$/.exec(s);
  return m ? parseItalianNumber(m[1]) : null;
}

/** The header accessibility label uses machine decimals, unlike visible Italian values. */
export function parseHeaderEUR(value) {
  const m = /^(\d+(?:\.\d+)?)\s+EUR$/.exec(text(value));
  if (!m) return null;
  const n = Number(m[1]);
  return nonnegative(n) ? n : null;
}

export function normalizePortfolio({ rows = [], totalLabel = null, collectedAt = Date.now(), rootFound = true } = {}) {
  const errors = [], positions = [], seen = new Set();
  if (!rootFound) errors.push('portfolio_root_missing');
  if (!Array.isArray(rows)) { rows = []; errors.push('invalid_rows'); }
  if (rows.length > 500) errors.push('too_many_rows');
  for (const r of rows.slice(0, 500)) {
    const id = text(r?.isin), parentValue = text(r?.parentValue), name = nameKey(r?.name);
    const marketValueEUR = parseEUR(r?.valueText);
    if (!ISIN.test(id) || !(parentValue === id || parentValue.startsWith(id + '-'))) { errors.push('identity_mismatch'); continue; }
    if (seen.has(id)) { errors.push('duplicate_position'); continue; }
    seen.add(id);
    // A visible position with a zero value is an unloaded brokerage row, not
    // evidence that the holding has become worthless or was sold.
    if (!name || !nonnegative(marketValueEUR) || marketValueEUR === 0) { errors.push('invalid_position_value_or_name'); continue; }
    positions.push({ id, isin: id, name, type: null, assetType: null, marketValueEUR,
      quantity: null, avgPurchaseUIEUR: null, costBasisKnown: false, unitCostBasisEUR: null });
  }
  const totalEUR = parseHeaderEUR(totalLabel), sumEUR = positions.reduce((s, p) => s + p.marketValueEUR, 0);
  if (totalEUR === null) errors.push('portfolio_total_not_explicit_eur');
  if (rows.length > 0 && totalEUR === 0) errors.push('portfolio_total_zero_with_rows');
  const toleranceEUR = rows.length * .02, differenceEUR = totalEUR === null ? null : sumEUR - totalEUR;
  if (differenceEUR !== null && Math.abs(differenceEUR) > toleranceEUR + 1e-8) errors.push('portfolio_total_mismatch');
  const portfolioComplete = rootFound && errors.length === 0 && positions.length === rows.length;
  return { positions, cashEUR: null, portfolioValueEUR: totalEUR, portfolioComplete,
    source: { kind: 'trade-republic-session', collectedAt, portfolioComplete },
    reconciliation: { rowsSeen: rows.length, rowsAccepted: positions.length, sumEUR, totalEUR, differenceEUR, toleranceEUR },
    errors: [...new Set(errors)] };
}

export function extractPortfolioDOM(root, { collectedAt = Date.now() } = {}) {
  const view = root?.matches?.('.brokeragePortfolioView') ? root : root?.querySelector?.('.brokeragePortfolioView');
  if (!view) return normalizePortfolio({ rootFound: false, collectedAt });
  const rows = Array.from(view.querySelectorAll('.portfolioPositionListItem')).map((item) => ({
    isin: item.querySelector('[data-isin]')?.getAttribute('data-isin'),
    parentValue: item.closest('[data-value]')?.getAttribute('data-value'),
    name: item.querySelector('.list-item__title')?.textContent,
    valueText: item.querySelector('.list-item__subtitle')?.textContent,
  }));
  const section = view.querySelector('.portfolioHeader__valueSection');
  const labels = Array.from(section?.querySelectorAll('[aria-label]') || []).map((e) => e.getAttribute('aria-label')).filter((v) => parseHeaderEUR(v) !== null);
  return normalizePortfolio({ rows, totalLabel: labels.length === 1 ? labels[0] : null, collectedAt });
}

export function normalizePositionDetail({ name, totalText, quantityText, averageText, ambiguousFields = false } = {}, currentHoldings = []) {
  const errors = [], matches = currentHoldings.filter((p) => nameKey(p.name) === nameKey(name) && nameKey(name));
  if (matches.length !== 1) errors.push('detail_name_not_unique');
  if (ambiguousFields) errors.push('ambiguous_detail_fields');
  const marketValueEUR = parseEUR(totalText), quantity = parseItalianNumber(quantityText), avgPurchaseUIEUR = parseEUR(averageText);
  if (!nonnegative(marketValueEUR) || !nonnegative(quantity) || quantity <= 0 || !nonnegative(avgPurchaseUIEUR)) errors.push('invalid_detail_values');
  if (matches.length === 1 && nonnegative(marketValueEUR) && Math.abs(matches[0].marketValueEUR - marketValueEUR) > .02 + 1e-8) errors.push('detail_total_mismatch');
  return { status: errors.length ? 'unavailable' : 'matched', id: matches.length === 1 ? matches[0].id : null,
    name: nameKey(name), marketValueEUR, quantity, avgPurchaseUIEUR,
    costBasisKnown: false, unitCostBasisEUR: null, errors };
}

export function extractPositionDetailDOM(root, currentHoldings = []) {
  const names = Array.from(root?.querySelectorAll?.('.portfolioPositionDetailPanel__subtitle') || []);
  const fields = new Map();
  for (const title of root?.querySelectorAll?.('.list-row__title') || []) {
    const key = nameKey(title.textContent);
    if (!['Totale', 'Azioni', 'Acquisto medio'].includes(key)) continue;
    const values = fields.get(key) || [];
    values.push(title.closest('.list-row')?.querySelector('.list-row__trailing')?.textContent);
    fields.set(key, values);
  }
  return normalizePositionDetail({ name: names.length === 1 ? names[0].textContent : '',
    totalText: fields.get('Totale')?.[0], quantityText: fields.get('Azioni')?.[0], averageText: fields.get('Acquisto medio')?.[0],
    ambiguousFields: names.length !== 1 || ['Totale', 'Azioni', 'Acquisto medio'].some((k) => fields.get(k)?.length !== 1) }, currentHoldings);
}

export function enrichPositionFromDetail(holdings, detail) {
  return holdings.map((p) => detail?.status === 'matched' && p.id === detail.id ? { ...p,
    quantity: detail.quantity, avgPurchaseUIEUR: detail.avgPurchaseUIEUR, costBasisKnown: false, unitCostBasisEUR: null } : { ...p });
}
