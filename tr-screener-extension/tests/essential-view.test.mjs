import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const file=process.argv[2]||new URL('../content.js', import.meta.url);
const source=fs.readFileSync(file,'utf8');
const part=(a,b)=>{const x=source.indexOf(a),y=source.indexOf(b,x+a.length);assert.ok(x>=0&&y>x);return source.slice(x,y);};
const CORE=['pgLiveMargin','pglPrice1m','pglPrice3m','pglPrice1y','pglPrice3y','pgObservedVol','pgObservedMdd','pgDataQuality'];
const PG=['pg1w','pg1m','pg1y','pg3y','pg5y'];
const FULL=['pg1y','pg3y','pg5y','pgLiveMargin','pg1w','pg1m',...CORE.slice(1)];
function fixture(saved={}){
 const store=new Map(Object.entries(saved)),refreshes=[],states=new Map();
 const cols=[...CORE.map(id=>({id,label:id,no3:true})),...PG.map(id=>({id,label:id})),{id:'m2score',label:'Score',sel:2},{id:'raPma',label:'PMA'},{id:'rz15',label:'Rialzo15',sel:3},{id:'exp3m',label:'Legacy',no2:true},{id:'trend1y',label:'Trend',hide:true}];
 const asts=[{id:'etf2',kind:2,props:{columns:[]}},{id:'ria',kind:3,props:{columns:[]}},{id:'regular',kind:0,props:{columns:[]}}];
 for(const a of asts)states.set(a,{key:a.kind===2?'pg1y':a.kind===3?'rz15':'raPma',dir:-1,filters:{}});
 const ctx={PERF_COLS:cols,PERF_BY_ID:Object.fromEntries(cols.map(p=>[p.id,p])),PG_SORT_KEYS:PG,PG_SORT_STORE:'trsort.pg.h',pgSortKey:saved['trsort.pg.h']||'pg1y',localStorage:{getItem:k=>store.get(k)||null,setItem:(k,v)=>store.set(k,String(v)),removeItem:k=>store.delete(k)},astCache:asts,state:states,colKind:a=>a.kind,refreshProp:(a,key)=>refreshes.push([a.id,key]),findDT:()=>null,save:()=>{},applyView:()=>{},requestPerfPaint:()=>{},perfDirty:false,
 isSelEtf:a=>a.kind===1||a.kind===2,isSelStockAst:()=>false,selVar:a=>a.kind,getState:a=>states.get(a),mark:()=>{},paintPerf:()=>{},refreshCount:()=>{},selBar:()=>{},requestAnimationFrame:f=>f(),document:{querySelectorAll:()=>[]},
 loadSelList:()=>{},restore:a=>a.saved||null,sid:a=>a.id,selKey:()=> 'm2_1y',selH:1,etfHistRun:()=>{}};
 vm.createContext(ctx);
 vm.runInContext(part('  let colVis = {};','  // colonne di Trade Republic con la variazione del giorno:')+part('  function showPgSortColumns() {','  function selTip(')+part('  function selTick() {','  // barra «Rialzi recenti»')+'\nglobalThis.api={colsFor,visibleColFor,notFor,setSel2View,setPgSort,selTick,chiaveOk,view:()=>sel2View,global:()=>colVis};',ctx);
 return{ctx,api:ctx.api,store,asts,states,refreshes,ids:sel=>[...ctx.api.colsFor(sel)].map(p=>p.id)};
}
test('selection2 preset leads with the three adjacent annual net returns',()=>{
 const f=fixture({'trsort.colVis':JSON.stringify({raPma:true,m2score:true,pg1y:false})});
 assert.deepEqual(f.ids(2),FULL);
 assert.ok(!f.api.notFor('name',2));assert.ok(!f.api.notFor('isin',2));assert.ok(!f.api.notFor('price',2));
});
test('local preset and reenabled legacy columns never alter RIA or general choices',()=>{
 const f=fixture({'trsort.colVis':JSON.stringify({rz15:true,raPma:false,trend1y:true})}),ria=f.ids(3),general=f.ids(0),saved=f.store.get('trsort.colVis');
 f.api.setSel2View({visibility:{raPma:true,m2score:true}});
 assert.ok(f.ids(2).includes('raPma'));assert.ok(f.ids(2).includes('m2score'));
 assert.deepEqual(f.ids(3),ria);assert.deepEqual(f.ids(0),general);assert.equal(f.store.get('trsort.colVis'),saved);
 assert.ok(f.refreshes.every(([id])=>id==='etf2'));
});
test('all five standard horizons are optional and selected one remains when others are disabled',()=>{
 const f=fixture();f.api.setSel2View({allHorizons:true});assert.deepEqual(f.ids(2),FULL);
 f.api.setSel2View({visibility:Object.fromEntries(PG.map(id=>[id,false]))});
 assert.deepEqual(f.ids(2),['pg1y',...CORE]);
});
test('new price columns are default visible in normal and selection1 tables and absent from RIA',()=>{
 const f=fixture();for(const id of CORE.filter(x=>x.startsWith('pglPrice'))){assert.ok(f.ids(0).includes(id));assert.ok(f.ids(1).includes(id));assert.ok(!f.ids(3).includes(id));}
});
test('period selector retains horizon key but sorts selection2 on live margin only',()=>{
 const f=fixture();assert.equal(f.api.setPgSort('pg3y'),true);
 assert.equal(f.ctx.pgSortKey,'pg3y');assert.equal(f.store.get('trsort.pg.h'),'pg3y');
 assert.equal(f.states.get(f.asts[0]).key,'pgLiveMargin');assert.equal(f.states.get(f.asts[1]).key,'rz15');
 assert.deepEqual(f.ids(2),FULL);assert.equal(f.store.has('trsort.colVis'),false);
});
test('selecting another period reopens live margin without enabling unrelated columns',()=>{
 const f=fixture();f.api.setSel2View({visibility:{pgLiveMargin:false,raPma:true}});f.api.setPgSort('pg1m');
 assert.deepEqual(f.ids(2),[...FULL,'raPma']);
});
test('initial migration preserves a saved per-table horizon when no shared horizon exists',()=>{
 const f=fixture();f.asts[0].saved={key:'pg5y'};f.states.get(f.asts[0]).key='pg5y';f.api.selTick();
 assert.equal(f.ctx.pgSortKey,'pg5y');assert.equal(f.store.get('trsort.pg.h'),'pg5y');assert.equal(f.states.get(f.asts[0]).key,'pgLiveMargin');assert.equal(f.store.get('trsort.liveMargin.v1.etf2'),'1');
});
test('shared selected horizon wins over an older per-table choice during migration',()=>{
 const f=fixture({'trsort.pg.h':'pg1m'});f.asts[0].saved={key:'pg5y'};f.states.get(f.asts[0]).key='pg5y';f.api.selTick();
 assert.equal(f.ctx.pgSortKey,'pg1m');assert.equal(f.states.get(f.asts[0]).key,'pgLiveMargin');assert.deepEqual(f.ids(2),FULL);
});
test('migration does not replace a later user sort on a visible optional column',()=>{
 const f=fixture({'trsort.liveMargin.v1.etf2':'1','trsort.sel2View.v1':JSON.stringify({visibility:{raPma:true}})});f.states.get(f.asts[0]).key='raPma';f.api.selTick();assert.equal(f.states.get(f.asts[0]).key,'raPma');
});
test('persisted visibility is validated and isolated from prototype names or invalid values',()=>{
 const f=fixture({'trsort.sel2View.v1':'{"visibility":{"unknown":true,"raPma":"true","m2score":true}}'});
 assert.ok(f.ids(2).includes('m2score'));assert.ok(!f.ids(2).includes('raPma'));assert.equal('unknown' in f.api.view().visibility,false);
});

test('scoped-visible saved sort is preserved even when globally hidden',()=>{
 const f=fixture({'trsort.colVis':JSON.stringify({pgLiveMargin:false,pg1y:false})});
 assert.equal(f.api.chiaveOk('pgLiveMargin',2),'pgLiveMargin');assert.equal(f.api.chiaveOk('pg1y',2),'pg1y');
 assert.equal(f.api.chiaveOk('pgLiveMargin',0),null);assert.equal(f.api.chiaveOk('pg1y',0),null);
 const body=part('  function statoSalvato(o, sel = 0) {','  function applyView(');
 f.ctx.filtriVecchi=x=>x;vm.runInContext(body+'globalThis.restoreState=statoSalvato;',f.ctx);
 assert.equal(f.ctx.restoreState({key:'pgLiveMargin',dir:-1,dv:3},2).key,'pgLiveMargin');
});
test('storage sync and initial state restoration pass their table scope',()=>{
 assert.match(source,/Object\.assign\(st, statoSalvato\(o, colKind\(ast\)\)\)/);
 assert.match(source,/Object\.assign\(statoSalvato\(saved, colKind\(ast\)\)/);
});
