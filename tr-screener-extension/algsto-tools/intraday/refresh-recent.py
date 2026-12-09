"""Recollect one half-hour snapshot. Publish only verified public observations."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
import time
from zoneinfo import ZoneInfo

HERE = Path(__file__).resolve().parent
BASE = HERE.parent


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def build_mapping(root, now, refresh):
    supplement = root/'algsto-supplement'
    supplement.mkdir(parents=True, exist_ok=True)
    (root/'algsto-bulk').mkdir(exist_ok=True)
    refresh.download_masters(supplement)
    rows = refresh.load_catalog(BASE/'catalog.csv')
    refresh.replace(root/'algsto-bulk/catalog.json', refresh.encoded({'items':rows}))
    refresh.replace(supplement/'confirmed-non-funds.json', (BASE/'confirmed-non-funds.json').read_bytes())
    os.environ.update(ALGSTO_ASOF=now.isoformat(), ALGSTO_RUN=str(root))
    master = load('recent_exchange', BASE/'collect_exchange.py')
    master.catalog()
    return supplement/'exchange/mapping.jsonl', supplement/'confirmed-non-funds.json'


def source_health(yahoo, lsx, expected_lsx):
    lsx_attempted = {r['isin'] for r in lsx}
    if not lsx_attempted <= set(expected_lsx) or len(lsx_attempted)!=len(lsx):
        raise ValueError('Unknown or repeated LS Exchange ISIN')
    lsx_denied = any('HTTP Error 403' in r.get('reason','') or 'HTTP Error 401' in r.get('reason','') for r in lsx)
    statuses = yahoo['statuses']
    return {
        'yahoo':{**yahoo,'partial':yahoo['attempted']<yahoo['eligible'] or bool(statuses.get('request_failed',0))},
        'lsx':{'eligible':len(expected_lsx),'attempted':len(lsx),'withObservations':sum(r['status']=='ok' for r in lsx),
               'partial':len(lsx)<len(expected_lsx),'accessDenied':lsx_denied},
    }


def merge_previous(combined, data, previous, as_of_ms):
    minimum = as_of_ms-4*86400000
    retained = 0
    for series in data.values():
        for row in series:
            row['observed'] = {key:pair for key,pair in row['observed'].items() if pair['toAt']>=minimum}
    for isin in list(data):
        data[isin] = [r for r in data[isin] if r['observed']]
        if not data[isin]:
            del data[isin]
    for isin, row in previous['rows'].items():
        fresh = {key:max(series['observed'][key]['toAt'] for series in data.get(isin,[]) if key in series['observed'])
                 for key in {k for series in data.get(isin,[]) for k in series['observed']}}
        for key,pair in row['observed'].items():
            if pair['toAt']<minimum or pair['toAt']>as_of_ms or pair['toAt']<=fresh.get(key,0):
                continue
            origin = {key:pair.get(key,row.get(key)) for key in combined.FIELDS}
            origin['basis'] = origin['basis'] or 'completed_bar_close'
            prices = {field:pair[field] for field in ('fromAt','toAt','fromPrice','toPrice','changePct')}
            cert = {**origin,'kind':row['kind'],'currency':row['currency'],'observed':{key:prices}}
            combined.add(data,isin,cert)
            retained+=1
    return retained


def verified_previous(distributor, cached_path, refresh):
    ref = 'refs/heads/'+distributor.BRANCH
    line = subprocess.run(['git','ls-remote','--heads',distributor.REMOTE,ref],check=True,capture_output=True).stdout.split()
    if not line:
        return {'rows':{}}
    head = line[0].decode()
    if cached_path.exists():
        cache = json.loads(cached_path.read_bytes())
        if cache.get('commit')==head:
            pointer = cache['pointer']
            distributor.ensure_pointer(pointer)
            wire = cached_path.with_suffix('.wire').read_bytes()
            return json.loads(distributor.unwrap(wire,pointer))
    url = distributor.RAW + head + '/v1/'
    p = json.loads(distributor.check_http(url+'index.json',None,False))
    distributor.ensure_pointer(p)
    wire = distributor.check_http(url+p['file'],None,False)
    obj = distributor.decode(distributor.unwrap(wire,p))
    if obj['asOf']!=p['asOf'] or len(obj['rows'])!=p['count']:
        raise ValueError('Previous snapshot metadata mismatch')
    cutoff = distributor.iso_ms(p['asOf'])
    for isin,row in obj['rows'].items():
        distributor.validate_observations(isin,row,cutoff)
    refresh.replace(cached_path.with_suffix('.wire'),wire)
    refresh.replace(cached_path,refresh.encoded({'commit':head,'pointer':p}))
    return obj


def run(state, publish):
    state = state.resolve()
    state.mkdir(parents=True, exist_ok=True)
    now = datetime.now(timezone.utc)
    slot = now.replace(minute=30*(now.minute//30), second=0, microsecond=0)
    target = state/'runs'/slot.strftime('%Y%m%dT%H%MZ')
    refresh = load('algsto_refresh', BASE/'refresh.py')
    distributor = load('intraday_publisher', HERE/'publish-recent.py')
    with refresh.lock(state/'refresh.lock'):
        receipt = target/'publication.json'
        if publish and receipt.is_file():
            print(receipt.read_text())
            return
        day = now.astimezone(ZoneInfo('Europe/Berlin')).date().isoformat()
        mapping, exclude = build_mapping(state/'master'/day, now, refresh)
        target.mkdir(parents=True, exist_ok=True)
        yahoo = target/'yahoo'
        lsx = target/'lsx'
        lsx_cache = state/'lsx-pages'
        access_marker = state/'lsx-access.json'
        disabled_until = json.loads(access_marker.read_bytes())['deferUntil'] if access_marker.exists() else 0
        yahoo_marker = state/'yahoo-access.json'
        yahoo_until = json.loads(yahoo_marker.read_bytes())['deferUntil'] if yahoo_marker.exists() else 0
        commands = []
        if yahoo_until<=time.time():
            commands.append([sys.executable,str(HERE/'collect-recent.py'),'--mapping',str(mapping),
                     '--exclude',str(exclude),'--run',str(yahoo)])
        lsx.mkdir(exist_ok=True)
        lsx_manifest = lsx/'manifest.jsonl'
        lsx_manifest.touch(exist_ok=True)
        if time.time() >= disabled_until:
            commands.append([sys.executable,str(HERE/'collect-lsx.py'),'--mapping',str(HERE/'lsx-mapping.json'),
                             '--run',str(lsx),'--cache',str(lsx_cache)])
        with ThreadPoolExecutor(2) as pool:
            tasks = [pool.submit(subprocess.run,command,check=True) for command in commands]
            for task in tasks:
                task.result()
        if (yahoo/'summary.json').exists():
            yahoo_summary = json.loads((yahoo/'summary.json').read_bytes())
            yahoo_summary['eligible'] = json.loads((yahoo/'run.json').read_bytes())['eligible']
            if yahoo_summary.get('deferUntil',0)>time.time():
                refresh.replace(yahoo_marker,refresh.encoded({'deferUntil':yahoo_summary['deferUntil']}))
        else:
            elapsed = slot.isoformat().replace('+00:00','Z')
            (yahoo/'publish').mkdir(parents=True,exist_ok=True)
            refresh.replace(yahoo/'publish/manifest.json',refresh.encoded({'asOf':elapsed,'shards':[]}))
            yahoo_summary = {'eligible':sum(1 for _ in mapping.open()),'attempted':0,'withObservations':0,
                             'statuses':{},'deferUntil':yahoo_until}
        lsx_receipts = [json.loads(line) for line in lsx_manifest.read_text().splitlines()]
        expected = {r['isin'] for r in json.loads((HERE/'lsx-mapping.json').read_bytes())}
        health = source_health(yahoo_summary,lsx_receipts,expected)
        ls_summary = lsx/'summary.json'
        next_attempt = json.loads(ls_summary.read_bytes()).get('deferUntil',0) if ls_summary.exists() else 0
        if health['lsx']['accessDenied'] and not disabled_until>time.time():
            next_attempt = max(next_attempt,int(time.time())+86400)
        if next_attempt>max(time.time(),disabled_until):
            disabled_until = next_attempt
            refresh.replace(access_marker,refresh.encoded({'deferUntil':disabled_until,'reason':'source response'}))
        health['lsx']['deferUntil'] = disabled_until
        if not yahoo_summary['withObservations'] and not health['lsx']['withObservations']:
            refresh.replace(target/'collection.json',refresh.encoded(health))
            raise ValueError('No verified observations from either source; retaining previous channel')
        previous = verified_previous(distributor,state/'last-verified.json',refresh)
        combined = load('recent_combine',HERE/'combine.py')
        data, acquired, count = combined.gather(yahoo/'publish/manifest.json',lsx_manifest)
        retained = merge_previous(combined,data,previous,acquired)
        if not data:
            raise ValueError('No observations inside the validity window; retaining previous channel')
        combined_dir = target/'combined'/'publish'
        combined_dir.mkdir(parents=True,exist_ok=True)
        summary = combined.publish(data,acquired,combined_dir,count)
        summary.update(sourceHealth=health,retainedPreviousPairs=retained)
        refresh.replace(target/'collection.json',refresh.encoded(summary))
        output = target/'channel'
        pointer, _ = distributor.build(combined_dir,output)
        if publish:
            commit = distributor.publish(output)
            print('Published',commit,flush=True)
            distributor.purge_pointer(pointer)
            for attempt in range(5):
                try:
                    checks = distributor.verify(output,commit)
                    break
                except (ValueError,OSError):
                    if attempt==4:
                        raise
                    time.sleep(2**(attempt+1))
            proof = {'commit':commit,'pointer':pointer,'channels':checks,'collection':summary}
            refresh.replace(receipt,refresh.encoded(proof))
        print(json.dumps(pointer))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--state',required=True,type=Path)
    parser.add_argument('--publish',action='store_true')
    args=parser.parse_args()
    run(args.state,args.publish)
