import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
const file = process.argv[2] || new URL('../content.js', import.meta.url);
const source = fs.readFileSync(file, 'utf8');
const part = (a,b) => {const x=source.indexOf(a),y=source.indexOf(b,x+a.length);assert.ok(x>=0&&y>x);return source.slice(x,y);};
function fixture() {
  const A={isin:'IE00B4L5Y983',name:'Core MSCI World USD (Acc)',value:1.39};
  const B={isin:'IE00082MOBL9',name:'Global X ETF',value:9.46};
  const data = new Map([[A.isin,A],[B.isin,B]]);
  let observer, options, paints=0;
  const timers=[],frames=[],cells=[];
  const ctx={Map,Set,String,Number,Date,Math,window:{},rowByIsin:data,PAINT_SEL:'CUSTOM',GIORNO_SEL:'DAY',PERF_BY_ID:{pg1y:{id:'pg1y'}},
    document:{documentElement:{},querySelectorAll:s=>s==='CUSTOM'?cells:[]},
    setTimeout:f=>timers.push(f),requestAnimationFrame:f=>frames.push(f),
    MutationObserver:class {constructor(cb){observer=cb;}observe(_root,o){options=o;}},
    paintCell:(c,_pc,id,row)=>{paints++;c.textContent=`${id}:${row.value}`;c.title=`${row.name}:${row.value}`;},paintGiorno:()=>{}};
  vm.createContext(ctx);
  vm.runInContext(part('  let paintErr = ', '  function paintCell(')+part('  let paintQueued = false, lastPaint = 0;', '\n  const state = new Map();')+'\nglobalThis.api={paintPerf,requestPerfPaint,nativePaintMutation,renderedRowIdentity};',ctx);
  const row = (value=A,{name=true,isin=true,props=true}={}) => {
    const attrs=new Map([['data-row-id',value.isin]]);
    const n={textContent:value.name}; if(props)n.__vueParentComponent={props:{row:{original:value}}};
    const i={textContent:value.isin};
    const r={nodeType:1,getAttribute:k=>attrs.get(k)||null,setAttribute:(k,v)=>attrs.set(k,v),querySelector:s=>s.includes('"name"')?(name?n:null):(isin?i:null),closest:s=>s==='[data-row-id]'?r:null};
    const ca=new Map([['data-column-id','pg1y']]);
    const c={nodeType:1,textContent:'',title:'',getAttribute:k=>ca.get(k)||null,setAttribute:(k,v)=>ca.set(k,v),removeAttribute:k=>ca.delete(k),closest:s=>s==='CUSTOM'?c:s==='[data-row-id]'?r:null};
    n.nodeType=1;n.closest=s=>s==='[data-row-id]'?r:null;
    cells.push(c);return {r,c,n,i,attrs};
  };
  const notify=records=>observer(records);
  const flush=()=>{let n=0;while(timers.length||frames.length){if(++n>20)throw Error('repaint loop');while(timers.length)timers.shift()();while(frames.length)frames.shift()();}};
  return {A,B,data,ctx,api:ctx.api,row,cells,notify,flush,options,getPaints:()=>paints,getPending:()=>timers.length+frames.length};
}
test('virtual row reuse with only attribute and native text updates paints the new ISIN',()=>{
 const f=fixture(),x=f.row();f.api.paintPerf();assert.match(x.c.textContent,/1.39$/);
 x.r.setAttribute('data-row-id',f.B.isin);x.n.textContent=f.B.name;x.i.textContent=f.B.isin;x.n.__vueParentComponent.props.row.original=f.B;
 f.notify([{type:'attributes',attributeName:'data-row-id',target:x.r},{type:'characterData',target:{nodeType:3,parentElement:x.n}}]);f.flush();
 assert.equal(x.c.textContent,`${f.B.isin}:9.46`);assert.equal(x.c.getAttribute('data-trsort-instrument'),f.B.isin);
 assert.equal(f.options.characterData,true);assert.equal(f.options.attributes,true);assert.deepEqual([...f.options.attributeFilter],['data-row-id','data-column-id']);
});
test('transient native identity conflict clears previous number and tooltip until coherent',()=>{
 const f=fixture(),x=f.row();f.api.paintPerf();x.r.setAttribute('data-row-id',f.B.isin);
 f.notify([{type:'attributes',attributeName:'data-row-id',target:x.r}]);f.flush();
 assert.equal(x.c.textContent,'n.d.');assert.ok(!x.c.title.includes('1.39'));assert.equal(x.c.getAttribute('data-trsort-instrument'),null);
 x.n.textContent=f.B.name;x.i.textContent=f.B.isin;x.n.__vueParentComponent.props.row.original=f.B;
 f.notify([{type:'characterData',target:{nodeType:3,parentElement:x.n}}]);f.flush();assert.equal(x.c.textContent,`${f.B.isin}:9.46`);
});
test('missing lookup cannot leave previous investment result visible',()=>{
 const f=fixture(),x=f.row();f.api.paintPerf();f.data.delete(f.A.isin);f.api.paintPerf();
 assert.equal(x.c.textContent,'n.d.');assert.match(x.c.title,/non ancora disponibili/);
});
test('ISIN column absent and name virtualized offscreen do not block authoritative row context',()=>{
 const f=fixture(),x=f.row(f.A,{isin:false});f.api.paintPerf();assert.equal(x.c.textContent,`${f.A.isin}:1.39`);
 const y=f.row(f.B,{name:false,isin:false});y.r.__vueParentComponent={props:{row:{original:f.B}}};f.api.paintPerf();assert.equal(y.c.textContent,`${f.B.isin}:9.46`);
});
test('native full-name disagreement blocks even if row attributes were already changed',()=>{
 const f=fixture(),x=f.row(f.B,{isin:false,props:false});x.n.textContent=f.A.name;f.api.paintPerf();assert.equal(x.c.textContent,'n.d.');
 x.n.textContent='Global X…';f.api.paintPerf();assert.equal(x.c.textContent,`${f.B.isin}:9.46`);
});
test('missing Vue expando on name cell falls back to native row context and blocks a conflicting ISIN',()=>{
 const f=fixture(),x=f.row(f.A,{isin:false,props:false});x.n.textContent='Core MSCI…';x.r.__vueParentComponent={props:{row:{original:f.B}}};
 f.api.paintPerf();assert.equal(x.c.textContent,'n.d.');assert.match(x.c.title,/ISIN diversi/);
});
test('same instrument in two tables keeps independent native identity checks',()=>{
 const f=fixture(),a=f.row(),b=f.row();b.n.__vueParentComponent.props.row.original=f.B;f.api.paintPerf();
 assert.equal(a.c.textContent,`${f.A.isin}:1.39`);assert.equal(b.c.textContent,'n.d.');
});
test('own indicator writes do not queue observer repaint; native bursts coalesce',()=>{
 const f=fixture(),x=f.row();f.api.paintPerf();const before=f.getPaints();
 f.notify([{type:'characterData',target:{nodeType:3,parentElement:x.c}},{type:'childList',target:x.c}]);f.flush();assert.equal(f.getPaints(),before);
 for(let k=0;k<8;k++)f.notify([{type:'characterData',target:{nodeType:3,parentElement:x.n}}]);
 assert.equal(f.getPending(),1);f.flush();assert.equal(f.getPaints(),before+1);assert.equal(f.getPending(),0);
});
test('quarantined history writes the native cell only once while state remains unchanged',()=>{
 let writes=0,txt='previous result'; const span={style:{},get textContent(){return txt;},set textContent(v){writes++;txt=v;}};const c={querySelector:()=>span,title:''};
 const body=part('  function paintCell(', '  let paintQueued = false, lastPaint = 0;');
 const ctx={perf:{ID:{}},historyQuarantine:()=> 'insufficient history',trC:{},dataQualityId:()=> 'ID'};vm.createContext(ctx);vm.runInContext(body+'\nglobalThis.run=paintCell;',ctx);
 ctx.run(c,{calc:null,key:'y5'},'ID',{isin:'ID'});ctx.run(c,{calc:null,key:'y5'},'ID',{isin:'ID'});assert.equal(writes,1);assert.equal(txt,'n.d.');
});
test('applyView queues a paint after assigning and makes new row data available first',()=>{
 const A={id:'A',isin:'A'},B={id:'B',isin:'B'},ast={props:{rows:[B,A]}},state=new Map(),data=new Map();let queued=0;
 state.set(ast,{orig:null,view:null,key:null});
 const ctx={state,rowByIsin:data,rowIdentityString:r=>r.isin,requestPerfPaint:()=>{queued++;assert.equal(data.get('A'),A);assert.equal(ast.props.rows.length,2);},
 isSelEtf:()=>false,riaEtfIntera:()=>false,isRiaAst:()=>false,activeFilters:()=>[],sameRows:()=>false};
 vm.createContext(ctx);vm.runInContext(part('  function applyView(', '  function sameRows(')+'\nglobalThis.run=applyView;',ctx);
 // With no sort/filter, first use already points at the source: no render mutation needed.
 ctx.run(ast,true);assert.equal(queued,0);
 ast.props.rows=[B,A];state.get(ast).view=ast.props.rows;state.get(ast).orig=[A,B];ctx.run(ast,true);assert.equal(queued,1);assert.deepEqual(ast.props.rows,[A,B]);
});
test('stock cells retain native source fields for the current ISIN when another board supplies a sparse cached row',()=>{
 const f=fixture(), raw={isin:f.A.isin,'core.shortName':'Alfa','technical.quoteLastPriceToday':32,'fundamental.peRatio':16,value:32};
 const el=f.row(raw);el.n.textContent='Alfa';
 f.data.set(raw.isin,{isin:raw.isin,'core.shortName':'Alfa',value:null});
 const checked=f.api.renderedRowIdentity(el.r);assert.equal(checked.ok,true);assert.equal(checked.row,raw);
 el.n.textContent='Altro emittente';assert.equal(f.api.renderedRowIdentity(el.r).ok,false);
});
test('a native ETF row keeps its own name and fresher fundamentals when another widget cached the same ISIN',()=>{
 const f=fixture(),fund={isin:f.A.isin,name:'Core MSCI World USD (Acc)',peRatio:19.1,ter:.001,yield:.025,value:19.1};
 f.ctx.etfCompleta=(native,cache)=>({...cache,...native});
 const cell=f.row(fund);f.data.set(fund.isin,{...fund,name:'Previous widget',value:null,peRatio:null,distribution:'Distribution'});
 const result=f.api.renderedRowIdentity(cell.r);
 assert.equal(result.ok,true);assert.equal(result.row.value,19.1);assert.equal(result.row.distribution,'Distribution');assert.equal(result.name,fund.name);
 cell.n.__vueParentComponent.props.row.original={...fund,isin:f.B.isin};assert.equal(f.api.renderedRowIdentity(cell.r).ok,false);
});
