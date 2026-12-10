import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const research='/boards/d3504da9-001b-436d-9bde-c070ac652639';
const original='/boards/cdbb92c0-93ba-41cc-bb23-518c7a279cab';

function boardTick(file,path,{widget=false,main=false,login=false}={}){
  const source=readFileSync(new URL(file,import.meta.url),'utf8');
  const start=source.indexOf('  const ALG_LEGACY_BOARD_PATHS=');
  const end=source.indexOf('  function algFrontWidget(',start);
  const tickStart=source.indexOf('  function algUiTick() {',end);
  const tickEnd=source.indexOf("  addEventListener('hashchange',algUiTick)",tickStart);
  assert.ok(start>0&&end>start&&tickStart>end&&tickEnd>tickStart);
  const mounts=[],requests=[];
  const screener={isConnected:true},host={isConnected:true};
  const document={hidden:false,
    querySelectorAll(selector){return selector==='.widgetScreener'&&widget?[screener]:[];},
    querySelector(selector){requests.push(selector);
      if(selector==='.widgetScreener')return widget?screener:null;
      if(selector.startsWith('input[type=password]'))return login?{}:null;
      return selector==='main,[role=main]'&&main?host:null;}};
  const api=runInNewContext(source.slice(start,end)+source.slice(tickStart,tickEnd)+`
    let algActive=null;const algGroups=new WeakMap();
    function algClose(){};
    function algMount(node){mounts.push(node);return {}};
    function algFrontWidget(){return -1};
    function algRead(){return 'null'};
    ({tick:algUiTick,visible:algBoardVisible})`,
    {location:{pathname:path,hash:''},document,mounts});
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

    const locked=boardTick(file,'/research/screener',{widget:true,main:true,login:true});
    assert.equal(locked.visible,false);
    assert.equal(locked.mounts.length,0);

    const legacy=boardTick(file,original,{main:true});
    assert.equal(legacy.mounts.length,1);
    assert.ok(legacy.requests.includes('main,[role=main]'));
  });
}
