import {validateSnapshot,fromBase64} from './snapshot.mjs';

export const REPORT_TRANSFER_KIND='tr-private-report-part-v1';
export const MAX_REPORT_BUNDLE_BYTES=1200000;
const encoder=new TextEncoder();
const hash=async bytes=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('');
const stamp=v=>Number.isSafeInteger(v)&&v>=1e12;
export async function validateReportBundle(bundle,now=Date.now()){
  const r=bundle?.report;
  if(bundle?.schema!==1||bundle.kind!=='tr-portfolio-report-bundle-v1'||!r||!stamp(r.asOf)||r.asOf>now+120000||
    !stamp(r.slotAt)||r.slotAt%1800000!==0||r.asOf<r.slotAt||r.asOf>=r.slotAt+1800000||
    typeof r.text!=='string'||!r.text.startsWith('TR Segnali · Revisione del portafoglio')||
    !Number.isSafeInteger(r.bytes)||!/^[a-f0-9]{64}$/.test(r.sha256||''))throw Error('Rapporto completo non valido');
  const bytes=encoder.encode(r.text);
  if(bytes.length!==r.bytes||bytes.length>700000||await hash(bytes)!==r.sha256)throw Error('Integrità del rapporto non verificata');
  if(encoder.encode(JSON.stringify(bundle)).length>MAX_REPORT_BUNDLE_BYTES)throw Error('Rapporto oltre il limite');
  for(const key of ['snapshot','archivedSnapshot']){
    const snapshot=bundle[key];if(!snapshot)continue;
    validateSnapshot(snapshot,now);
    if(snapshot.generatedAt>r.asOf+120000)throw Error('Snapshot successivo alla revisione');
    if(key==='snapshot'&&r.asOf-snapshot.source.collectedAt>900000)throw Error('Fonte corrente scaduta');
    if(key==='archivedSnapshot'&&r.asOf-snapshot.source.collectedAt>7*86400000)throw Error('Archivio oltre sette giorni');
  }
  return bundle;
}
export function checkReportPart(m,now=Date.now()){
  if(m?.kind!==REPORT_TRANSFER_KIND||!/^[a-f0-9]{64}$/.test(m.sha256||'')||
    !stamp(m.at)||m.at>now+120000||now-m.at>86400000||!stamp(m.reportAt)||m.reportAt>m.at+120000||
    !Number.isInteger(m.count)||m.count<1||m.count>400||!Number.isInteger(m.index)||m.index<0||m.index>=m.count||
    typeof m.data!=='string'||!m.data.length||m.data.length>3600||m.data.length%4||!/^[A-Za-z0-9+/]+={0,2}$/.test(m.data))
    throw Error('Parte del rapporto non valida o scaduta');
}
export async function restoreReport(m,parts){
  if(!Array.isArray(parts)||parts.length!==m.count||parts.some(x=>!x))throw Error('Rapporto incompleto');
  const chunks=parts.map(fromBase64);
  if(chunks.reduce((sum,c)=>sum+c.length,0)>MAX_REPORT_BUNDLE_BYTES)throw Error('Archivio del rapporto troppo grande');
  const reader=new Blob(chunks).stream().pipeThrough(new DecompressionStream('gzip')).getReader();
  const decoded=[];let size=0;
  try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>MAX_REPORT_BUNDLE_BYTES)throw Error('Rapporto espanso oltre il limite');decoded.push(value);}}
  finally{await reader.cancel().catch(()=>{});}
  const raw=new Uint8Array(await new Blob(decoded).arrayBuffer());
  if(await hash(raw)!==m.sha256)throw Error('Integrità del trasferimento non verificata');
  const bundle=await validateReportBundle(JSON.parse(new TextDecoder().decode(raw)));
  if(bundle.report.asOf!==m.reportAt)throw Error('Identità del rapporto non verificata');
  return bundle;
}
