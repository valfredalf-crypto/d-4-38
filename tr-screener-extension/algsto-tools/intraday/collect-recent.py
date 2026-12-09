"""Historically dated, same-venue, observed intraday returns for verified EUR listings."""
from __future__ import annotations
import argparse,collections,concurrent.futures,datetime as dt,gzip,hashlib,json,math,os,pathlib,re,threading,time
import urllib.error,urllib.parse,urllib.request
from zoneinfo import ZoneInfo
from email.utils import parsedate_to_datetime
DIR=pathlib.Path(__file__).resolve().parent
UTC=dt.timezone.utc
BERLIN=ZoneInfo('Europe/Berlin')
WINDOWS=(15,30,60,120,720)
RATE_LOCK=threading.Lock()
NEXT=0.0
RESUME_AT=0.0
HALT=threading.Event()
def j(x):
    return json.dumps(x,separators=(',',':'),ensure_ascii=False,allow_nan=False).encode()
def iso(t):
    return dt.datetime.fromtimestamp(t/1000,UTC).isoformat(timespec='milliseconds').replace('+00:00','Z')
def atom(p,b):
    p.parent.mkdir(parents=True,exist_ok=True)
    temp=p.with_name(p.name+'.tmp-'+str(os.getpid())+'-'+str(threading.get_ident()))
    temp.write_bytes(b);os.replace(temp,p)
def digest(b):return hashlib.sha256(b).hexdigest()
def get_market(rows,interval,period,rawdir,rate):
    global NEXT,RESUME_AT
    symbols=','.join(x['symbol'] for x in rows)
    url='https://query1.finance.yahoo.com/v7/finance/spark?'+urllib.parse.urlencode(dict(symbols=symbols,range=period,interval=interval))
    key=digest(url.encode())[:18];packed=rawdir/(key+'.json.gz')
    if packed.is_file():return json.loads(gzip.decompress(packed.read_bytes())),url,key
    for attempt in range(3):
        with RATE_LOCK:
            if HALT.is_set():raise ValueError('source stopped')
            time.sleep(max(0,NEXT-time.monotonic()));NEXT=time.monotonic()+1/rate
        try:
            req=urllib.request.Request(url,headers={'User-Agent':'Mozilla/5.0 (public intraday markets)','Accept-Encoding':'gzip'})
            with urllib.request.urlopen(req,timeout=22) as response:
                raw=response.read(12*1024*1024);content=gzip.decompress(raw) if response.headers.get('Content-Encoding')=='gzip' else raw
            data=json.loads(content);atom(packed,gzip.compress(content,compresslevel=2,mtime=0));return data,url,key
        except urllib.error.HTTPError as ex:
            if ex.code in (401,403):
                with RATE_LOCK:RESUME_AT=max(RESUME_AT,time.time()+86400)
                HALT.set();raise
            if ex.code==429:
                wait=ex.headers.get('Retry-After','60')
                try:delay=int(wait) if wait.isdecimal() else parsedate_to_datetime(wait).timestamp()-time.time()
                except (ValueError,TypeError):delay=60
                with RATE_LOCK:
                    NEXT=max(NEXT,time.monotonic()+max(30,delay))
                    RESUME_AT=max(RESUME_AT,time.time()+max(30,delay))
                if attempt==2:HALT.set()
            elif ex.code<500:raise
        except (TimeoutError,urllib.error.URLError):pass
        time.sleep(2**attempt)
    raise RuntimeError('source retries exhausted')
def observed(r,resp,now_ms,interval='5m'):
    meta=resp['meta'];mic=r['venue'];mins=int(interval[:-1]);step=mins*60000
    if not (meta.get('symbol')==r['symbol'] and meta.get('currency')=='EUR' and meta.get('exchangeName')=={'XETR':'GER','XFRA':'FRA'}[mic] and meta.get('instrumentType')==('ETF' if r['kind']=='etf' else 'EQUITY') and meta.get('dataGranularity')==interval and meta.get('exchangeTimezoneName')=='Europe/Berlin'):raise ValueError('mapping_source_mismatch')
    times=resp.get('timestamp') or [];prices=resp.get('indicators',{}).get('quote',[{}])[0].get('close') or []
    if len(times)!=len(prices) or not times:raise ValueError('no_intraday_bars')
    period=meta.get('currentTradingPeriod',{}).get('regular') or {};start=(period.get('start')or 0)*1000;end=(period.get('end')or 0)*1000
    data={};conflicts=set()
    # The final spot-price suffix occasionally lands exactly on a 5-minute boundary.
    if times[-1] == meta.get('regularMarketTime'):
        times, prices = times[:-1], prices[:-1]
    for t,p in zip(times,prices):
        if not isinstance(t,int) or t%int(step/1000) or not isinstance(p,(int,float)) or not math.isfinite(p) or p<=0:continue
        # The provider may suffix the bitmap with the instantaneous regularMarketPrice.
        # It is distinguishable by timestamp at/after today's exchange close or non-grid.
        begin=t*1000;completed=begin+step
        if completed>now_ms or start and end and begin>=start and completed>end:continue
        if completed in data and p!=data[completed]:conflicts.add(completed)
        data[completed]=p
    for t in conflicts:data.pop(t,None)
    if len(data)<2:raise ValueError('insufficient_completed_bars')
    desc=sorted(data,reverse=True);latest=desc[0];day=dt.datetime.fromtimestamp(latest/1000,BERLIN).date()
    # Only the last published session is represented. Each result gets its own end time.
    # No filling missing bars; both closing marks must be supplied at exactly the horizon.
    marks={}
    for w in WINDOWS:
        delta=w*60000
        for to in desc:
            if latest-to>30*60000 or dt.datetime.fromtimestamp(to/1000,BERLIN).date()!=day:break
            before=to-delta
            if before not in data:continue
            v=100*(data[to]/data[before]-1)
            if not math.isfinite(v):continue
            marks[str(w)]={'fromAt':before,'toAt':to,'fromPrice':data[before],'toPrice':data[to],'changePct':round(v,8)}
            break
    if not marks:raise ValueError('no_exact_pairs')
    return {'kind':r['kind'],'exchange':mic,'currency':'EUR','source':'Yahoo Finance','resolutionMs':step,'latestBarAt':latest,'observed':marks}
def select_source(variants):
    # A single listing per ISIN, deterministically first Xetra then Frankfurt from the EUR master.
    return sorted(variants,key=lambda x:(x['venue']!='XETR',x['symbol']))[0]
def write_payload(root,run,now_ms):
    rows={};quality=collections.Counter();status=collections.Counter();seen=set()
    for l in (run/'manifest.jsonl').open():
        d=json.loads(l);isin=d['isin'];seen.add(isin);status[d['status']]+=1
        if d['status']!='ok':continue
        rec=d['row'];rows[isin]=rec
        for h,o in rec['observed'].items():
            quality[rec['kind'],h]+=1
    out=run/'publish';out.mkdir(exist_ok=True)
    sh=[];chunk={};size=0
    def flush():
        nonlocal chunk,size
        if not chunk:return
        key='rows-%04d.json'%len(sh);b=j({'rows':chunk})
        atom(out/key,b);sh.append({'file':key,'count':len(chunk),'size':len(b),'sha256':digest(b)})
        chunk={};size=0
    for isin,rec in sorted(rows.items()):
        z=len(j(rec))
        if size+z>350_000:flush()
        chunk[isin]=rec;size+=z+16
    flush()
    manifest={'schema':1,'asOf':iso(now_ms),'source':'Yahoo Finance, MIC e ISIN da Deutsche Börse','basis':'completed_bar_close','exactDuration':True,'maxEndLagFromLatestMinutes':30,'shards':sh}
    b=j(manifest);atom(out/'manifest.json',b)
    stat={'asOf':iso(now_ms),'manifestSha256':digest(b),'attempted':len(seen),'withObservations':len(rows),'statuses':dict(status),'deferUntil':int(RESUME_AT),'statusByHorizon':{k:{str(h):quality[k,str(h)] for h in WINDOWS} for k in ['stock','etf']},'bytes':sum(x['size'] for x in sh),'shards':len(sh)}
    atom(run/'summary.json',j(stat));return stat
def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--mapping',type=pathlib.Path,required=True)
    parser.add_argument('--exclude',type=pathlib.Path,required=True)
    parser.add_argument('--run',type=pathlib.Path,required=True)
    parser.add_argument('--rate',type=float,default=3.0);parser.add_argument('--workers',type=int,default=4);parser.add_argument('--interval',choices=['5m','1m'],default='5m');parser.add_argument('--period',choices=['1d','5d'],default='5d');parser.add_argument('--limit',type=int)
    args=parser.parse_args();run=args.run.resolve();run.mkdir(parents=True,exist_ok=True)
    rawdir=run/'raw';rawdir.mkdir(exist_ok=True)
    excluded=json.loads(args.exclude.read_text());allrows=[select_source(d['venues']) for d in map(json.loads,args.mapping.read_text().splitlines()) if d['isin'] not in excluded]
    anchors={'US0378331005','IE00B4L5Y983','DE0007164600','IE00B3RBWM25','DE0002635307'}
    allrows.sort(key=lambda r:(r['isin'] not in anchors,hashlib.sha256(r['isin'].encode()).hexdigest()))
    if args.limit is not None:allrows=allrows[:args.limit]
    mf=run/'manifest.jsonl';done={json.loads(l)['isin'] for l in mf.read_text().splitlines()} if mf.exists() else set()
    rows=[r for r in allrows if r['isin'] not in done];batches=iter(rows[i:i+18] for i in range(0,len(rows),18))
    meta_path=run/'run.json'
    if meta_path.exists():at=json.loads(meta_path.read_text())['asOfMs']
    else:
        at=int(time.time()*1000);atom(meta_path,j({'asOfMs':at,'asOf':iso(at),'eligible':len(allrows),'mappingSHA256':digest(args.mapping.read_bytes()),'excludedNonFunds':len(excluded),'endpoint':'https://query1.finance.yahoo.com/v7/finance/spark','interval':args.interval,'range':args.period}))
    def execute(rows):
        try:
            data,url,key=get_market(rows,args.interval,args.period,rawdir,max(.1,min(args.rate,5)));results={x['symbol']:x['response'][0] for x in data.get('spark',{}).get('result') or []}
        except Exception as e:return [{'isin':r['isin'],'status':'request_failed','reason':str(e)[:160]} for r in rows]
        batch=[]
        for r in rows:
            rec={'isin':r['isin'],'symbol':r['symbol'],'exchange':r['venue'],'batch':key}
            try:rec['row']=observed(r,results[r['symbol']],at,args.interval);rec['status']='ok'
            except (TypeError,KeyError,ValueError,IndexError) as e:rec['status']='unavailable';rec['reason']=str(e)[:100]
            batch.append(rec)
        return batch
    added=0
    with concurrent.futures.ThreadPoolExecutor(args.workers) as pool, mf.open('a',buffering=1) as stream:
        active=set()
        def add():
            if HALT.is_set():return
            b=next(batches,None)
            if b:active.add(pool.submit(execute,b))
        for _ in range(args.workers):add()
        while active:
            ready,active=concurrent.futures.wait(active,return_when=concurrent.futures.FIRST_COMPLETED)
            for future in ready:
                records=future.result()
                for r in records:stream.write(j(r).decode()+'\n')
                added+=len(records)
                if added==18 or added%1800==0:
                    print('progress',len(done)+added,'of',len(allrows),'batch-valid',sum(x['status']=='ok' for x in records),flush=True)
                add()
    print(json.dumps(write_payload(DIR,run,at)),flush=True)
if __name__=='__main__':main()
