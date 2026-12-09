"""Publish public instrument metadata, compact distributions and holdout diagnostics."""
import os, argparse, csv, gzip, hashlib, json, statistics, math
from collections import Counter, defaultdict
from datetime import datetime, timezone
from pathlib import Path
ROOT=Path(os.environ['ALGSTO_RUN'])/'algsto-data'
BASE_URL=os.environ.get('ALGSTO_BASE_URL','').rstrip('/')
HORIZONS=('1w','3m','6m','1y')
ORIGINS=json.loads(os.environ['ALGSTO_ORIGINS']);ANCHOR=ORIGINS[0]
def bytes_of(x):
    return json.dumps(x,separators=(',',':'),ensure_ascii=False,allow_nan=False).encode()
def sha(b):return hashlib.sha256(b).hexdigest()
def append_scores(store,k,rec):
    bucket=store[k];bucket['all']+=1;bucket[rec['status']]+=1
    if rec['status']!='matured':return
    a=rec['observedNetPct'];p=rec['predictedNetPct'];b=rec['baselineNetPct'];q=rec['probabilityProfitPct']/100
    bucket['ae'].append(abs(a-p));bucket['base'].append(abs(a-b));bucket['brier'].append((q-float(a>0))**2)
    bucket['p10hits']+=int(a<=rec['p10NetPct']);bucket['direction']+=int((a>0)==(p>0));bucket['positive']+=int(a>0)
def summary(b):
    def mean(k):return round(statistics.fmean(b[k]),5) if b[k] else None
    n=b['matured']
    return {'considered':b['all'],'matured':n,'immature':b['immature'],'uncertain':b['uncertain'],'unavailable':b['unavailable'],
        'modelMAEpp':mean('ae'),'flatMAEpp':mean('base'),'modelMedianAbsErrorPp':round(statistics.median(b['ae']),5) if n else None,
        'flatMedianAbsErrorPp':round(statistics.median(b['base']),5) if n else None,'brierScore':mean('brier'),
        'observedAtOrBelowP10Pct':round(100*b['p10hits']/n,3) if n else None,'signCorrectPct':round(100*b['direction']/n,3) if n else None,'realizedPositivePct':round(100*b['positive']/n,3) if n else None}
def bucket():return dict(all=0,matured=0,unavailable=0,immature=0,uncertain=0,ae=[],base=[],brier=[],p10hits=0,direction=0,positive=0)
def main():
    parser=argparse.ArgumentParser();parser.add_argument('snapshot');parser.add_argument('--as-of',default=os.environ['ALGSTO_ASOF']);parser.add_argument('--out',type=Path,default=ROOT/'publish');args=parser.parse_args()
    folder=args.out/'snapshots'/args.snapshot;folder.mkdir(parents=True,exist_ok=True)
    class_path=ROOT.parent/'algsto-supplement/confirmed-non-funds.json'
    excluded=json.loads(class_path.read_bytes()) if class_path.exists() else {}
    class_evidence=json.loads(Path(__file__).with_name('confirmed-non-fund-evidence.json').read_bytes())
    full={r['isin']:r for r in json.loads((ROOT.parent/'algsto-bulk/catalog.json').read_text())['items']}
    report=defaultdict(bucket);roll=defaultdict(bucket);eligible=Counter();stored=Counter();years=Counter();status=Counter(); sources=Counter()
    shards=[];shard={};totalbytes=0; samples={};methods=set();model_ids=set();asof=args.as_of
    def flush():
        nonlocal shard,totalbytes
        if not shard:return
        payload=bytes_of({'rows':shard});name='rows-%04d.json'%len(shards);(folder/name).write_bytes(payload)
        shards.append(dict(file=name,count=len(shard),sha256=sha(payload),size=len(payload)));totalbytes+=len(payload);shard={}
    for isin,asset in sorted(full.items()):
        src=ROOT/'calculated'/(isin+'.json');kind=asset['type']
        if src.exists() and (ROOT/'input'/(isin+'.json.gz')).exists() and isin not in excluded:
            rec=json.loads(src.read_text());e=rec['entry'];folds=rec['folds'];methods.add(rec['fingerprint'].split(':')[0]);sources[e['historySource']]+=1;stored[kind]+=1
        else:
            e={'kind':kind,'name':asset['name'] or isin,'historySource':'Nessuno storico EUR verificato','priceBasis':'unavailable','exchange':None,'identityEvidence':'ISIN del catalogo Trade Republic','currency':'EUR','historyDigest':None,'historyReason':'Storico verificabile assente','fits':{},'replay':{}}
            folds={}
            if isin in excluded:
                e['excludedAssetClass']=excluded[isin]
                e['historyReason']='Titolo di debito '+excluded[isin]+' secondo i master di borsa, fuori classifica fondi ETF'
                evidence=class_evidence.get(isin)
                if evidence and evidence['assetClass']==excluded[isin]:
                    e['name']=evidence['name']
                    e['historyReason']=evidence['reason']
        for h in HORIZONS:
            f=e['fits'].get(h,{})
            if f.get('status')=='available':
                model_ids.add(f['modelId'])
                lim=12 if f['cadence']=='weekly' else 7
                cur_ms=datetime.fromisoformat(asof.replace('Z','+00:00')).timestamp()*1000
                if 0<=cur_ms-f['historyAt']<=lim*86400000:
                    eligible[kind,h]+=1
                    for y in f['yearsUsed']:years[kind,h,y]+=1
                else:status['stale']+=1
                if len(samples)<8 and h=='1y' and e['replay'].get(h,{}).get('status')=='matured' and sum(1 for v in samples.values() if v['kind']==kind)<4:
                    samples[isin]=e
            else:status[f.get('code','no_history')]+=1
            r=e['replay'].get(h,{'status':'unavailable'})
            append_scores(report,(kind,h),r);append_scores(report,('all',h),r)
            for x in folds.get(h,[]):
                append_scores(roll,(kind,h),x);append_scores(roll,('all',h),x)
        shard[isin]=e
        if len(shard)>=58:flush()
    flush()
    if len(methods)!=1:raise RuntimeError('Mixed engine builds in fit store (%s)'%methods)
    if len(model_ids)!=1:raise RuntimeError('Nessuna stima verificabile o modello misto')
    model_id=next(iter(model_ids))
    details={'asOf':asof,'anchor':ANCHOR,'universe':dict(Counter(r['type'] for r in full.values())),
      'excludedNonFunds':dict(Counter(typ for isin,typ in excluded.items() if isin in full)),'seriesWithHistory':dict(stored),'sources':dict(sources),'current':{k:{h:eligible[k,h] for h in HORIZONS}for k in ('stock','etf')},
      'trainingYearsUsed':{k:{h:{str(y):years[k,h,y] for y in (1,3,5)}for h in HORIZONS}for k in ('stock','etf')},
      'unavailableCountsPerInstrumentHorizon':dict(status),'anchorResults':{k:{h:summary(report[k,h]) for h in HORIZONS}for k in ('all','stock','etf')},
      'additionalRollingResults':{k:{h:summary(roll[k,h]) for h in HORIZONS}for k in ('all','stock','etf')},
      'method':{'modelId':model_id,'engineSha256':next(iter(methods)),'currency':'EUR','capitalEUR':5000,'scenarioSpreadBps':20,'perOrderEUR':1,'positiveCapitalGainRate':.26,'annualStampRate':.002,'stockDividendAssumption':'15% estero poi 26% Italia','etfDividendAssumption':'26% Italia','origins':ORIGINS,
      'comparison':'Prezzo invariato, stesso spread, imposte e dividendi ipotizzati; errori in punti percentuali di rendimento netto, Brier per probabilità di utile, frequenza di esiti sotto P10',
      'limitations':['Universo del catalogo fornito: delisting, appartenenza storica e revisioni dei provider non ricostruibili integralmente. Simulazione retrospettiva.','Storici nativi e di provider non rettificati: esclusione degli intervalli con salti sospetti o buchi di copertura, anche se il salto fosse reale; esiti incerti separati.','Prezzi di scenario e imposte esemplificative. Le distribuzioni documentate sono separate dal netto sul solo prezzo. Nessuna misurazione di eseguibilità retrospettiva.','Finestre sovrapposte, risultati non indipendenti. Non si presume una capacità predittiva dal solo ricalcolo identico.']}}
    check=bytes_of(details);(folder/'backtest.json').write_bytes(check)
    manifest={'schema':1,'snapshotId':args.snapshot,'asOf':asof,'anchor':ANCHOR,'modelId':model_id,'report':{'file':'backtest.json','sha256':sha(check),'size':len(check)},'shards':shards}
    m=bytes_of(manifest);(folder/'manifest.json').write_bytes(m);digest=sha(m)
    base='snapshots/'+args.snapshot+'/manifest.json'
    (args.out/'index.json').write_bytes(bytes_of({'schema':1,'snapshotId':args.snapshot,'asOf':asof,'manifest':base,'manifestSha256':digest}))
    seed={'schema':1,'asOf':asof,'anchor':ANCHOR,'manifestUrl':(BASE_URL+'/' if BASE_URL else '')+base,'manifestSha256':digest,'rows':samples}
    (ROOT/('seed-'+args.snapshot+'.json')).write_bytes(bytes_of(seed))
    (ROOT/('result-'+args.snapshot+'.json')).write_text(json.dumps(details,indent=2,ensure_ascii=False))
    print(json.dumps({'snapshot':args.snapshot,'engine':list(methods),'manifestSha256':digest,'count':len(full),'sourceSeries':dict(stored),'current':details['current'],'shards':len(shards),'bytes':totalbytes,'anchorAll':details['anchorResults']['all']},indent=2))
if __name__=='__main__':main()
