import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fingerprint,sendSignal,tacticalNotice} from '../autorun/tr-push.mjs';
import {decorateObservedAlert} from '../autorun/observed-action.mjs';

const now=Date.now();
function evidence(side='ingresso'){
  const exit=side==='uscita';
  return {schema:'tr-tattico-v1',side,validated:true,isin:'FR0010755611',name:'ETF test',
    productType:'ETF',leverage:2,productSource:'https://example.test/issuer',capitalEUR:5000,
    asOf:now,quoteAt:now-1200,bid:100,ask:100.02,exchange:'LSX',held:exit,heldAt:exit?now-1000:null,
    horizonSessions:1,netEUR:exit?-72:39,probability:0.75,
    validation:{method:'momentum-1d-5d-book-window-v1',window:'10:00',winLowerAdjusted:0.54,baselineNetEUR:0,sampleSize:40,trainSize:70,winLower95:0.58,winRate:0.75,
      meanNetEUR:exit?-78:38,source:'completed issuer-verified bars',cutoff:now-86400000},
    eventKey:'tactical-v1|'+new Date(now).toISOString().slice(0,10).replaceAll('-','')+'|'+side+'|FR0010755611'};
}

test('TR Segnali renders only supported, evidenced ETF entry and confirmed holding exit',async()=>{
  for(const s of ['ingresso','uscita']){
    const e=evidence(s);const v=tacticalNotice(e,now);assert.ok(v);
    assert.ok(v.title.includes(e.name));assert.ok(v.body.includes(e.isin));
    assert.ok(!v.lockscreenTitle.includes(e.name));assert.ok(!v.lockscreenBody.includes(e.isin));
    const receive=decorateObservedAlert({...v,src:'tr'});assert.equal(receive.action,v.action);
    assert.deepEqual(tacticalNotice({...e,quoteAt:now-120001},now),null);
    assert.deepEqual(tacticalNotice({...e,quoteAt:now+1},now),null);
    assert.deepEqual(tacticalNotice({...e,isin:'FR0010755612'},now),null);
    assert.deepEqual(tacticalNotice({...e,productType:'ETN'},now),null);
    assert.deepEqual(tacticalNotice({...e,leverage:1},now),null);
    assert.deepEqual(tacticalNotice({...e,validation:{...e.validation,sampleSize:19}},now),null);
    assert.deepEqual(tacticalNotice({...e,validation:{...e.validation,winLower95:0.5}},now),null);
    assert.deepEqual(tacticalNotice({...e,validation:{...e.validation,cutoff:now+1}},now),null);
    assert.deepEqual(tacticalNotice({...e,netEUR:0},now),null);
    assert.equal((await sendSignal({title:'fake',tag:v.tag})).status,'suspended_unvalidated_signal');
  }
  for(const patch of [{held:false},{heldAt:now-901000},{heldAt:null}])assert.equal(tacticalNotice({...evidence('uscita'),...patch},now),null);
});

test('native sender passes only redacted lockscreen payload to selected single endpoint; all other details stay in payload detail',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'tr-segnali-test-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const cache=path.join(root,'data','cache');await fs.mkdir(cache,{recursive:true});await fs.mkdir(path.join(root,'lib'));
  const save=(file,v)=>fs.writeFile(path.join(cache,file),JSON.stringify(v));
  const endpoint='https://push.invalid/test';
  await save('push-iscritti.json',[{endpoint,keys:{auth:'demo',p256dh:'demo'}}]);
  const e=evidence();assert.equal((await sendSignal({evidence:e,root})).status,'device_selection_required');
  await save('push-segnali-target.json',{channel:'segnali',verifiedBy:'user_device_id',endpointHash:fingerprint(endpoint)});
  await save('push-vapid.json',{});await fs.writeFile(path.join(root,'package.json'),'{"type":"module"}');
  await fs.writeFile(path.join(root,'lib','webpush.js'),"import fs from 'node:fs';export async function sendPush(sub,payload,keys,options){fs.writeFileSync(new URL('../captured.json',import.meta.url),JSON.stringify({payload,options}));return {ok:true,status:201};}");
  const result=await sendSignal({evidence:e,root});assert.equal(result.status,'accepted_by_push_service');assert.equal(result.sent,1);
  assert.equal(result.deviceReceiptVerified,false);
  const {payload,options}=JSON.parse(await fs.readFile(path.join(root,'captured.json')));
  assert.equal(payload.title,'TR Segnali · Ingresso proposto');assert.ok(!payload.body.includes('ETF test'));
  assert.ok(payload.detail.body.includes('FR0010755611'));assert.ok(options.ttl>0 && options.ttl<=120);
});
