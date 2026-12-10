import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const research='/boards/d3504da9-001b-436d-9bde-c070ac652639';
const original='/boards/cdbb92c0-93ba-41cc-bb23-518c7a279cab';

function boardTick(file,path,{widget=false,main=false,login=null}={}){
  const source=readFileSync(new URL(file,import.meta.url),'utf8');
  const start=source.indexOf('  const ALG_LEGACY_BOARD_PATHS=');
  const end=source.indexOf('  function algFrontWidget(',start);
  const tickStart=source.indexOf('  function algUiTick() {',end);
  const tickEnd=source.indexOf("  addEventListener('hashchange',algUiTick)",tickStart);
  assert.ok(start>0&&end>start&&tickStart>end&&tickEnd>tickStart);
  const mounts=[],requests=[];
  const screener={isConnected:true},host={isConnected:true};
  const loginInput={type:login==='filter-tel'||login==='auth-tel'?'tel':'password',isConnected:true,
    getClientRects:()=>login==='hidden'||login==='detached'?[]:[{width:120,height:30}],
    getAttribute:()=>null,closest:()=>login==='auth-tel'?{textContent:'Accedi con il tuo telefono'}:null};
  if(login==='detached')loginInput.isConnected=false;
  const document={hidden:false,
    querySelectorAll(selector){
      if(selector==='.widgetScreener')return widget?[screener]:[];
      if(selector.startsWith('input[type=password]'))return login?[loginInput]:[];
      return [];
    },
    querySelector(selector){requests.push(selector);
      if(selector==='.widgetScreener')return widget?screener:null;
      return selector==='main,[role=main]'&&main?host:null;}};
  const api=runInNewContext(source.slice(start,end)+source.slice(tickStart,tickEnd)+`
    let algActive=null;const algGroups=new WeakMap();
    function algClose(){};
    function algMount(node){mounts.push(node);return {}};
    function algFrontWidget(){return -1};
    function algRead(){return 'null'};
    ({tick:algUiTick,visible:algBoardVisible})`,
    {location:{pathname:path,hash:''},document,mounts,
      getComputedStyle:()=>({display:login==='display-none'?'none':'block',visibility:login==='visibility-hidden'?'hidden':'visible'})});
  api.tick();
  return {mounts,requests,visible:api.visible()};
}

for(const file of ['../content.js','../ios/tr-screener.user.js']){
  test(`${file}: any app route mounts algsto only on a real screener`,()=>{
    const active=boardTick(file,research,{widget:true,main:true});
    assert.equal(active.visible,true);
    assert.equal(active.mounts.length,1);
    assert.ok(!active.requests.includes('main,[role=main]'));

    const pending=boardTick(file,research,{main:true});
    assert.equal(pending.visible,false);
    assert.equal(pending.mounts.length,0);
    assert.ok(!pending.requests.includes('main,[role=main]'));

    const another=boardTick(file,'/research/screener',{widget:true,main:true});
    assert.equal(another.visible,true);
    assert.equal(another.mounts.length,1);
    const noWidget=boardTick(file,'/research/screener',{main:true});
    assert.equal(noWidget.visible,false);
    assert.equal(noWidget.mounts.length,0);

    const locked=boardTick(file,'/research/screener',{widget:true,main:true,login:'visible'});
    assert.equal(locked.visible,false);
    assert.equal(locked.mounts.length,0);

    const numeric=boardTick(file,'/research/screener',{widget:true,main:true,login:'filter-tel'});
    assert.equal(numeric.visible,true);
    assert.equal(numeric.mounts.length,1);
    const telephoneLogin=boardTick(file,'/research/screener',{widget:true,main:true,login:'auth-tel'});
    assert.equal(telephoneLogin.visible,false);
    assert.equal(telephoneLogin.mounts.length,0);

    for(const login of ['hidden','display-none','visibility-hidden','detached']){
      const hidden=boardTick(file,'/research/screener',{widget:true,main:true,login});
      assert.equal(hidden.visible,true,login);
      assert.equal(hidden.mounts.length,1,login);
    }

    const legacy=boardTick(file,original,{main:true});
    assert.equal(legacy.mounts.length,1);
    assert.ok(legacy.requests.includes('main,[role=main]'));
  });
}
