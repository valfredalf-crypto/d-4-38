import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
const src = fs.readFileSync(process.argv[2]||new URL('../content.js', import.meta.url),'utf8');
const read=(a,b)=>{const i=src.indexOf(a),j=src.indexOf(b,i);assert.ok(i>=0&&j>i,a);return src.slice(i,j);};
const idA='IE0000000001',idB='IE0000000002', now=1796825000000;
function fixture(){
 const pendingTimers=[], wsFrames=[], quoteCache=new Map(),ast={props:{rows:[{isin:idA},{isin:idB}],screener:{name:'ETF selezione 2'}}};
 const box={Date:{now:()=>box.now},now,document:{hidden:false,querySelectorAll:()=>[],addEventListener(){}},window:{addEventListener(){}},
  ws:{readyState:1,send:f=>wsFrames.push(f)},nid:60,tkEx:new Map(),state:new Map([[ast,{key:'pgLiveMargin'}]]),ast,isSelEtf:()=>true,isSelStockAst:()=>false,selVar:()=>2,baseRows:a=>a.props.rows,
  marketOpen:()=>true,PG_EXECUTABLE_MAX_AGE:120000,pgSelectedH:()=>1,pgSortMetric:'net',pgSortKey:'pg1y',pgExecutableQuotes:quoteCache,
  setTimeout:(f,n)=>{pendingTimers.push(f);return 123},requestPerfPaint:()=>{},perfDirty:false};
 const quote=(id,t,net,prob)=>quoteCache.set(id,{quoteAt:t,ok:true,score:net,prob,exchange:'TIB',retrievedAt:t});
 box.pgLiveScenario=(r,h,t)=>{const q=quoteCache.get(r.isin);return q&&q.quoteAt+120000>=t?{available:true,meanNetEUR:q.score,probabilityProfitPct:q.prob,quote:q}:{available:false,quote:{ok:false}}};
 box.pgCaptureExecutable=async(id,ticker)=>{quote(id,box.now,ticker.bid.price,ticker.ask.price);box.pgQueueRanks();};
 const c=vm.createContext(box);
 vm.runInContext(read('  const RIA_OBSERVED = ', '  const RIA_H = ')+ 'const riaH=60;\n'+read('  function cmp(a, b, dir)','  const total =')+read('  // Streams belong only','  function attachListener(s)'),c);
 c.applyView=(a)=>{const z=c.pgRankLive(a.props.rows,-1,c.pgSortMetric,c.now);a.props.rows=z.rows;c.record(a,z);};
 vm.runInContext('this.record=(a,z)=>{pgRankExpiry.set(a,z.nextExpiry); pgRankStats.set(a,{available:z.available});};',c);
 return {c,ast,quote,pendingTimers,wsFrames,quoteCache};
}
test('real A and delta tick invert two ISIN rankings, batch once, expire stale quotes',async()=>{
 const {c,ast,wsFrames,pendingTimers}=fixture(); c.pgSyncStreams(now);
 assert.equal(wsFrames.length,2);
 const a={bid:{price:10},ask:{price:20}},b={bid:{price:11},ask:{price:19}},aa=JSON.stringify(a);
 assert.equal(c.pgStreamMessage(c.ws,60,'A',aa),true);
 assert.equal(c.pgStreamMessage(c.ws,61,'A',JSON.stringify(b)),true);
 await new Promise(setImmediate);
 assert.equal(pendingTimers.length,1);pendingTimers.shift()();
 assert.deepEqual(Array.from(ast.props.rows,r=>r.isin),[idB,idA]);
 const pos=aa.indexOf('10');
 const delta='='+pos+'\t-2\t+12\t='+(aa.length-pos-2);
 c.now+=1000;c.pgStreamMessage(c.ws,60,'D',delta);
 await new Promise(setImmediate);pendingTimers.shift()();
 assert.deepEqual(Array.from(ast.props.rows,r=>r.isin),[idA,idB]);
 c.pgSortMetric='probability';c.applyView(ast);assert.deepEqual(Array.from(ast.props.rows,r=>r.isin),[idA,idB]);
 c.pgStreamMessage(c.ws,61,'A',JSON.stringify({bid:{price:8},ask:{price:40}}));await new Promise(setImmediate);pendingTimers.shift()();
 assert.deepEqual(Array.from(ast.props.rows,r=>r.isin),[idB,idA]);
 c.now+=120001;c.pgSyncStreams(c.now);pendingTimers.shift()();assert.equal(c.window.__trsortLiveRanking().views[0].available,0);
 assert.deepEqual(Array.from(ast.props.rows,r=>r.isin),[idA,idB]);
});
test('ties use unrounded other metric then ISIN, unavailable always last',()=>{
 const {c,quote}=fixture();quote(idA,now,1.005,60);quote(idB,now,1.006,55);
 const rows=[{isin:idB},{isin:'IE0000000000'},{isin:idA}];
 assert.deepEqual(Array.from(c.pgRankLive(rows,-1,'net',now).rows,r=>r.isin),[idB,idA,'IE0000000000']);
 assert.deepEqual(Array.from(c.pgRankLive(rows,-1,'probability',now).rows,r=>r.isin),[idA,idB,'IE0000000000']);
 quote(idB,now,1.005,60);assert.deepEqual(Array.from(c.pgRankLive(rows,-1,'net',now).rows,r=>r.isin),[idA,idB,'IE0000000000']);
});
test('bad delta and rate limit unsubscribe only the stream, pause new subscriptions',()=>{
 const {c,wsFrames}=fixture();c.pgSyncStreams(now);c.pgStreamMessage(c.ws,60,'D','=1000');
 assert.equal(wsFrames.at(-1),'unsub 60');c.pgStreamMessage(c.ws,61,'E','429 too many subscriptions');
 assert.equal(wsFrames.at(-1),'unsub 61');c.now+=1000;c.pgSyncStreams(c.now);assert.equal(c.window.__trsortLiveRanking().subscriptions,0);
 assert.equal(c.pgStreamMessage(c.ws,99999,'E','error'),false);
});
test('rotating subscriptions cover non-visible candidates, stop at page hide',()=>{
 const {c,ast,wsFrames}=fixture();ast.props.rows=Array.from({length:36},(_,i)=>({isin:'IE'+String(i).padStart(10,'0')}));
 c.pgSyncStreams(now);assert.equal(wsFrames.length,4);c.now+=1000;c.pgSyncStreams(c.now);assert.equal(wsFrames.length,8);
 c.now+=15000;c.pgSyncStreams(c.now);assert.ok(wsFrames.some(f=>f.includes('IE0000000012.TIB')));
 c.document.hidden=true;c.now+=1000;c.pgSyncStreams(c.now);assert.equal(c.window.__trsortLiveRanking().subscriptions,0);
});
test('Trade Republic delta additions preserve percent-escaped plus and decode form-space',()=>{
 const {c}=fixture();
 assert.equal(c.pgDecodeTick('AB','D','=1\t+C%2BD+E\t=1'),'AC+D EB');
 assert.throws(()=>c.pgDecodeTick('AB','D','=3'),/fuori intervallo/);
});
test('Stock Selection 2 maintains quotes while sorted by another indicator, with bounded streams and expiry without a new tick',()=>{
 const {c,ast,pendingTimers,wsFrames}=fixture(), liveRows=Array.from({length:45},(_,i)=>'DE'+String(200+i).padStart(10,'0'));
 let visible=true,paint=0,ranks=0;
 const cell=id=>({getClientRects:()=>[{}],closest:()=>({getAttribute:()=>id})});
 ast.props.rows=liveRows.map(isin=>({isin})); ast._dt={subTree:{el:{nodeType:1,getClientRects:()=>visible?[{}]:[],querySelectorAll:()=>liveRows.map(cell)}}};
 c.isSelStockAst=()=>true;c.isSelEtf=()=>false;c.requestPerfPaint=()=>paint++;c.applyView=()=>ranks++;
 c.state.set(ast,{key:'pgP101y'});
 for(let i=0;i<8;i++){c.now=now+i*800;c.pgSyncStreams(c.now);}
 assert.equal(c.window.__trsortLiveRanking().subscriptions,24);assert.equal(wsFrames.filter(x=>x.startsWith('sub ')).length,24);
 c.pgQueueRanks();pendingTimers.shift()();assert.equal(ranks,0);assert.equal(paint,1);
 c.state.set(ast,{key:'pglPrice1w'});
 c.clearTimeout=()=>{}; c.trackObservedExpiry(c.now+60000);
 c.now+=60000;pendingTimers.shift()();pendingTimers.shift()();assert.equal(ranks,1);assert.equal(paint,2);
 visible=false;c.now+=1000;c.pgSyncStreams(c.now);assert.equal(c.window.__trsortLiveRanking().subscriptions,0);
});
