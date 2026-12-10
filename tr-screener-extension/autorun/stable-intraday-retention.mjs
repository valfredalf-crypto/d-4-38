/** Archive genuine native OHLC observations. This is NOT a stability approval. */
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {gzipSync} from 'node:zlib';
import {acquireCaptureLock} from './mobile/segnali/mobile-sync.mjs';

const KEEP=48*3600000, validTime=t=>Number.isSafeInteger(t)&&t>0;
const sha=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const positive=x=>Number.isFinite(Number(x))&&Number(x)>0;
export function retainNativeIntraday(previous, capture){
  const {isin,exchange,currency,requestId,identity,chart,receivedAt}=capture||{};
  if(!/^[A-Z]{2}[A-Z0-9]{9}\d$/.test(isin||'')||exchange!=='TIB'||currency!=='EUR'||requestId!==isin+'.'+exchange||!validTime(receivedAt))throw Error('intraday_identity');
  const listings=identity?.listings?.filter(x=>x.slug===exchange&&x.active===true&&x.currencyId===currency)||[];
  if(identity?.isin!==isin||listings.length!==1)throw Error('intraday_listing');
  if((chart?.isin&&chart.isin!==isin)||(chart?.exchangeId&&chart.exchangeId!==exchange)||(chart?.currencyId&&chart.currencyId!==currency))throw Error('intraday_payload_identity');
  const step=chart?.resolution;
  if(![60000,300000,600000].includes(step)||!Array.isArray(chart?.aggregates)||!validTime(chart?.lastAggregateEndTime)||chart.lastAggregateEndTime>receivedAt)throw Error('intraday_cadence');
  const compatible=previous?.schema==='tr-native-intraday-retention-v1'&&previous.isin===isin&&previous.exchange===exchange&&previous.currency===currency&&previous.cadenceMs===step;
  const bars=new Map((compatible?previous.bars:[]).filter(b=>b.endAt>=receivedAt-KEEP&&b.endAt<=receivedAt).map(b=>[b.startAt,b]));
  let priorTime=0,accepted=0,revised=0;
  for(const x of chart.aggregates){
    if(!validTime(x.time)||x.time<=priorTime)throw Error('intraday_duplicate_or_unordered');
    priorTime=x.time;
    if(x.time>receivedAt)throw Error('intraday_future_bar');
    const endAt=x.time+step;
    if(endAt>receivedAt||endAt>chart.lastAggregateEndTime||endAt<receivedAt-KEEP)continue;
    const [open,high,low,close]=[x.open,x.high,x.low,x.close].map(Number);
    if(![open,high,low,close].every(positive)||high<Math.max(open,low,close)||low>Math.min(open,high,close))throw Error('intraday_ohlc');
    const bar={startAt:x.time,endAt,open,high,low,close};
    const old=bars.get(x.time);
    if(old&&JSON.stringify(old)!==JSON.stringify(bar))revised++;
    bars.set(x.time,bar);accepted++;
  }
  if(!accepted)throw Error('intraday_no_completed_bars');
  const rawSha256=sha(chart),identitySha256=sha({isin,listing:listings[0]});
  const priorReceipts=compatible?previous.receipts||[]:[];
  const receipts=[...priorReceipts.filter(r=>r.receivedAt>=receivedAt-KEEP&&r.rawSha256!==rawSha256),{receivedAt,rawSha256,identitySha256,requestId,acceptedBars:accepted,revisedBars:revised,expectedClosingTime:chart.expectedClosingTime??null,lastAggregateEndTime:chart.lastAggregateEndTime}].slice(-128);
  return {schema:'tr-native-intraday-retention-v1',isin,exchange,currency,source:'Trade Republic aggregateHistoryLight 1d',sourceUrl:'wss://api.traderepublic.com/',requestId,cadenceMs:step,receivedAt,retentionHours:48,bars:[...bars.values()].sort((a,b)=>a.startAt-b.startAt),receipts,
    status:'observations_only_not_stability_verified',calendarStatus:'unverified',priceBasisStatus:'provider_ohlc_not_independently_reconciled',
    limitations:['No exchange calendar is inferred from the first observed bar or expectedClosingTime.','Native cadence is preserved; no synthetic five-minute bars.','These archived observations do not make a candidate eligible for purchase.']};
}
export async function saveNativeIntradayCaptures(file,captures,now=Date.now(),{lockWaitMs=2000}={}){
  if(!Number.isFinite(lockWaitMs)||lockWaitMs<0||lockWaitMs>5000)throw Error('intraday_lock_timeout');
  const directory=path.dirname(file),lockName=path.basename(file)+'.write.lock';
  await fs.mkdir(directory,{recursive:true,mode:0o700});
  const deadline=Date.now()+lockWaitMs;
  let release;
  do{
    release=await acquireCaptureLock(directory,Date.now(),lockName);
    if(release)break;
    const remaining=deadline-Date.now();if(remaining<=0)break;
    await new Promise(resolve=>setTimeout(resolve,Math.min(25,remaining)));
  }while(Date.now()<=deadline);
  if(!release)return {status:'archive_busy',captured:0,pendingCaptures:captures.length,rejected:0,retainedInstruments:null};
  try{return await saveNativeIntradayCapturesUnlocked(file,captures,now);}
  finally{await release();}
}
async function saveNativeIntradayCapturesUnlocked(file,captures,now){
  await fs.mkdir(path.dirname(file),{recursive:true,mode:0o700});
  const rawDir=path.join(path.dirname(file),'stable-intraday-raw');
  await fs.mkdir(rawDir,{recursive:true,mode:0o700});
  let old;
  try{old=JSON.parse(await fs.readFile(file,'utf8'));}catch(e){if(e.code!=='ENOENT')throw e;}
  if(old&&old.schema!==1)throw Error('intraday_archive_schema');
  const rows={},errors={};
  for(const [isin,row] of Object.entries(old?.rows||{})){
    if(row.receivedAt>now)continue;
    const bars=(row.bars||[]).filter(b=>b.endAt>=now-KEEP&&b.endAt<=now);
    if(bars.length)rows[isin]={...row,bars};
  }
  for(const capture of captures){
    try{
      if(capture.receivedAt>now)throw Error('intraday_future_capture');
      const row=retainNativeIntraday(rows[capture.isin],capture),receipt=row.receipts.at(-1);
      const rawFile=capture.isin+'-'+capture.receivedAt+'-'+receipt.rawSha256+'.json.gz';
      const rawPath=path.join(rawDir,rawFile),rawTemp=rawPath+'.'+randomUUID()+'.tmp';
      try{await fs.writeFile(rawTemp,gzipSync(JSON.stringify(capture.chart)),{mode:0o600});await fs.rename(rawTemp,rawPath);}
      finally{await fs.rm(rawTemp,{force:true}).catch(()=>{});}
      receipt.rawFile=path.join('stable-intraday-raw',rawFile);rows[capture.isin]=row;
    }
    catch(e){errors[capture.isin||'unknown']=String(e.message).slice(0,100);}
  }
  const record={schema:1,asOf:now,retentionHours:48,status:'observations_only_not_stability_verified',rows,errors};
  const temp=file+'.'+randomUUID()+'.tmp';
  try{await fs.writeFile(temp,JSON.stringify(record),{mode:0o600});await fs.rename(temp,file);}
  finally{await fs.rm(temp,{force:true}).catch(()=>{});}
  for(const name of await fs.readdir(rawDir)){
    const match=/^[A-Z]{2}[A-Z0-9]{9}\d-(\d{13})-[a-f0-9]{64}\.json\.gz$/.exec(name);
    if(match&&Number(match[1])<now-KEEP)await fs.rm(path.join(rawDir,name),{force:true});
  }
  return {retainedInstruments:Object.keys(rows).length,captured:captures.length,rejected:Object.keys(errors).length,status:record.status};
}
