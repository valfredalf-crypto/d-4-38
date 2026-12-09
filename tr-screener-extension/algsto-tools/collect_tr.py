"""Public Trade Republic chart collection. No account data or credentials."""
import argparse,asyncio,gzip,hashlib,itertools,json,math,os,signal,time,uuid
from datetime import datetime,timezone
from pathlib import Path
import websockets
ROOT=Path(os.environ['ALGSTO_RUN'])/'algsto-bulk'
URL='wss://api.traderepublic.com/'
WEEK=604800000
CUTOFF=int(datetime.fromisoformat(os.environ['ALGSTO_ANCHOR']).replace(tzinfo=timezone.utc).timestamp()*1000)
AS_OF=int(datetime.fromisoformat(os.environ['ALGSTO_ASOF'].replace('Z','+00:00')).timestamp()*1000)
def iso(t=None):return datetime.fromtimestamp(t/1000 if t is not None else time.time(),timezone.utc).isoformat()
def j(x):return json.dumps(x,ensure_ascii=False,separators=(',',':'),allow_nan=False)
def atom(path,data):
 tmp=path.with_name(path.name+'.tmp-'+str(os.getpid()));tmp.write_bytes(data);os.replace(tmp,path)
def compressed(path,data):
 atom(path,gzip.compress(data,compresslevel=2,mtime=0))
def write_line(path,obj):
 with path.open('a',encoding='utf8') as f:f.write(j(obj)+'\n')
def finite(x):
 try:
  y=float(x);return y if math.isfinite(y) and y>0 else None
 except (TypeError,ValueError):return None
class Wire:
 def __init__(self):self.pending={};self.ids=itertools.count(100);self.send_lock=asyncio.Lock();self.next_send=0
 async def connect(self):
  self.ws=await websockets.connect(URL,origin='https://app.traderepublic.com',open_timeout=12,close_timeout=3,ping_interval=20,max_size=8*1024*1024)
  await self.ws.send('connect 31 {"locale":"it"}')
  if await asyncio.wait_for(self.ws.recv(),10)!='connected':raise RuntimeError('No public connected ack')
  self.pump=asyncio.create_task(self.recv())
 async def recv(self):
  try:
   async for msg in self.ws:
    parts=msg.split(' ',2)
    if len(parts)<2 or not parts[0].isdigit():continue
    future=self.pending.get(int(parts[0]))
    if future and not future.done():
     if len(parts)==3 and parts[1] in ('A','E'):future.set_result((parts[1],parts[2]))
     elif parts[1]=='C':future.set_result(('C','null'))
  finally:
   for ft in list(self.pending.values()):
    if not ft.done():ft.set_exception(ConnectionError('Public market socket closed'))
 async def query(self,data):
  i=next(self.ids)
  async with self.send_lock:
   await asyncio.sleep(max(0,self.next_send-time.monotonic()));self.next_send=time.monotonic()+1/self.rate
   f=asyncio.get_running_loop().create_future();self.pending[i]=f
   try:await self.ws.send('sub '+str(i)+' '+j(data))
   except Exception:self.pending.pop(i,None);raise
  try:return await asyncio.wait_for(f,9)
  finally:
   self.pending.pop(i,None)
   try:await self.ws.send('unsub '+str(i))
   except Exception:pass
 async def close(self):
  await self.ws.close();await asyncio.gather(self.pump,return_exceptions=True)
class RateLimit(Exception):pass
def norm(record,raw,at):
 bars=raw.get('aggregates',[]);step=raw.get('resolution');quotes=[];rejected=0;prev=None;changed=0
 if step!=WEEK:return [],{'reason':'resolution not confirmed as weekly','resolutionMs':step,'rawBars':len(bars)}
 for bar in bars:
  t=bar.get('time');c=finite(bar.get('close'))
  if not isinstance(t,int) or c is None or t+step>at or t+step<=0 or (prev is not None and t<=prev):
   rejected+=1;continue
  # The close is safely available from the next weekly bucket. Retain the broker's unaltered close.
  quotes.append([t+step,c]);prev=t
  adj=finite(bar.get('adjValue'))
  if adj is not None and not math.isclose(adj,c,rel_tol=1e-10):changed+=1
 return quotes,{'resolutionMs':step,'rawBars':len(bars),'excludedInvalidOrUnclosed':rejected,'differentAdjValue':changed}
async def query(wire,query):
 try: kind,body=await wire.query(query)
 except TimeoutError:return None,'no reply within 9 s','instrument_timeout'
 if kind!='A':
  if any(s in body.lower() for s in ('rate limit','too many','limit exceeded','429')):raise RateLimit(body[:160])
  return None,body,'upstream_'+kind
 try:obj=json.loads(body)
 except ValueError:return None,body,'invalid_json'
 if not isinstance(obj,dict):return None,body,'invalid_shape'
 return obj,body,None
async def pull(row,wire):
 isin=row['isin'];at=int(time.time()*1000);rec={**row,'startedAt':iso(at),'source':'Trade Republic public websocket','endpoint':URL,'range':'5y'}
 home,home_raw,err=await query(wire,{'type':'homeInstrumentExchange','id':isin})
 if err:rec.update(status='timeout_home' if err=='instrument_timeout' else 'unavailable_home',detail=err,errorBody=home_raw[:220]);return rec
 exchange=home.get('exchangeId');cc=home.get('currency');cc=cc.get('id') if isinstance(cc,dict) else cc
 if not exchange or not cc:rec.update(status='missing_venue_or_currency',homeExchange=exchange,currency=cc);return rec
 rec.update(exchange=exchange,currency=cc,currencyEvidence='homeInstrumentExchange currency.id; exact home venue used for chart')
 if cc!='EUR':rec.update(status='non_eur');return rec
 chartq={'type':'aggregateHistoryLight','range':'5y','id':isin+'.'+exchange}
 chart,body,error=await query(wire,chartq)
 if error:rec.update(status='timeout_chart' if error=='instrument_timeout' else 'unavailable_chart',detail=error,errorBody=body[:220]);return rec
 at=int(time.time()*1000);sha=hashlib.sha256(body.encode()).hexdigest();venue=chart.get('exchangeId') or chart.get('exchange')
 if isinstance(venue,dict):venue=venue.get('id')
 raw={'isin':isin,'receivedAt':iso(at),'endpoint':URL,'marketRequest':chartq,'homeRequest':{'type':'homeInstrumentExchange','id':isin},'homeResponse':home,'homeResponseSha256':hashlib.sha256(home_raw.encode()).hexdigest(),'chartResponseSha256':sha,'chartResponse':chart}
 if hashlib.sha256(j(chart).encode()).hexdigest()!=sha:raw['originalChartBody']=body
 compressed(ROOT/'raw'/f'{isin}.json.gz',j(raw).encode())
 rec.update(at=iso(at),raw='raw/'+isin+'.json.gz',chartResponseSha256=sha)
 if venue and venue!=exchange:rec.update(status='response_venue_conflict',replyVenue=venue);return rec
 rc=chart.get('currencyId') or chart.get('currency')
 if isinstance(rc,dict):rc=rc.get('id')
 if rc and rc!=cc:rec.update(status='response_currency_conflict',replyCurrency=rc);return rec
 quotes,info=norm(rec,chart,min(at,AS_OF))
 rec.update(info,rows=len(quotes),beforeCutoff=sum(t<CUTOFF for t,v in quotes))
 if not quotes:rec['status']='no_completed_weekly_bars';return rec
 # Maintain an independently readable per-ISIN result; writers only publish by atomic rename.
 doc={'isin':isin,'name':row['name'],'type':row['type'],'currency':cc,'venue':exchange,'basis':'TR raw close, price-only, adjustment and distribution policy unverified','asOf':iso(at),'availableAtRule':'bar time + resolution (next weekly bucket); incomplete bars excluded','cadence':'weekly','columns':['availableAtEpochMs','closeEUR'],'bars':quotes,'rawSha256':sha}
 compressed(ROOT/'weekly'/f'{isin}.json.gz',j(doc).encode());rec.update(status='ok',file='weekly/'+isin+'.json.gz',first=iso(quotes[0][0]),last=iso(quotes[-1][0]));return rec
async def main():
 p=argparse.ArgumentParser();p.add_argument('--rate',type=float,default=10);p.add_argument('--workers',type=int,default=4);p.add_argument('--limit',type=int,default=0);p.add_argument('--cursor-file',default='catalog.json');a=p.parse_args()
 for directory in ['raw','weekly']:(ROOT/directory).mkdir(exist_ok=True)
 catalog=json.loads((ROOT/a.cursor_file).read_bytes())['items']
 # A new command can resume after interruption. Check a normalized file exists before skipping success.
 manifest=ROOT/'manifest.jsonl';done={}
 if manifest.exists():
  for line in manifest.read_text().splitlines():
   try:
    x=json.loads(line);done[x['isin']]=x
   except ValueError:pass
 queue=[x for x in catalog if x['isin'] not in done or done[x['isin']]['status'].startswith('timeout') or (done[x['isin']]['status']=='ok' and not (ROOT/done[x['isin']]['file']).exists())]
 if a.limit:queue=queue[:a.limit]
 if a.rate<=0 or not 1<=a.workers<=8:raise ValueError('invalid rate or workers')
 completed=len(done);start=time.monotonic();index=0;delay=15;max_retries=5;retries=0
 while index<len(queue):
  wire=Wire();wire.rate=a.rate
  try:
   await wire.connect();paused=False;inflight={};consecutive_timeouts=0
   try:
    while index<len(queue) or inflight:
     while index<len(queue) and len(inflight)<(min(a.workers,2) if completed<32 else a.workers):
      r=queue[index];index+=1;inflight[asyncio.create_task(pull(r,wire))]=r
     ready,_=await asyncio.wait(inflight,return_when=asyncio.FIRST_COMPLETED)
     for task in ready:
      r=inflight.pop(task)
      try:res=task.result()
      except BaseException:queue.append(r);raise
      write_line(manifest,res);completed+=1;done[res['isin']]=res
      consecutive_timeouts=consecutive_timeouts+1 if res['status'].startswith('timeout') else 0
      if completed%50==0 or completed<=8:print('progress',completed,'of',len(catalog),'last',res['status'],flush=True)
      if consecutive_timeouts>=12:raise ConnectionError('12 consecutive empty/timeouts; persistent transport likely unavailable')
      if res['status']=='ok':retries=0;delay=15
   finally:
    for t,r in inflight.items():t.cancel();queue.append(r)
    await asyncio.gather(*inflight,return_exceptions=True)
    await wire.close()
  except (ConnectionError,OSError,TimeoutError,RateLimit,websockets.exceptions.WebSocketException,RuntimeError) as err:
   retries+=1
   write_line(ROOT/'transport-issues.jsonl',{'at':iso(),'error':str(err)[:200],'type':type(err).__name__,'suspensionSeconds':delay,'offset':index})
   if retries>=max_retries or isinstance(err,RateLimit):
    raise RuntimeError('Raccolta pubblica interrotta. Rieseguire per riprendere.') from err
   await asyncio.sleep(delay);delay=min(120,delay*2)
 counts={}
 for x in done.values():counts[x['status']]=counts.get(x['status'],0)+1
 print({'completed':completed,'coverage':counts,'elapsed':round(time.monotonic()-start,1)},flush=True)
if __name__=='__main__':asyncio.run(main())
