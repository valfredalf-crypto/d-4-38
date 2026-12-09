"""XETR/XFRA-instrument master mapped to EUR Yahoo daily close, preserving exact current MIC+currency."""
import argparse, csv, concurrent.futures, datetime as dt, gzip, hashlib, io, json, math, os, pathlib, random, threading, time, urllib.error, urllib.parse, urllib.request, collections
from zoneinfo import ZoneInfo
D=pathlib.Path(os.environ['ALGSTO_RUN'])/'algsto-supplement'
ROOT=D/'exchange';RAW=ROOT/'raw-batches';DAILY=ROOT/'daily'
for p in (ROOT,RAW,DAILY):p.mkdir(exist_ok=True)
CATALOG=pathlib.Path(os.environ['ALGSTO_RUN'])/'algsto-bulk/catalog.json'
now=dt.datetime.fromisoformat(os.environ['ALGSTO_ASOF'].replace('Z','+00:00'));cutoff=now.astimezone(ZoneInfo('Europe/Berlin')).date().isoformat()
ds_cache={};tz=ZoneInfo('Europe/Berlin')
def session(t):
 if t not in ds_cache:ds_cache[t]=dt.datetime.fromtimestamp(t,tz).date().isoformat()
 return ds_cache[t]
def save(p,obj):p.write_text(json.dumps(obj,ensure_ascii=False),encoding='utf8')
def gz(path,data):
 tmp=path.with_suffix(path.suffix+'.tmp');tmp.write_bytes(gzip.compress(data,compresslevel=2,mtime=0));tmp.replace(path)
def checksum(s):
 if not s or len(s)!=12 or not s[:2].isalpha() or not s.isalnum() or not s[-1].isdigit():return False
 digits=''.join(str(ord(x)-55) if x.isalpha() else x for x in s.upper())
 return sum(sum(map(int,str(int(n)*[1,2][i%2]))) for i,n in enumerate(reversed(digits)))%10==0
def catalog():
 univ={r['isin']:(r['type'],r['name']) for r in json.loads(CATALOG.read_bytes())['items']}
 class_evidence=collections.defaultdict(set)
 by={};alternates=collections.defaultdict(list);counts={}
 for file,suffix in [('xetra','.DE'),('frankfurt','.F')]:
  with (D/(file+'.csv')).open(encoding='latin-1',newline='') as f:
   market=f.readline().split(';')[1].strip();asof=f.readline().split(';')[1].strip();rr=csv.DictReader(f,delimiter=';');seen=collections.defaultdict(list)
   for e in rr:
    isin=e['ISIN'];sym=e['Mnemonic'].strip()
    if not checksum(isin) or not sym or not all(c.isalnum() or c in '.-' for c in sym) or e['Currency']!='EUR' or e['MIC Code']!=market or e['Instrument Status']!='Active':continue
    itype=e['Instrument Type']
    if isin in univ and univ[isin][0]=='etf':class_evidence[isin].add(itype)
    if isin not in univ:
     seen[sym+suffix].append({'isin':isin});continue
    typ,name=univ[isin]
    if (typ=='etf' and itype!='ETF') or (typ=='stock' and itype!='CS'):continue
    seen[sym+suffix].append(dict(isin=isin,symbol=sym+suffix,venue=market,dbType=itype,kind=typ.lower(),officialName=e['Instrument'],catalogName=name,wkn=e['WKN'],masterAsOf=asof))
   for symbol,rows in seen.items():
    if len({r['isin'] for r in rows})!=1:continue
    row=next((x for x in rows if 'venue' in x),None)
    if row is None:continue
    alternates[row['isin']].append(row)
    if row['isin'] not in by:by[row['isin']]=row
   counts[market]=len(seen)
 exclusion_file=D/'confirmed-non-funds.json'
 exclusions=json.loads(exclusion_file.read_bytes()) if exclusion_file.exists() else {}
 for isin,types in class_evidence.items():
  if len(types)==1 and types.issubset({'ETC','ETN'}):exclusions[isin]=next(iter(types))
  elif 'ETF' in types and isin in exclusions:raise ValueError('Conflitto nella classificazione ufficiale di '+isin)
 save(exclusion_file,exclusions)
 save(ROOT/'reference.json',{'membershipFile':'public ISIN/type catalog','equitiesETF':len(univ),'uniqueMapped':len(by),'byVenue':counts,'files':{x:{'url':(D/(x+'.url')).read_text(),'sha256':hashlib.sha256((D/(x+'.csv')).read_bytes()).hexdigest()} for x in ('xetra','frankfurt')},'mapping':'Exact ISIN + MIC + trading currency EUR + asset class + active status, excluding ETC, ETN, duplicate mnemonics on same venue; XETRA preferred to Frankfurt. Current catalog only.'})
 with (ROOT/'mapping.jsonl').open('w') as f:
  for isin,variants in sorted(alternates.items()):f.write(json.dumps({'isin':isin,'venues':variants},ensure_ascii=False)+'\n')
 return list(by.values()),alternates
lock=threading.Lock();next_request=0;stop=threading.Event()
def fetch(url):
 global next_request
 for retry in range(3):
  with lock:
   if stop.is_set():raise ValueError('source stopped')
   sleep=max(0,next_request-time.monotonic());time.sleep(sleep);next_request=time.monotonic()+.30
  try:
   with urllib.request.urlopen(urllib.request.Request(url,headers={'User-Agent':'Mozilla/5.0 (compatible; public market-history study)','Accept-Encoding':'gzip'}),timeout=15) as f:
    b=f.read(16000000);return gzip.decompress(b) if f.headers.get('Content-Encoding')=='gzip' else b
  except urllib.error.HTTPError as ex:
   if ex.code in (401,403):stop.set();raise
   if ex.code==429:
    wait=max(30,int(ex.headers.get('Retry-After','60')));print('provider rate limit',wait,flush=True)
    with lock:next_request=max(next_request,time.monotonic()+wait)
    if retry==2:stop.set()
   elif ex.code<500:raise
  except (TimeoutError,urllib.error.URLError):pass
  time.sleep(2**retry)
 raise RuntimeError('source retries exhausted')
def batch(rows):
 token=hashlib.sha256(','.join(r['symbol'] for r in rows).encode()).hexdigest()[:16]
 url='https://query1.finance.yahoo.com/v7/finance/spark?'+urllib.parse.urlencode({'symbols':','.join(r['symbol'] for r in rows),'range':'10y','interval':'1d'})
 rf=RAW/(token+'.json.gz')
 try:
  if rf.exists():b=gzip.decompress(rf.read_bytes())
  else:b=fetch(url);gz(rf,b)
  bundle=json.loads(b)['spark'];items={i['symbol']:i for i in bundle['result'] or []};source_sha=hashlib.sha256(b).hexdigest()
 except Exception as e:return [{**r,'status':'request_failed','detail':str(e)[:200],'url':url} for r in rows]
 result=[]
 for r in rows:
  rec={**r,'status':'pending','url':url,'rawBatch':str(rf.relative_to(D)),'sourceSha256':source_sha}
  try:
   j=items[r['symbol']]['response'][0];m=j['meta'];checks=[m.get('symbol')==r['symbol'],m.get('currency')=='EUR',m.get('exchangeName')==('GER' if r['venue']=='XETR' else 'FRA'),m.get('instrumentType')==('ETF' if r['kind']=='etf' else 'EQUITY'),m.get('dataGranularity')=='1d',m.get('exchangeTimezoneName')=='Europe/Berlin']
   rec.update(providerName=m.get('longName',m.get('shortName')),timezone=m.get('exchangeTimezoneName'))
   if not all(checks):raise ValueError('provider_metadata_mismatch '+str(checks))
   ts=j['timestamp'];px=j['indicators']['quote'][0]['close']
   if len(ts)!=len(px):raise ValueError('length mismatch')
   days={};omitted=0
   for t,p in zip(ts,px):
    if not isinstance(t,(int,float)) or not isinstance(p,(int,float)) or not math.isfinite(p) or p<=0:omitted+=1;continue
    date=session(t)
    if date>=cutoff:continue
    if date in days and days[date]!=p:raise ValueError('conflicting duplicate day')
    days[date]=p
   if len(days)<20:raise ValueError('insufficient sessions')
   order=sorted(days)
   values=[days[d] for d in order];ratios=[b/a for a,b in zip(values,values[1:])]; extreme=sum(x<.5 or x>2 for x in ratios); flat=sum(x==1 for x in ratios)
   norm='date,close_eur\n'+''.join(d+','+str(days[d])+'\n' for d in order);packed=norm.encode();fn=DAILY/(r['isin']+'.csv.gz');gz(fn,packed)
   rec.update(status='daily_price_only',file=str(fn.relative_to(D)),sha256=hashlib.sha256(packed).hexdigest(),start=order[0],end=order[-1],n=len(order),nonpositiveOrNullOmitted=omitted,jumpsOver2x=extreme,unchangedIntervals=flat,latestCloseEUR=values[-1])
  except (ValueError,TypeError,KeyError,IndexError) as e:rec.update(status='not_usable',detail=str(e)[:195])
  result.append(rec)
 return result
def main():
 rows,_=catalog();rng=random.Random(42691);rng.shuffle(rows);xs=[r for r in rows if r['venue']=='XETR'];fs=[r for r in rows if r['venue']=='XFRA'];rows=xs+fs
 mf=ROOT/'manifest.jsonl';done=set()
 if mf.exists():
  for line in mf.read_text().splitlines():
   entry=json.loads(line)
   if entry['status']!='request_failed':done.add(entry['isin'])
 rows=[r for r in rows if r['isin'] not in done];batches=[rows[i:i+18] for i in range(0,len(rows),18)]
 with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool, mf.open('a',buffering=1) as out:
  pending={};n=0;source=iter(batches)
  def enqueue():
   if not stop.is_set():
    item=next(source,None)
    if item:pending[pool.submit(batch,item)]=1
  for i in range(4):enqueue()
  while pending:
   ready,_=concurrent.futures.wait(pending.keys(),return_when=concurrent.futures.FIRST_COMPLETED)
   for f in ready:
    del pending[f];data=f.result()
    for rec in data:out.write(json.dumps(rec,ensure_ascii=False)+'\n')
    n+=len(data)
    if n%360==0:print('processed',n,'of',len(rows),flush=True)
    enqueue()
 print('processed',n,'remaining',len(rows)-n,'earlyStop',stop.is_set(),flush=True)
 if stop.is_set():raise RuntimeError('Accesso o limite del provider. Conservati solo i batch conclusi.')
if __name__=='__main__':main()
