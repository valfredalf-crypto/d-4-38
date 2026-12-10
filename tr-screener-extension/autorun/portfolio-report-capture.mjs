import fs from 'node:fs/promises';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {validateSnapshot} from './mobile/segnali/mobile/snapshot.mjs';
import {currentPortfolioCash} from './mobile/segnali/portfolio-cash.mjs';

const euro = new Intl.NumberFormat('it-IT', {style:'currency', currency:'EUR'});
const rome = new Intl.DateTimeFormat('it-IT', {timeZone:'Europe/Rome', dateStyle:'short', timeStyle:'medium'});
const cents = value => Number.isFinite(value) ? Math.round(value * 100) : null;
const sameId = (row, key) => typeof row?.[key] === 'string' && row[key].length > 0;
const complete = meta => meta?.portfolioComplete === true || meta?.portfolioWidgetComplete === true;
// A visible portfolio panel can briefly expose instrument names before prices load.
// Treat that state as an incomplete capture, rather than a portfolio worth zero.
function assertUsablePositions(record) {
  if (!record) return;
  if (!Array.isArray(record.positions)) throw Error('Revisione sospesa: posizioni del portafoglio non verificabili.');
  if (record.positions.length === 0) {
    if (record.source?.portfolioComplete !== true)
      throw Error('Revisione sospesa: portafoglio vuoto senza conferma completa della fonte.');
    return;
  }
  if (record.positions.some(p => !p || !Number.isFinite(p.marketValueEUR) || p.marketValueEUR <= 0 ||
      (p.quantity !== null && p.quantity !== undefined && (!Number.isFinite(p.quantity) || p.quantity <= 0))))
    throw Error('Revisione sospesa: una posizione visibile ha valore o quantità non verificabili.');
}

function holdingsMatch(left, leftId, right, rightId) {
  if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
  const indexed = new Map(right.map(row => [row?.[rightId], cents(row?.marketValueEUR)]));
  const seen = new Set();
  return indexed.size === right.length && left.every(row => {
    if (!sameId(row, leftId) || seen.has(row[leftId])) return false;
    seen.add(row[leftId]);
    return Number.isFinite(row.marketValueEUR) && indexed.get(row[leftId]) === cents(row.marketValueEUR);
  });
}

function sourceMatchesSnapshot(source, snapshot, now) {
  if (!snapshot || source?.source?.kind !== snapshot.source.kind ||
      source.source.collectedAt !== snapshot.source.collectedAt ||
      !complete(source.source) || !complete(snapshot.source) ||
      cents(currentPortfolioCash(source, now).cashEUR) !== cents(snapshot.cashEUR) ||
      !holdingsMatch(source.positions, 'id', snapshot.positions, 'id')) return false;
  const positions = new Map(snapshot.positions.map(p => [p.id, p]));
  return source.positions.every(p => {
    const saved = positions.get(p.id);
    return (p.quantity ?? null) === (saved.quantity ?? null) &&
      (p.unitCostBasisEUR ?? null) === (saved.unitCostBasisEUR ?? null) &&
      (p.costBasisKnown === true) === (saved.costBasisKnown === true);
  });
}

async function readRecord(file) {
  try { return JSON.parse(await fs.readFile(file,'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

// The snapshot writer and raw capture writer commit independently. Freeze matching
// records before market I/O. A newer complete snapshot can stand on its own.
export async function readReviewCapture(directory, clock=Date.now) {
  const root = path.join(directory,'mobile','private');
  for (let attempt=0; attempt<3; attempt++) {
    const [source, snapshot] = await Promise.all(['portfolio-source.json','portfolio-snapshot.json'].map(f=>readRecord(path.join(root,f))));
    const now = clock();
    if (!source && !snapshot) return {source:null, snapshot:null};
    if (snapshot) { validateSnapshot(snapshot,now); assertUsablePositions(snapshot); }
    if (sourceMatchesSnapshot(source,snapshot,now)) { assertUsablePositions(source); return {source,snapshot}; }
    if (attempt < 2) { await delay(350); continue; }
    if (snapshot && complete(snapshot.source) && snapshot.source.collectedAt <= now &&
        now - snapshot.source.collectedAt <= 900000 &&
        (!source || (Number.isSafeInteger(source.source?.collectedAt) && snapshot.source.collectedAt > source.source.collectedAt))) {
      // Do not carry raw candidates, costs, or account context over from another capture.
      const limit = snapshot.reallocation?.constraints?.maxPositionWeightPct;
      return {snapshot,source:{source:{...snapshot.source}, positions:snapshot.positions.map(p=>({...p,type:p.assetType})),
        cashEUR:snapshot.cashEUR, constraints:Number.isFinite(limit)?{maxPositionWeight:limit/100}:{}}};
    }
    throw Error('Revisione sospesa: acquisizioni del portafoglio non riconciliate.');
  }
}

export function reviewMatchesSnapshot(review,snapshot) {
  if (!snapshot) return false;
  if (!Array.isArray(review.positions)) return false;
  return review.sourceAt === snapshot.source.collectedAt &&
    (!review.captureId || review.captureId === snapshot.id) &&
    (!Object.hasOwn(review,'cashEUR') || cents(review.cashEUR) === cents(snapshot.cashEUR)) &&
    holdingsMatch(review.positions,'isin',snapshot.positions,'id');
}

// A legacy TXT can hash correctly while describing another portfolio. Verify the
// bounded holdings block independently; names and archived comparisons may repeat below.
export function assertReportHoldings(review, text) {
  if (!Array.isArray(review.positions)) return; // Pre-holdings archival format.
  const body = text.toString('utf8').replace(/\r\n/g,'\n');
  if (body.includes('\nSnapshot del portafoglio indisponibile per questa revisione.')) {
    if (review.positions.length) throw Error('Rapporto senza posizioni presenti nella revisione');
    return;
  }
  const lines=body.split('\n'), start=lines.findIndex(line=>line.startsWith('Posizioni osservate il '));
  const end=lines.indexOf('Alternative finanziate dalla vendita',start+1);
  if (start<0 || end<start || !Number.isSafeInteger(review.sourceAt) ||
      !lines[start].startsWith('Posizioni osservate il '+rome.format(review.sourceAt)+' (Roma) · ')) {
    throw Error('Data delle posizioni diversa fra testo e revisione');
  }
  const observed=lines.slice(start+2,end).filter(Boolean);
  if (observed.length!==review.positions.length) throw Error('Numero di posizioni diverso fra testo e revisione');
  const expected=new Map(review.positions.map(p=>[p.isin,euro.format(p.marketValueEUR)]));
  for (const line of observed) {
    const match=/\(([^()]+)\) · ([^\n]+)$/.exec(line);
    if (!match || expected.get(match[1])!==match[2]) throw Error('Posizione o importo diversi fra testo e revisione');
    expected.delete(match[1]);
  }
  const total=review.positions.reduce((sum,p)=>sum+cents(p.marketValueEUR),0)/100;
  const head='Totale delle '+observed.length+' posizioni osservate '+euro.format(total)+', liquidità ';
  if (!lines[start+1]?.startsWith(head) || (Object.hasOwn(review,'cashEUR') &&
      lines[start+1]!==head+(Number.isFinite(review.cashEUR)?euro.format(review.cashEUR):'n.d.')+'.')) {
    throw Error('Totale o liquidità diversi fra testo e revisione');
  }
}
