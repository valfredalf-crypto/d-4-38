export const MAX_SNAPSHOT_BYTES = 500000;
export const MAX_PUSH_BYTES = 3000;
export const SNAPSHOT_KIND = 'tr-portfolio-snapshot-v1';

export function validateSnapshot(value, now=Date.now()) {
  if (!value || value.schemaVersion!==1 || typeof value.id!=='string' || !/^[a-zA-Z0-9._:-]{1,100}$/.test(value.id)) throw new Error('Formato snapshot non riconosciuto');
  if (!Number.isFinite(value.generatedAt) || value.generatedAt>now+120000 || value.generatedAt<1e12) throw new Error('Data snapshot non valida');
  if (!value.source || !['trade-republic-session','trade-republic-export'].includes(value.source.kind)) throw new Error('Fonte del portafoglio non riconosciuta');
  if (!Number.isFinite(value.source.collectedAt) || value.source.collectedAt<1e12 || value.source.collectedAt>value.generatedAt+120000) throw new Error('Data di acquisizione non valida');
  if (!Array.isArray(value.positions) || value.positions.length>500 || !Array.isArray(value.rankings || []) || (value.rankings || []).length>75) throw new Error('Dimensione snapshot non valida');
  const seen=new Set();
  for (const p of value.positions) {
    if (!p || typeof p.id!=='string' || !/^[A-Z0-9._:-]{2,40}$/i.test(p.id) || seen.has(p.id)) throw new Error('Posizione duplicata o non valida');
    seen.add(p.id);
    for (const k of ['quantity','marketValueEUR','unitCostBasisEUR','priceEUR']) if (p[k]!==null && p[k]!==undefined && (!Number.isFinite(p[k]) || p[k]<0)) throw new Error('Importo posizione non valido');
    if (p.costBasisKnown===true && (!Number.isFinite(p.unitCostBasisEUR) || !Number.isFinite(p.quantity) || p.quantity<=0)) throw new Error('Costo fiscale dichiarato senza quantità e base verificabili');
  }
  if (value.cashEUR!==null && value.cashEUR!==undefined && !Number.isFinite(value.cashEUR)) throw new Error('Liquidità non valida');
  if (new TextEncoder().encode(JSON.stringify(value)).length>MAX_SNAPSHOT_BYTES) throw new Error('Snapshot troppo grande');
  return value;
}
export function snapshotState(s,now=Date.now()) {
  if (!s) return {status:'missing',label:'In attesa del PC',canUseProposals:false};
  const age=Math.max(0,now-Math.min(s.generatedAt,s.source?.collectedAt || 0)), stale=age>15*60000;
  return {status:stale?'stale':'fresh',label:stale?'Dati da aggiornare':'Snapshot recente',ageMs:age,
    canUseProposals:!stale && s.source?.portfolioComplete===true && Number.isFinite(s.cashEUR) && s.cashEUR>=0};
}
export function safeNotification(raw, now=Date.now()) {
  return {title:String(raw?.title || 'TR Segnali').slice(0,120),body:String(raw?.body || '').slice(0,2300),
    tag:typeof raw?.tag==='string'?raw.tag.slice(0,80):null,
    at:Number.isFinite(raw?.at) && raw.at>1e12 && raw.at<=now+120000?raw.at:now};
}
export function fromBase64(s) {
  if (typeof s!=='string' || s.length>12000 || !/^[A-Za-z0-9+/]*={0,2}$/.test(s)) throw new Error('Payload non valido');
  return Uint8Array.from(atob(s),x=>x.charCodeAt(0));
}
export async function decodeGzipJSON(m,kind,maxBytes=MAX_SNAPSHOT_BYTES) {
  if (m?.kind!==kind || m.encoding!=='gzip-base64' || typeof m.sha256!=='string' || !/^[a-f0-9]{64}$/.test(m.sha256)) throw new Error('Messaggio dati non riconosciuto');
  if (typeof DecompressionStream==='undefined') throw new Error('Aggiorna iOS: decompressione dei dati non supportata');
  const compressed=fromBase64(m.data);
  const reader=new Blob([compressed]).stream().pipeThrough(new DecompressionStream('gzip')).getReader();
  const chunks=[];let total=0;
  try { for (;;) { const {value,done}=await reader.read();if(done)break;total+=value.length;if(total>maxBytes)throw new Error('Snapshot oltre il limite');chunks.push(value); } }
  finally { reader.releaseLock(); }
  const bytes=new Uint8Array(total);let at=0;for(const x of chunks){bytes.set(x,at);at+=x.length;}
  const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('');
  if (digest!==m.sha256) throw new Error('Integrità snapshot non verificata');
  return JSON.parse(new TextDecoder().decode(bytes));
}
export async function decodeSnapshotMessage(m,now=Date.now()){
  return validateSnapshot(await decodeGzipJSON(m,SNAPSHOT_KIND),now);
}

export function reviewSourceLinks(element) {
  const text = element.textContent;
  const matches = [...text.matchAll(/https:\/\/[^\s<>"']+/g)];
  if (!matches.length) return;
  const fragment = element.ownerDocument.createDocumentFragment();
  let cursor = 0;
  for (const match of matches) {
    let url;
    try { url = new URL(match[0]); } catch { continue; }
    if (url.protocol !== 'https:' || url.username || url.password) continue;
    fragment.append(text.slice(cursor, match.index));
    const link = element.ownerDocument.createElement('a');
    link.href = url.href;
    link.textContent = url.hostname;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    fragment.append(link);
    cursor = match.index + match[0].length;
  }
  fragment.append(text.slice(cursor));
  element.replaceChildren(fragment);
}
