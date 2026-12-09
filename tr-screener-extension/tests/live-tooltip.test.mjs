import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const file=process.argv[2]||new URL('../content.js',import.meta.url), source=fs.readFileSync(file,'utf8');
const a=source.indexOf('  function paintLiveMetric('), b=source.indexOf('\n  function modelLiveQuote(',a);
assert.ok(a>=0&&b>a);
const eur=new Intl.NumberFormat('it-IT',{style:'currency',currency:'EUR',minimumFractionDigits:2,maximumFractionDigits:2});
function render({etf=false,long=false,price=false}={}) {
 const capital=1e9, now=Date.UTC(2026,11,9,13,57,51), quote={ask:long?12345678901234567:123456.78,bid:long?12345678901111111:123455.66,mid:long?12345678901172840:123456.22,exchange:'XETRA',bidAt:now-11000,askAt:now-1000,quoteAt:now-11000};
 const tax={foreignDividendWithholding:etf?null:.15,note:'Full unabridged metadata '.repeat(100)};
 const z={available:true,h:1/52,meanNetPct:long?1234567890123.45:12345.6789,p10NetPct:long?-1234567890123.45:-98.7654,probabilityProfitPct:99.9999,pricePerformancePct:30,quote,model:{taxScenario:tax}};
 const old=JSON.stringify(z), span={textContent:'',style:{}}, cell={title:'',querySelector:()=>span};
 const ctx={observedTimeFormat:new Intl.DateTimeFormat('it-IT',{hour:'2-digit',minute:'2-digit',second:'2-digit',timeZone:'Europe/Rome'}),PG_EXECUTABLE_MAX_AGE:120000,trackObservedExpiry(){},Math,Number,Date,PG_CAP:capital,PG_H:[[1/52,'1 settimana']],fmtN:v=>new Intl.NumberFormat('it-IT',{maximumFractionDigits:2}).format(v),tpEur:v=>eur.format(v),pgEur:p=>eur.format(p*capital/100),pgSelectedH:()=>1/52,pgLiveScenario:()=>z};
 vm.createContext(ctx);vm.runInContext(source.slice(a,b),ctx);ctx.paintLiveMetric(cell,{fmt:price?'livePrice':'liveMargin',lbl:'1 mese'},{});
 assert.equal(JSON.stringify(z),old,'renderer must leave numeric/model metadata unchanged');
 return {tip:cell.title,text:span.textContent,quote};
}
for(const etf of [false,true])for(const long of [false,true])test(`live tooltip ${etf?'ETF':'stock'} ${long?'large values':'normal values'} remains complete below 1024`,()=>{
 const {tip,text}=render({etf,long});
 assert.ok(tip.length<1024,`${tip.length} chars: ${tip}`); console.log('Tooltip chars:', tip.length);
 for(const term of ['media condizionale a 1 settimana','capitale','Media','P(utile)','P10','10% degli esiti','non perdita massima','guadagni 26%','1 € acquisto + 1 € vendita','bollo stimato 0,2% annuo','spread bid/ask una sola volta','bid futuro ignoto','reinvestiti a mid senza altre commissioni','Ask','bid','mid','XETRA','EUR','Ora bid 14:57:40, ask 14:57:50 (Roma)','≤2 minuti','Senza profondità','esecuzione non garantita','NON CALIBRATO/VALIDATO'])assert.ok(tip.includes(term),term);
 assert.match(text,/P\(utile\).*P10/);
 if(etf)assert.match(tip,/dividendi 26%; quota white-list non verificata/);
 else for(const term of ['15%','26% sul netto = 37,1%','trattato/ritenuta non verificati','crediti/rimborsi esclusi','non limite massimo'])assert.ok(tip.includes(term),term);
});
test('price-only tooltip still discloses excluded dividends/costs and execution risk',()=>{
 const {tip}=render({price:true,long:true});assert.ok(tip.length<1024);
 for(const term of ['Dividendi pagati in contanti esclusi','imposte, commissioni e spread di vendita esclusi','Non è il rendimento netto','esecuzione non garantita','NON CALIBRATO/VALIDATO'])assert.ok(tip.includes(term),term);
});
