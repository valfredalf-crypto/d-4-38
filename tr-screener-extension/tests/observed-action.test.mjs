import test from 'node:test';import assert from 'node:assert/strict';import {decorateObservedAlert,ACTION_VERSION}from '../autorun/observed-action.mjs';
const tag='tr-portafoglio-calo-ZZ0000000000';const row=(dd='-0,54',price='36,01',day='+1,91',peak='36,205')=>`Fondo Esempio: ${dd}% dal massimo (${peak} € alle 15:25) · ora ${price} € · oggi ${day}%${Number(day.replace(',','.'))>0?' (ancora in rialzo sulla chiusura di ieri)':''}`;
const base=body=>({title:'Calo osservato: Fondo Esempio',body,tag});
test('requested observed example produces Tieni ancora with coherent values',()=>{const r=decorateObservedAlert(base(row()));assert.equal(r.action,'Tieni ancora');assert.equal(r.actionVersion,ACTION_VERSION);assert.match(r.body,/36,205 € alle 15:25/);assert.match(r.body,/ora 36,01 €/);assert.match(r.body,/oggi \+1,91%/);});
test('missing, malformed and conflicting observations require data verification',()=>{for(const text of ['',row().replace(/ · oggi.*$/,''),row('-0,54','35'),row('-0,54','40'),row('+0,54'),row().replace('15:25','29:99'),row().replace('36,01 €','NaN €')])assert.equal(decorateObservedAlert(base(text)).action,'Verifica dati',text);});
test('negative or flat day and material drawdowns never produce hold',()=>{assert.equal(decorateObservedAlert(base(row('-0,54','36,01','-1,91'))).action,'Rivaluta');assert.equal(decorateObservedAlert(base(row('-0,54','36,01','0'))).action,'Rivaluta');assert.equal(decorateObservedAlert(base(row('-20','80','-25','100'))).action,'Rivaluta');assert.equal(decorateObservedAlert(base(row('-1','99','+1','100'))).action,'Rivaluta');});
test('group alerts have no universal hold instruction',()=>{assert.equal(decorateObservedAlert({...base(row()+'\n'+row()),tag:'tr-portafoglio-calo-g123456'}).action,'Rivaluta');assert.equal(decorateObservedAlert({...base(row()),tag:'tr-portafoglio-calo-g123456'}).action,'Rivaluta');});
test('extra risk or uninterpreted information blocks automatic hold',()=>{for(const extra of ['Stop loss: superato','Allarme: rischio elevato','Segnale ulteriore non verificato'])assert.notEqual(decorateObservedAlert(base(row()+'\n'+extra)).action,'Tieni ancora');});
test('status and technical failure messages do not become investment actions',()=>{for(const t of ['tr-portafoglio-calo-on','tr-verifica','tr-login','tr-notifiche-test','unrecognised'])assert.equal(decorateObservedAlert({...base(row()),tag:t}).action,null);});
test('hypothetical 10000 amount is removed while actual observation is preserved',()=>{const r=decorateObservedAlert(base(row()+'\nSu 10.000 € investiti: -54 € dal massimo\nISIN ZZ0000000000\nDati Trade Republic. Non è un consiglio di vendita o acquisto.'));assert.equal(r.action,'Tieni ancora');assert.doesNotMatch(r.body,/10\.000/);assert.match(r.body,/36,01/);assert.doesNotMatch(r.lockscreenTitle+' '+r.lockscreenBody,/Fondo|ZZ0000000000|€|36,01|1,91/);});
test('decoration is idempotent and preserves source event time',()=>{const input={...base(row()),at:1700000000000};const once=decorateObservedAlert(input),twice=decorateObservedAlert({...once,tag});assert.deepEqual(twice,once);assert.equal(once.originalAt,input.at);assert.equal(input.body,row());});
test('rounding tolerance accepts 0.1pp and rejects a larger mismatch',()=>{assert.equal(decorateObservedAlert(base(row('-0,5','99,4','+1','100'))).action,'Tieni ancora');assert.equal(decorateObservedAlert(base(row('-0,5','99,39','+1','100'))).action,'Verifica dati');});

test('clear requested action text and historical event qualifier are retained',()=>{const r=decorateObservedAlert(base(row()));assert.match(r.body,/^Azione suggerita: Tieni ancora/);assert.match(r.actionReason,/Valutazione riferita ai dati e all’ora di questo avviso/);const bad=row('-0,54','36,01','-1')+' (ancora in rialzo sulla chiusura di ieri)';assert.equal(decorateObservedAlert(base(bad)).action,'Verifica dati');});

test('action title replaces old decline labels without repeating them',()=>{for(const title of ['Calo osservato: Fondo Esempio','🔻 Inizia a calare: Fondo Esempio','In calo: Fondo Esempio'])assert.equal(decorateObservedAlert({...base(row()),title}).title,'Tieni ancora · Fondo Esempio');});
test('private comparison survives repeated decoration and never appears on lock screen', async()=>{
 const {alternativeText}=await import('../autorun/observed-action.mjs');
 const asOf=1700000000000,tag='tr-portafoglio-calo-DE000A0H08L5',input={...base(row('-0,54','36,01','-1')),tag};
 const alternative={schema:1,kind:'new_money',quality:'scenario_only',horizonDays:365,asOf,sourceIsin:'DE000A0H08L5',toIsin:'IE00B4L5Y983',name:'ETF test',capitalEUR:5000,netEUR:100,p10EUR:-250,probability:.6,fitAt:asOf-86400000,quoteAt:asOf-100,reason:'Costo fiscale da verificare.',eligible:2,examined:11};
 const once=decorateObservedAlert({...input,alternative}),twice=decorateObservedAlert({...once,tag});
 assert.deepEqual(twice,once);assert.equal(once.alternative.toIsin,alternative.toIsin);
 assert.equal(once.action,'Rivaluta');
 assert.doesNotMatch(once.lockscreenTitle+' '+once.lockscreenBody+' '+once.body,/ETF test|IE00B4L5Y983|5.000/);
 assert.match(alternativeText({...once,tag}),/ETF test · ISIN IE00B4L5Y983/);
 assert.match(alternativeText({...once,tag}),/frequenza di guadagno negli scenari 60%/);
 assert.match(alternativeText({...once,tag}),/Quotazione del/);
 const sourceScenario={netEUR:10,p10EUR:-440,probability:.55,fitAt:asOf-86400000,quoteAt:asOf-200,exchange:'TIB',venueVerified:false};
 const compare=decorateObservedAlert({...input,alternative:{...alternative,sourceScenario,sri:3,recommendedYears:5,class:'global_multi_asset',exchange:'TIB',venueVerified:true}});
 const detail=alternativeText({...compare,tag});assert.match(detail,/Se investissi oggi la stessa cifra/);
 assert.match(detail,/TIB pubblica/);assert.match(detail,/TIB verificata per il conto/);
 assert.match(detail,/rischio SRI 3\/7/);assert.match(detail,/detenzione raccomandato 5 anni/);
 assert.deepEqual(decorateObservedAlert({...compare,tag}),compare);
 const swapped=decorateObservedAlert({...input,alternative:{...alternative,kind:'switch',quality:'validated',incrementalEUR:150,holdNetEUR:-50,saleTaxEUR:12,costsEUR:4}});
 assert.match(alternativeText({...swapped,tag}),/vantaggio netto stimato rispetto a mantenere DE000A0H08L5/);
 for(const bad of [{toIsin:'IE00B4L5Y984'},{toIsin:alternative.sourceIsin},{capitalEUR:-5},{probability:3},{quoteAt:NaN}]){
   assert.equal(decorateObservedAlert({...input,alternative:{...alternative,...bad}}).alternative,undefined);
 }
 assert.equal(decorateObservedAlert({...base(row()),alternative}).alternative,undefined);
 const none=decorateObservedAlert({...input,alternative:{schema:1,kind:'none',asOf,reason:'Book scaduto.'}});
 assert.match(alternativeText(none),/Book scaduto/);assert.doesNotMatch(alternativeText(none),/ETF test/);
});
