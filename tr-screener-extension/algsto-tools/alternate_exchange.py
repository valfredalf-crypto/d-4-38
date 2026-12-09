"""Try the other independently identified German listing when the first is short. No time-series stitching."""
import concurrent.futures,collections,json,pathlib
import collect_exchange as cc
D=cc.D;primary=D/'exchange'
base={x['isin']:x for x in map(json.loads,(primary/'manifest.jsonl').open())}
variants={x['isin']:x['venues'] for x in map(json.loads,(primary/'mapping.jsonl').open())}
ROOT=D/'exchange-alt';cc.ROOT=ROOT;cc.RAW=ROOT/'raw-batches';cc.DAILY=ROOT/'daily'
for p in (ROOT,cc.RAW,cc.DAILY):p.mkdir(exist_ok=True)
tasks=[]
for isin,row in base.items():
 if row['status']=='daily_price_only' and row['n']>=1260:continue
 for v in variants[isin]:
  if v['venue']!=row['venue']:tasks.append(v)
mf=ROOT/'manifest.jsonl';done=set()
if mf.exists():done={x['isin'] for x in map(json.loads,mf.open())}
tasks=[x for x in tasks if x['isin'] not in done]
chunks=[tasks[i:i+18] for i in range(0,len(tasks),18)];it=iter(chunks)
with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool,mf.open('a',buffering=1) as out:
 pending=set()
 def enqueue():
  if not cc.stop.is_set() and (item:=next(it,None)):pending.add(pool.submit(cc.batch,item))
 for j in range(4):enqueue()
 while pending:
  ready,_=concurrent.futures.wait(pending,return_when=concurrent.futures.FIRST_COMPLETED)
  for f in ready:
   pending.remove(f)
   for r in f.result():out.write(json.dumps(r)+'\n')
   enqueue()
alt={x['isin']:x for x in map(json.loads,mf.open()) if x['status']=='daily_price_only'}
chosen={id:v for id,v in base.items() if v['status']=='daily_price_only'};missing=huge=swaps=0
for id,v in alt.items():
 old=chosen.get(id)
 if old and (v['end']<old['end'] or v['n']<=old['n']*1.1):continue
 if old:swaps+=1;huge+=int(old['n']<1260<=v['n'])
 else:missing+=1
 chosen[id]=v
with (ROOT/'preferred.jsonl').open('w') as f:
 for r in chosen.values():f.write(json.dumps(r)+'\n')
print(json.dumps({'attempted':len(tasks),'validAlternate':len(alt),'ISINRecovered':missing,'deeperListingChosen':swaps,'new1260Plus':huge,'preferredCount':len(chosen)}),flush=True)
