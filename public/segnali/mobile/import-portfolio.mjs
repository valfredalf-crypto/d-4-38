import {MAX_SNAPSHOT_BYTES,validateSnapshot} from './snapshot.mjs';
import {saveSnapshotResult} from './storage.mjs?v=storage-import3';

export async function persistPortfolio(input,signal){
  if(input instanceof Blob && input.size>MAX_SNAPSHOT_BYTES)throw Error('Il limite per il portafoglio è 500 KB.');
  let text=(typeof input==='string'?input:await input.text()).trim();
  if(!text)throw Error('Il testo è vuoto. Copia l’intero contenuto del file JSON.');
  if(new Blob([text]).size>MAX_SNAPSHOT_BYTES)throw Error('Il limite per il portafoglio è 500 KB.');
  const fenced=/^\x60{3}(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n\x60{3}$/i.exec(text);
  if(fenced)text=fenced[1].trim();
  if(/^(?:<|https?:\/\/)/i.test(text))throw Error('Hai scelto una pagina o un link. Scarica il file JSON da Drive oppure incolla il suo contenuto.');
  let value;
  try{value=JSON.parse(text);}catch{throw Error('JSON illeggibile. Copia tutto il testo dalla prima parentesi { all’ultima }.');}
  const incoming=validateSnapshot(value);
  return saveSnapshotResult(incoming,{signal});
}
