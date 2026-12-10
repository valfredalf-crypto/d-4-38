import test from 'node:test';
import assert from 'node:assert/strict';
import { parseItalianNumber, parseEUR, parseHeaderEUR, normalizePortfolio, extractPortfolioDOM, normalizePositionDetail, extractPositionDetailDOM, enrichPositionFromDetail } from '../autorun/mobile/dom-portfolio.mjs';

// Entirely synthetic identifiers, names, amounts and DOM nodes. No account fixture.
const id = 'ZZ0000000000';
const row = (extra = {}) => ({ isin: id, parentValue: id + '-synthetic', name: 'Synthetic USD fund', valueText: '1.234,56 €', ...extra });
const node = (textContent = '', selectors = {}, attrs = {}) => ({ textContent,
  querySelector: (s) => Array.isArray(selectors[s]) ? selectors[s][0] : selectors[s] || null,
  querySelectorAll: (s) => selectors[s] ? [].concat(selectors[s]) : [], getAttribute: (s) => attrs[s] ?? null,
  closest: (s) => selectors['closest:' + s] || null, matches: () => false });

test('strict Italian numbers and explicit EUR reject ambiguous and foreign values', () => {
  assert.equal(parseItalianNumber('1.234,567890'), 1234.56789);
  assert.equal(parseItalianNumber('1\u202f234,56'), 1234.56);
  for (const v of ['12.34', '1,234.56', '1e3', '', 'NaN']) assert.equal(parseItalianNumber(v), null);
  assert.equal(parseEUR('42,123 €'), 42.123);
  assert.equal(parseEUR('EUR 42,12'), 42.12);
  for (const v of ['42,12 USD', '$42.12', '42,12', 'Synthetic EUR 42,12', '42,12 € USD']) assert.equal(parseEUR(v), null);
  assert.equal(parseHeaderEUR('1234.560000001 EUR'), 1234.560000001);
  assert.equal(parseHeaderEUR('1234.56 USD'), null);
});

test('complete only when all rows have identities, explicit EUR, and reconcile', () => {
  const p = normalizePortfolio({ rows: [row()], totalLabel: '1234.56 EUR', collectedAt: 1 });
  assert.equal(p.portfolioComplete, true); assert.equal(p.cashEUR, null);
  assert.equal(p.positions[0].type, null); assert.equal(p.positions[0].assetType, null);
  assert.equal(p.positions[0].costBasisKnown, false); assert.equal(p.positions[0].unitCostBasisEUR, null);
  assert.equal(normalizePortfolio({ rows: [row()], totalLabel: '1234.58 EUR' }).portfolioComplete, true);
  assert.equal(normalizePortfolio({ rows: [row()], totalLabel: '1234.59 EUR' }).portfolioComplete, false);
  assert.equal(normalizePortfolio({ rows: [row({ parentValue: 'OTHER-' + id })], totalLabel: '1234.56 EUR' }).portfolioComplete, false);
  assert.equal(normalizePortfolio({ rows: [row(), row()], totalLabel: '2469.12 EUR' }).portfolioComplete, false);
  assert.equal(normalizePortfolio({ rows: [row({ valueText: '1.234,56 USD' })], totalLabel: '1234.56 EUR' }).portfolioComplete, false);
  assert.equal(normalizePortfolio({ rows: [row({ valueText: '0,00 €' })], totalLabel: '0 EUR' }).portfolioComplete, false);
});

test('browser adapter selects holding subtitle, never currency text in its name', () => {
  const parent = node('', {}, { 'data-value': id + '-synthetic' });
  const item = node('', { '[data-isin]': node('', {}, { 'data-isin': id }), 'closest:[data-value]': parent,
    '.list-item__title': node('Synthetic USD fund'), '.list-item__subtitle': node('1.234,56 €') });
  const header = node('', { '[aria-label]': [node('', {}, { 'aria-label': '1234.56 EUR' }), node('', {}, { 'aria-label': 'Performance down 2.00 %' })] });
  const view = node('', { '.portfolioPositionListItem': [item], '.portfolioHeader__valueSection': header });
  const p = extractPortfolioDOM(node('', { '.brokeragePortfolioView': view }));
  assert.equal(p.portfolioComplete, true); assert.equal(p.positions[0].marketValueEUR, 1234.56);
  assert.equal(extractPortfolioDOM(node()).portfolioComplete, false);
});

test('detail uniquely joins name and keeps average purchase distinct from tax basis', () => {
  const holdings = normalizePortfolio({ rows: [row()], totalLabel: '1234.56 EUR' }).positions;
  const d = normalizePositionDetail({ name: 'Synthetic USD fund', totalText: '1.234,56 €', quantityText: '12,345678', averageText: '90,123 €' }, holdings);
  assert.equal(d.status, 'matched'); assert.equal(d.quantity, 12.345678); assert.equal(d.avgPurchaseUIEUR, 90.123);
  const enriched = enrichPositionFromDetail(holdings, d);
  assert.equal(enriched[0].unitCostBasisEUR, null); assert.equal(enriched[0].costBasisKnown, false); assert.equal(holdings[0].quantity, null);
  assert.equal(normalizePositionDetail({ name: 'Synthetic USD fund', totalText: '1.234,56 €', quantityText: '1', averageText: '1 €' }, [...holdings, { ...holdings[0], id: 'ZZ0000000001' }]).status, 'unavailable');
});

test('detail DOM adapter extracts only the three labelled rows', () => {
  const title = (label, value) => node(label, { 'closest:.list-row': node('', { '.list-row__trailing': node(value) }) });
  const root = node('', { '.portfolioPositionDetailPanel__subtitle': [node('Synthetic USD fund')],
    '.list-row__title': [title('Totale', '1.234,56 €'), title('Azioni', '12,345678'), title('Acquisto medio', '90,123 €')] });
  const holdings = normalizePortfolio({ rows: [row()], totalLabel: '1234.56 EUR' }).positions;
  const d = extractPositionDetailDOM(root, holdings);
  assert.equal(d.status, 'matched'); assert.equal(d.avgPurchaseUIEUR, 90.123); assert.equal(d.unitCostBasisEUR, null);
});
