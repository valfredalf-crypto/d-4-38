import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {selectTarget,fingerprint,allowedTag,observedNotice} from '../autorun/tr-push.mjs';
const a={endpoint:'https://test.invalid/a',keys:{auth:'TEST',p256dh:'TEST'}},b={endpoint:'https://test.invalid/b',keys:{auth:'TEST',p256dh:'TEST'}};
test('Segnali never broadcasts anonymous subscriptions or guesses a sole device',()=>{assert.equal(selectTarget([a,b],null).targets.length,0);assert.equal(selectTarget([a],null).targets.length,0);});
test('Segnali selects only explicitly identified device and deduplicates it',()=>{const r=selectTarget([a,a,b],{channel:'segnali',verifiedBy:'user_device_id',endpointHash:fingerprint(a.endpoint)});assert.deepEqual(r.targets,[a]);assert.equal(r.registered,2);});
test('wrong channel and changed endpoint fail closed',()=>{assert.equal(selectTarget([a],{channel:'portafoglio',verifiedBy:'user_device_id',endpointHash:fingerprint(a.endpoint)}).targets.length,0);assert.equal(selectTarget([b],{channel:'segnali',verifiedBy:'user_device_id',endpointHash:fingerprint(a.endpoint)}).targets.length,0);});
test('all tags emitted by the installed watchdog reach the system channel',()=>{
 const script=readFileSync(new URL('../autorun/tr-watchdog.ps1',import.meta.url),'utf8');
 const tags=[...script.matchAll(/^\s*Push\s+.+?'(tr-[\w-]+)'\s*$/gm)].map(match=>match[1]);
 assert.deepEqual(tags.sort(),['tr-accesso','tr-fermi','tr-ok']);
 for(const tag of tags){
   assert.equal(allowedTag(tag),true,tag);
   assert.equal(observedNotice('Stato screener','Controllo automatico',tag).action,null);
 }
 for(const tag of ['tr-ok-buy','tr-fermi-uscita'])assert.equal(allowedTag(tag),false,tag);
});
test('only system notices and observed drawdowns pass; model trade signals stay suspended',()=>{for(const t of ['tr-notifiche-test','tr-accesso','tr-verifica','tr-portafoglio-calo-on','tr-portafoglio-calo-US1234567890'])assert.equal(allowedTag(t),true,t);for(const t of ['tr-best-1','tr-portafoglio-stock','tr-buy','expected','tr-portafoglio-calo-unknown'])assert.equal(allowedTag(t),false,t);});

test('observed alerts remove the conventional 10000 EUR simulation and never imply prediction',()=>{const r=observedNotice('Inizia a calare: Test','Prezzo 12 EUR\nSu 10.000 € investiti: -55 € dal massimo\nISIN TEST','tr-portafoglio-calo-US1234567890');assert.ok(!r.body.includes('10.000'));assert.ok(!r.body.includes('-55'));assert.match(r.title,/Verifica dati/);assert.match(r.body,/non prevede il prezzo futuro/);assert.ok(r.body.includes('Prezzo 12 EUR'));});
