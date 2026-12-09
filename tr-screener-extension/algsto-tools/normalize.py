"""Normalise dated EUR histories for the instruments on the Trade Republic board."""
import argparse
import csv
import gzip
import hashlib
import json
import os
from collections import Counter
from datetime import datetime, date, time, timezone
from functools import lru_cache
from pathlib import Path

ROOT = Path(os.environ['ALGSTO_RUN'])/'algsto-data'
BULK = ROOT.parent / 'algsto-bulk'
SUP = ROOT.parent / 'algsto-supplement'
UTC = timezone.utc

@lru_cache(maxsize=20000)
def complete_date(day):
    return int(datetime.combine(date.fromisoformat(day[:10]), time(23, 59, 59), UTC).timestamp() * 1000)

def records(p):
    if p.exists():
        with p.open() as stream:
            for line in stream:
                try:
                    yield json.loads(line)
                except json.JSONDecodeError:
                    continue

def atomic(path, content):
    path.parent.mkdir(parents=True, exist_ok=True)
    incoming = path.with_suffix(path.suffix + '.new')
    incoming.write_bytes(content)
    incoming.replace(path)

def compact(obj):
    return json.dumps(obj, ensure_ascii=False, separators=(',', ':'), allow_nan=False).encode()

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--out', type=Path, default=ROOT/'input')
    args=parser.parse_args()
    members={r['isin']:r for r in json.loads((BULK/'catalog.json').read_text())['items']}
    excluded=json.loads((SUP/'confirmed-non-funds.json').read_bytes()) if (SUP/'confirmed-non-funds.json').exists() else {}
    precision=SUP/'justetf/qa-precision.json'
    avoid_provider=set(json.loads(precision.read_bytes()).get('excluded_isins',[])) if precision.exists() else set()
    priority={}
    for i,rec in enumerate(records(BULK/'manifest.jsonl')):
        if rec.get('status')=='ok':
            priority[rec['isin']]=[('tr',rec)]
    preferred=SUP/'exchange-alt/preferred.jsonl'
    for rec in records(preferred if preferred.exists() else SUP/'exchange/manifest.jsonl'):
        if rec.get('status')=='daily_price_only':
            priority.setdefault(rec['isin'],[]).append(('db',rec))
    for rec in records(SUP/'justetf/manifest.jsonl'):
        if rec.get('status')=='ok' and rec['isin'] not in avoid_provider:
            priority.setdefault(rec['isin'],[]).append(('etf',rec))
    for rec in records(SUP/'chart/manifest.jsonl'):
        if rec.get('status')=='daily_quote_and_adjusted':
            priority.setdefault(rec['isin'],[]).append(('chart',rec))
    policy_path=SUP/'justetf/distribution-policy.json'
    policies=json.loads(policy_path.read_text())['values'] if policy_path.exists() else {}
    counts=Counter();retained=set()
    for isin,variants in sorted(priority.items()):
        member=members.get(isin)
        if not member or isin in excluded:continue
        def quality(v):
            kind,r=v
            if kind=='tr':n=r.get('rows',0);span=n/52
            elif kind in ('db','chart'):span=r.get('n',0)/252
            else:
                start=r.get('first_date');end=r.get('last_date') or r.get('provider_last_completed_date')
                span=(date.fromisoformat(end)-date.fromisoformat(start)).days/365.25 if start and end else 0
            return (span>=3,span>=1,{'etf':4,'chart':3,'db':2,'tr':1}[kind],span)
        for k,r in sorted(variants,key=quality,reverse=True):
            current=args.out/(isin+'.json.gz')
            bars=[];dividends=[];cadence='daily';income='unknown';basis='native_price_observed'
            try:
                if k=='tr':
                    doc=json.loads(gzip.decompress((BULK/r['file']).read_bytes()))
                    if doc['isin']!=isin or doc['currency']!='EUR' or doc['rawSha256']!=r['chartResponseSha256'] or doc['venue']!=r['exchange']:
                        raise ValueError('trade republic identity/venue/digest mismatch')
                    bars=doc['bars'];cadence='weekly';venue=doc['venue'];rawsha=doc['rawSha256']
                    src='Trade Republic · aggregateHistoryLight 5y';identity='ISIN e sede Trade Republic, valuta EUR verificata';url='wss://api.traderepublic.com/'
                elif k=='chart':
                    source_path=SUP/r['file']
                    if hashlib.sha256(gzip.decompress(source_path.read_bytes())).hexdigest()!=r['sha256']:
                        raise ValueError('chart digest mismatch')
                    uncertain=False
                    with gzip.open(source_path,'rt') as f:
                        for x in csv.DictReader(f):
                            bars.append([complete_date(x['date']),float(x['close_eur'])])
                            for event in json.loads(x['events_json']):
                                if event.get('type') in ('dividends','capitalGains'):
                                    if event.get('currency')=='EUR' and event.get('type')=='dividends':
                                        dividends.append([complete_date(x['date']),float(event['amount'])])
                                    else: uncertain=True
                    # Yahoo historical close excludes dividends, adjusted close also adjusts dividends.
                    # Use only price close here; withholding is a separate calculation.
                    basis='split_adjusted_price';income='observed' if dividends and not uncertain else 'unknown'
                    venue=r['venue'];rawsha=r['sourceSha256'];src='Yahoo Finance chart · Deutsche Börse';identity='ISIN, ticker, sede e valuta EUR da Deutsche Börse';url=r['url']
                elif k=='db':
                    if hashlib.sha256(gzip.decompress((SUP/r['file']).read_bytes())).hexdigest()!=r['sha256']:
                        raise ValueError('daily input digest mismatch')
                    with gzip.open(SUP/r['file'],'rt') as f:
                        bars=[[complete_date(x['date']),float(x['close_eur'])] for x in csv.DictReader(f)]
                    venue=r['venue'];rawsha=r['sha256'];src='Yahoo Finance · Deutsche Börse';identity='ISIN, ticker, sede e valuta EUR da Deutsche Börse';url='https://www.cashmarket.deutsche-boerse.com/'
                elif k=='etf':
                    # The publisher carries weekend/holiday marks. Sampling the last available
                    # weekday of each ISO week avoids representing a repeated daily price as a trade.
                    weeks={}
                    with gzip.open(SUP/'justetf'/r['daily_file'],'rt') as f:
                        for x in csv.DictReader(f):
                            date_key=date.fromisoformat(x['date']);week=date_key.isocalendar()[:2]
                            weeks[week]=(complete_date(x['date']),float(x['close_eur']),date_key.weekday())
                    bars=[(t,v) for t,v,d in weeks.values() if d==4];cadence='weekly'
                    file=r.get('distribution_file')
                    if file:
                        with gzip.open(SUP/'justetf'/file,'rt') as f:
                            dividends=[[complete_date(x['provider_event_date']),float(x['provider_amount'])] for x in csv.DictReader(f)]
                    income='observed' if dividends else 'unknown'
                    venue='justETF (valore di mercato in EUR)';src='justETF · prezzi e distribuzioni in EUR';rawsha=r['raw_sha256'];url=r['url'];identity='ISIN esatto nel profilo o nella richiesta justETF'
            except (OSError,ValueError,TypeError,KeyError) as e:
                counts['input_error_'+k]+=1;continue
            as_of=int(datetime.fromisoformat(os.environ['ALGSTO_ASOF'].replace('Z','+00:00')).timestamp()*1000)
            bars=[(t,v) for t,v in bars if t<=as_of]
            dividends=[(t,v) for t,v in dividends if t<=as_of]
            if len(bars)<48: continue
            if member['type']=='etf' and policies.get(isin)=='Accumulating' and not dividends:
                income='accumulating'
            obj={'isin':isin,'kind':member['type'],'name':(r.get('officialName') or member['name']),'currency':'EUR','source':src,'url':url,'exchange':venue,'identityEvidence':identity,'historyDigest':rawsha,'priceBasis':basis,'cadence':cadence,'dividendCoverage':income,'bars':bars,'dividends':dividends}
            payload=gzip.compress(compact(obj),compresslevel=2,mtime=0)
            if not current.exists() or current.read_bytes()!=payload:atomic(current,payload)
            retained.add(isin);counts[k]+=1;break
    for cached in args.out.glob('*.json.gz'):
        if cached.name[:-8] not in retained:
            cached.unlink()
            stale=ROOT/'calculated'/(cached.name[:-8]+'.json')
            stale.unlink(missing_ok=True)
    print(json.dumps({'coverage':dict(counts),'universe':len(members),'normalizedFiles':sum(1 for _ in args.out.glob('*.json.gz'))}))
if __name__=='__main__':main()
