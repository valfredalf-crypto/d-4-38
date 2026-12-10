import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import model from '../algsto/algsto-model.cjs';

const content=readFileSync(new URL('../content.js', import.meta.url),'utf8');
const section=(start,end)=>content.slice(content.indexOf(start),content.indexOf(end,content.indexOf(start)));
const native=section('  function algBars(response','  const ALG_LEGACY_BOARD_PATHS=');
const isin='IE00B4L5Y983', exchange='TIB', row={isin,kind:'etf'};
const periods=[['1w'],['3m'],['6m'],['1y']];
const home={exchangeId:exchange,currencyId:'EUR'};
// Actual close values of 128 consecutive weekly bars from Trade Republic
// aggregateHistoryLight IE00B4L5Y983.TIB 5y. ISO week boundaries are UTC.
// The separate venue/currency evidence in this fixture is supplied explicitly.
const tape='19905/95.314 19912/95.978 19919/94.204 19926/93.836 19933/91.376 19940/91.228 19947/93.976 19954/94.426 19961/95.748 19968/91.584 19975/94.884 19982/95.388 19989/96.344 19996/97.678 20003/98.958 20010/100.13 20017/99.356 20024/98.006 20031/102.355 20038/102.17 20045/105.05 20052/104.595 20059/106.0 20066/105.485 20073/103.675 20080/104.635 20087/105.045 20094/104.17 20101/106.605 20108/106.875 20115/107.085 20122/107.675 20129/107.97 20136/106.65 20143/106.265 20150/100.285 20157/97.952 20164/99.426 20171/97.122 20178/87.23 20185/89.42 20192/89.218 20199/92.988 20206/95.938 20213/96.296 20220/100.805 20227/97.712 20234/99.244 20241/100.49 20248/98.726 20255/98.64 20262/100.21 20269/100.48 20276/101.205 20283/102.375 20290/103.005 20297/101.575 20304/104.085 20311/104.49 20318/104.895 20325/104.735 20332/104.965 20339/106.29 20346/107.065 20353/107.255 20360/108.45 20367/106.105 20374/108.395 20381/110.31 20388/111.75 20395/110.2 20402/109.905 20409/108.41 20416/111.33 20423/111.695 20430/110.48 20437/110.84 20444/111.34 20451/111.68 20458/114.215 20465/114.49 20472/112.085 20479/112.055 20486/112.905 20493/111.8 20500/113.87 20507/113.345 20514/111.745 20521/111.625 20528/108.345 20535/106.875 20542/110.525 20549/112.555 20556/116.58 20563/116.76 20570/117.61 20577/119.35 20584/120.495 20591/122.315 20598/123.3 20605/121.19 20612/122.76 20619/124.5 20626/123.505 20633/125.72 20640/126.63 20647/124.635 20654/124.82 20661/124.85 20668/128.55 20675/128.97 20682/126.375 20689/127.575 20696/127.565 20703/126.505 20710/127.055 20717/129.325 20724/130.22 20731/131.735 20738/129.555 20745/129.535 20752/129.44 20759/126.595 20766/130.59 20773/121.115 20780/127.08 20787/128.96 20794/128.105000';
const bars=tape.split(' ').map(value=>{const [time,close]=value.split('/');return {time:Number(time)*86400000,close};});
function make(){
 const fits=new Map(),feed={revision:0},storage=[],scheduled=[],hooks={};
 const active={byId:new Map([[isin,row]]),pageRows:[]};
 const context={ALGSTO_ENGINE:model,ALG_PERIODS:periods,algActive:active,algKind:v=>v,algIsin:id=>/^[A-Z]{2}[A-Z0-9]{9}\d$/.test(id),
   algFits:fits,algFeed:feed,algDB:async()=>null,algStore:async()=>storage.at(-1),algScheduleRanking:()=>scheduled.push(feed.revision),
   addEventListener:(name,cb)=>hooks[name]=cb,observedPayloadMatches:(id,ex,r)=>!!r&&r.exchangeId===ex&&(!r.isin||r.isin===id),
   cryptoResponseExchange:(r,ex)=>!r.exchangeId||r.exchangeId===ex,cryptoCurrencyEvidence:entries=>{const units=new Set(entries.map(([,v])=>v?.currencyId).filter(Boolean));return {currency:units.size===1?[...units][0]:null};},
   algExcluded:()=>false,document:{hidden:false},observedHome:()=>home,pgDecodeTick:(_prev,code,value)=>code==='A'?value:null,
   q:()=>{throw Error('passive source must not fetch charts');},setTimeout,Date,Map,Set,WeakMap};
 const api=runInNewContext(native+
   '\n({algNativeBarsFit,algMergeFitRecord,algChartSubscription,algChartDelivery,algAdoptFit})',context);
 return {api,storage,scheduled,fits,feed,active,hooks};
}
function at(count){return bars[count-1].time+86400000;}
function response(count){return {isin,exchangeId:exchange,currencyId:'EUR',aggregates:bars.slice(0,count)};}

test('a newly closed archived TR bar updates the real fitted distribution and net estimate, incomplete last bar is excluded',()=>{
 const {api,fits,scheduled}=make(), n=bars.length;
 api.algNativeBarsFit(row,'5y',exchange,response(n-1),home,at(n-1));const prev=fits.get(isin).fits['1w'];
 api.algNativeBarsFit(row,'5y',exchange,response(n),home,at(n));const current=fits.get(isin).fits['1w'];
 assert.equal(current.referenceCloseEUR,Number(bars[n-2].close));assert.equal(current.historyAt,bars[n-1].time);
 assert.notEqual(prev.referenceCloseEUR,current.referenceCloseEUR);assert.notDeepEqual(prev.factors,current.factors);
 const options={capital:5000,assetType:'etf',spreadBps:20};
 assert.notEqual(model.priceAtClose(prev,{...options,asOf:prev.fitAt}).meanNetPriceOnlyEUR,model.priceAtClose(current,{...options,asOf:current.fitAt}).meanNetPriceOnlyEUR);
 const incomplete=response(n);incomplete.aggregates=incomplete.aggregates.map((b,i)=>i===n-1?{...b,close:'100000'}:b);
 api.algNativeBarsFit(row,'5y',exchange,incomplete,home,at(n));assert.equal(fits.get(isin).fits['1w'],current);
 assert.equal(scheduled.length,2);
});
test('a partial older writer cannot downgrade a horizon, lose other horizons, or mix identities',async()=>{
 const {api,fits,storage,hooks,scheduled}=make(),n=bars.length;
 api.algNativeBarsFit(row,'5y',exchange,response(n-1),home,at(n-1));const old=fits.get(isin);
 api.algNativeBarsFit(row,'5y',exchange,response(n),home,at(n));const newer=fits.get(isin);
 const partial={...newer,fits:{'1w':newer.fits['1w']}}, merged=api.algMergeFitRecord(isin,old,partial);
 assert.equal(merged.fits['1w'],newer.fits['1w']);assert.equal(merged.fits['3m'],old.fits['3m']);
 assert.equal(api.algMergeFitRecord(isin,newer,old),newer);
 assert.equal(api.algMergeFitRecord('DE0007164600',undefined,partial),undefined);
 assert.equal(api.algMergeFitRecord(isin,newer,{...newer,kind:'stock'}),newer);
 const other=make();other.api.algAdoptFit(isin,old);other.storage.push(newer);
 await other.hooks.storage({key:'trsort.algsto.native-updated',newValue:JSON.stringify([isin,at(n)])});
 assert.equal(other.fits.get(isin).fits['1w'].historyAt,newer.fits['1w'].historyAt);assert.equal(other.scheduled.length,2);
 const corrected={...newer.fits['1w'],fitAt:newer.fits['1w'].fitAt+1,referenceCloseEUR:newer.fits['1w'].referenceCloseEUR+0.01};
 assert.equal(api.algMergeFitRecord(isin,newer,{...newer,fits:{'1w':corrected}}).fits['1w'],corrected);
 assert.equal(api.algMergeFitRecord(isin,newer,{...newer,fits:{'1w':{...newer.fits['1w'],fitAt:corrected.fitAt}}}),newer);
 assert.equal(scheduled.length,2);
});
test('an already in-flight off-screen chart fits the active universe and rejects other sockets, identities, foreign venues and currencies',async()=>{
 const {api,fits,active}=make(),sock={},n=bars.length,request={type:'aggregateHistoryLight',range:'5y',id:isin+'.'+exchange};
 assert.equal(active.pageRows.length,0);api.algChartSubscription(sock,'sub 12 '+JSON.stringify(request));
 const data=response(n);
 for(const invalid of [{...data,isin:'DE0007164600'},{...data,currencyId:'USD'},{...data,exchangeId:'XETR'}]){
   api.algChartDelivery(sock,12,'A',JSON.stringify(invalid));await new Promise(r=>setTimeout(r,25));assert.equal(fits.size,0);
 }
 api.algChartDelivery({},12,'A',JSON.stringify(data));await new Promise(r=>setTimeout(r,25));assert.equal(fits.size,0);
 api.algChartDelivery(sock,12,'A',JSON.stringify(data));await new Promise(r=>setTimeout(r,50));
 assert.equal(fits.get(isin).fits['1w'].referenceCloseEUR,Number(bars[n-2].close));
});
