const DAY = 86400000;
const ONE_SESSION = 1;
const THREE_SESSIONS = 3;
const SESSION_LIMITS = [ONE_SESSION, THREE_SESSIONS];
export const METHOD = 'momentum-1d-5d-book-window-v1';
const rome = new Intl.DateTimeFormat('sv-SE', {timeZone:'Europe/Rome', year:'numeric', month:'2-digit', day:'2-digit'});
const romeTime = new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/Rome',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
export const sessionDate = timestamp => rome.format(timestamp);
const positive = x => typeof x === 'number' && Number.isFinite(x) && x > 0;
const validTime = x => Number.isSafeInteger(x) && x > 1e12;
const unavailable = reason => ({reason,signal:null});

export function currentPosition(snapshot,isin,asOf) {
  const s=snapshot?.source;
  if(s?.kind!=='trade-republic-session' || s.method!=='passive_visible_dom' || s.scope!=='brokerage_visible_panel' ||
     s.portfolioWidgetComplete!==true || !validTime(s.collectedAt) || s.collectedAt>asOf || asOf-s.collectedAt>5*60000 ||
     !Array.isArray(snapshot.positions) || snapshot.captureErrors?.length)return null;
  const rows=snapshot.positions.filter(p=>p?.isin===isin || (!p?.isin && p?.id===isin));
  if(rows.length!==1 || !positive(rows[0].marketValueEUR) && !positive(rows[0].quantity))return null;
  const p=rows[0];
  return {heldAt:s.collectedAt,quantity:positive(p.quantity)?p.quantity:null,value:positive(p.marketValueEUR)?p.marketValueEUR:null};
}

function completeHistory(history,today) {
  if(history?.basis!=='daily_close' || history.currency!=='EUR' || !Array.isArray(history.bars) || history.bars.length<100)return null;
  const days=[], prices=[];
  for(const record of history.bars){
    if(!Array.isArray(record) || record.length<2)return null;
    const [day,close]=record;
    if(typeof day!=='string' || !/^\d{4}-\d{2}-\d{2}$/.test(day) || !positive(close))return null;
    const t=Date.parse(day+'T00:00:00Z');
    if(!Number.isFinite(t) || new Date(t).toISOString().slice(0,10)!==day || days.length && t<=days.at(-1))return null;
    if(day>=today)return null;
    // Unverified extreme price breaks can be a split. Do not select or remove those trades selectively.
    if(prices.length && Math.abs(Math.log(close/prices.at(-1)))>=Math.log(2))return null;
    days.push(t);prices.push(close);
  }
  const age=Date.parse(today+'T00:00:00Z')-days.at(-1);
  return age<=4*DAY ? {days,prices} : null;
}

function regime(prices,index) {
  const one=prices[index]-prices[index-1],five=prices[index]-prices[index-5];
  return one>0 && five>0 ? 'ingresso' : one<0 && five<0 ? 'uscita' : null;
}

// A separate history is kept for each quarter-hour appointment. Only its first two
// minutes are eligible, both in the archived replay and at the live decision.
export function bookWindow(at) {
  const local=romeTime.format(at),minute=Number(local.slice(3)),weekday=new Date(sessionDate(at)+'T12:00Z').getUTCDay();
  if(weekday===0 || weekday===6 || local<'07:30' || local>='23:00' || minute%15>=2)return null;
  return local.slice(0,3)+String(minute-minute%15).padStart(2,'0');
}
function verifiedBook(q,id,venue,at) {
  return !!q && q.isin===id && q.currency==='EUR' && q.exchange===venue && q.requestId===id+'.'+venue &&
    q.source==='Trade Republic ticker' && q.marketOpen===true && q.quality==='realtime' &&
    positive(q.bid) && positive(q.ask) && q.ask>=q.bid && positive(q.askSize) && positive(q.bidSize) &&
    validTime(q.receivedAt) && q.receivedAt<=at && [q.askAt,q.bidAt].every(t=>validTime(t)&&t<=q.receivedAt&&at-t<=120000) &&
    Math.abs(q.askAt-q.bidAt)<=30000 && /^[a-f0-9]{64}$/.test(q.rawSha256||'');
}
export function archiveBook(history,product,q,at) {
  const key=bookWindow(at),day=sessionDate(at),id=product.isin;
  if(!key || history?.schema!==1 || history.window!==key || !verifiedBook(q,id,product.quoteVenue,at) || sessionDate(q.askAt)!==day || sessionDate(q.bidAt)!==day ||
     bookWindow(q.bidAt)!==key || bookWindow(q.askAt)!==key)return false;
  const session=history.days[day]??={};
  if(session[id])return false;
  session[id]={isin:id,exchange:q.exchange,currency:q.currency,bid:q.bid,ask:q.ask,bidSize:q.bidSize,askSize:q.askSize,
    askAt:q.askAt,bidAt:q.bidAt,receivedAt:q.receivedAt,source:q.source,quality:q.quality,marketOpen:q.marketOpen,
    requestId:q.requestId,rawSha256:q.rawSha256};
  return true;
}
function sampleStats(values,side) {
  const n=values.length;
  if(!n)return {n,winRate:0,lower:0,adjusted:0,mean:0};
  const rate=values.filter(x=>side==='ingresso'?x>0:x<0).length/n;
  function wilson(z) {
    const z2=z*z;
    return (rate+z2/(2*n)-Math.sqrt(z2*(rate*(1-rate)/n+z2/(4*n*n))))/(1+z2/n);
  }
  // 62 separate appointments x 13 instruments x 2 directions. One preselected horizon
  // is tested for each. z=4.1 is more conservative than one-sided 5% / (62*13*2).
  return {n,winRate:rate,lower:wilson(1.959963984540054),adjusted:wilson(4.1),mean:values.reduce((sum,x)=>sum+x,0)/n};
}
function comparableEntry(book,previousClose) {
  const midpoint=(book.bid+book.ask)/2;
  return (book.ask-book.bid)/midpoint<0.15 && Math.abs(Math.log(midpoint/previousClose))<=Math.log(1.25);
}
function historicalPayoff(entry,exit,side,capital,horizon) {
  const qty=side==='ingresso'?(capital-1)/entry.ask:capital/entry.bid;
  if(qty<=0 || qty>(side==='ingresso'?entry.askSize:entry.bidSize) || qty>exit.bidSize)return null;
  if(side==='uscita') {
    // All-in comparison of sale now versus sale later, both on actual bids with one
    // disposal fee. Unknown tax basis: assume no tax on gains and full tax offset on losses.
    const delta=qty*(exit.bid-entry.bid);
    return delta>=0?delta:delta*0.74;
  }
  const proceeds=qty*exit.bid;
  // ETF capital income: purchase and sale fees still reduce cash proceeds but
  // are excluded from the positive difference between purchase and sale prices.
  const investedAtAsk=qty*entry.ask;
  return proceeds-1-0.26*Math.max(0,proceeds-investedAtAsk)-0.002*capital*horizon/252-capital;
}
function windowSamples(series,side,horizon,capital,cache,id,venue,key) {
  const {days,prices}=series;
  const train=[],test=[],benchmark=[];
  let lastExit=-1, lastBase=-1;
  const book=days.map(t=>{
    const d=new Date(t).toISOString().slice(0,10),q=cache.days[d]?.[id];
    return q && verifiedBook(q,id,venue,q.receivedAt) && sessionDate(q.bidAt)===d && sessionDate(q.askAt)===d &&
      bookWindow(q.bidAt)===key && bookWindow(q.askAt)===key && bookWindow(q.receivedAt)===key ? q:null;
  });
  const validSessions=book.flatMap((quote,index)=>quote?[index]:[]);
  const split=validSessions[Math.floor(validSessions.length*.60)]??days.length;
  for(let entry=6;entry+horizon<days.length;entry++){
    const t=entry-1, exit=entry+horizon;
    if(!book[entry]||!book[exit] || entry<split&&exit>=split)continue;
    let gap=false;
    for(let i=t-4;i<=exit;i++)if(days[i]-days[i-1]>5*DAY){gap=true;break;}
    if(gap || !comparableEntry(book[entry],prices[t]))continue;
    const net=historicalPayoff(book[entry],book[exit],side,capital,horizon);
    if(net===null)continue;
    if(entry>=split && entry>lastBase){benchmark.push(net);lastBase=exit;}
    if(entry<=lastExit || regime(prices,t)!==side || (side==='ingresso'?book[entry].bid<=prices[t]:book[entry].ask>=prices[t]))continue;
    lastExit=exit;
    if(entry<split)train.push(net);else test.push(net);
  }
  return {horizon,train:sampleStats(train,side),holdout:sampleStats(test,side),benchmark:sampleStats(benchmark,side)};
}
export function evaluateTactical(product,history,quote,portfolio,asOf=Date.now(),budget=5000,archive) {
  const id=product?.isin,sideFactor=Number(product?.leverage)*(product?.direction==='short'?-1:1);
  if(!/^[A-Z]{2}[A-Z0-9]{9}\d$/.test(id||'') || product.productType!=='ETF' || !['short','long'].includes(product.direction) ||
     !positive(product.leverage)||Math.abs(sideFactor)<=1 || !(typeof product.sourceUrl==='string' && /^https:\/\//.test(product.sourceUrl)) ||
     product.currency!=='EUR' || product.reset!=='daily' || !positive(budget))return unavailable('identità o leva non verificata');
  const today=sessionDate(asOf),key=bookWindow(asOf),venue=product.quoteVenue;
  if(!history || history.isin!==id || history.exchange!==venue || !verifiedBook(quote,id,venue,asOf))return unavailable('bid/ask EUR omogenei freschi assenti');
  const series=completeHistory(history,today);if(!series)return unavailable('storico giornaliero insufficiente, datato o discontinuo');
  if(!key || bookWindow(quote.askAt)!==key || bookWindow(quote.bidAt)!==key || sessionDate(quote.bidAt)!==today)return unavailable('fuori dalla finestra di book confrontabile');
  if(archive?.schema!==1 || archive.window!==key || !archive.days || Object.keys(archive.days).length<44)return unavailable('archivio bid/ask della stessa finestra insufficiente');
  const last=series.prices.length-1,previous=series.prices[last];
  if(series.days[last]-series.days[last-5]>10*DAY)return unavailable('sedute recenti incomplete');
  const first=archive.days[today]?.[id];
  if(first && (quote.rawSha256!==first.rawSha256 || quote.bidAt!==first.bidAt || quote.askAt!==first.askAt ||
     quote.bid!==first.bid || quote.ask!==first.ask || quote.bidSize!==first.bidSize || quote.askSize!==first.askSize ||
     quote.exchange!==first.exchange))return unavailable('prima osservazione della finestra già trascorsa');
  if(!comparableEntry(quote,previous))return unavailable('scala o spread non confrontabili');
  const side=regime(series.prices,last);
  if(!side || side==='ingresso'&&quote.bid<=previous || side==='uscita'&&quote.ask>=previous)return unavailable('direzione giornaliera non confermata dal book');
  const holding=currentPosition(portfolio,id,asOf);
  if(side==='uscita'&&!holding)return unavailable('posizione positiva recente non attestata');
  if(side==='ingresso'&&holding)return unavailable('strumento già presente nel portafoglio osservato');
  const capital=side==='uscita'?(holding.quantity?holding.quantity*quote.bid:holding.value):budget;
  const qty=side==='ingresso'?(capital-1)/quote.ask:capital/quote.bid;
  if(!positive(capital)||capital<=2||qty>(side==='ingresso'?quote.askSize:quote.bidSize))return unavailable('profondità del book o capitale insufficiente');
  const sign=side==='ingresso'?1:-1;
  const samples=SESSION_LIMITS.map(h=>windowSamples(series,side,h,capital,archive,id,venue,key));
  const observed=samples.map(s=>({horizon:s.horizon,train:s.train.n,holdout:s.holdout.n}));
  // Choose only on training. The held-out sample cannot select a more favourable horizon.
  const proposal=samples.filter(s=>s.train.n>=24 && sign*s.train.mean>0).sort((a,b)=>sign*(b.train.mean-a.train.mean)||a.horizon-b.horizon)[0];
  const v=proposal?.holdout;
  if(!v || v.n<20 || v.adjusted<=0.5 || sign*v.mean<=0 || sign*(v.mean-proposal.benchmark.mean)<=0)
    return {reason:'nessuna conferma fuori campione con bid/ask della stessa finestra',observed,signal:null};
  return {reason:null,observed,signal:{schema:'tr-tattico-v1',side,isin:id,name:product.name,capitalEUR:capital,asOf,quoteAt:Math.min(quote.askAt,quote.bidAt),
    bid:quote.bid,ask:quote.ask,exchange:venue,productType:'ETF',horizonSessions:proposal.horizon,validated:true,held:!!holding,heldAt:holding?.heldAt||null,
    eventKey:'tactical-v1|'+today.replaceAll('-','')+'|'+side+'|'+id,netEUR:v.mean,probability:v.winRate,leverage:sideFactor,productSource:product.sourceUrl,
    validation:{method:METHOD,sampleSize:v.n,trainSize:proposal.train.n,winRate:v.winRate,winLower95:v.lower,winLowerAdjusted:v.adjusted,
      meanNetEUR:v.mean,baselineNetEUR:proposal.benchmark.mean,source:'Trade Republic ticker · '+venue+' EUR',window:key,cutoff:series.days.at(-1),
      basis:'bid/ask della stessa finestra: ingresso ask, uscita bid; confronto col ricavo della vendita per strumenti detenuti'}}};
}
