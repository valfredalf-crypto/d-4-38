"""Publish closed-bar, per-instrument observations on a dedicated GitHub branch."""
import argparse
import base64
import collections
from datetime import datetime, timezone
import gzip
import hashlib
import json
import math
import os
from pathlib import Path
import re
import subprocess
import tempfile
from urllib.request import urlopen


REPOSITORY = 'valfredalf-crypto/d-4-38'
REMOTE = 'https://github.com/'+REPOSITORY+'.git'
BRANCH = 'algsto-intraday'
CDN = 'https://cdn.jsdelivr.net/gh/'+REPOSITORY+'@'
RAW = 'https://raw.githubusercontent.com/'+REPOSITORY+'/'
MEASURES = {'15','30','60','120','720'}
PRICES_SOURCE = 'Yahoo Finance, MIC e ISIN da Deutsche Börse'
COMBINED_SOURCE = 'LS Exchange e Yahoo Finance; MIC e ISIN da Deutsche Börse'
SOURCE_MODES = {(PRICES_SOURCE,'completed_bar_close'),(COMBINED_SOURCE,'per_row')}
MAX_BYTES = 16 * 1024**2
PACK_ABOVE = 10 * 1024**2


def insist(condition, message):
    if not condition:
        raise ValueError(message)


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def encode(obj):
    return json.dumps(obj, ensure_ascii=False, separators=(',', ':'), sort_keys=True, allow_nan=False).encode()


def pairs(rows):
    result = dict(rows)
    insist(len(result) == len(rows), 'duplicate JSON key')
    return result


def decode(raw):
    return json.loads(raw, object_pairs_hook=pairs)


def iso_ms(value):
    dt = datetime.fromisoformat(value.replace('Z','+00:00'))
    insist(dt.tzinfo is not None, 'UTC offset missing')
    return round(dt.timestamp()*1000)


def valid_isin(identifier):
    if not re.fullmatch(r'[A-Z]{2}[A-Z0-9]{9}[0-9]', identifier):
        return False
    digits = ''.join(str(ord(c)-55) if c.isalpha() else c for c in identifier)
    weighted = [int(c) * (1 + i % 2) for i,c in enumerate(reversed(digits))]
    return sum(x-9 if x > 9 else x for x in weighted) % 10 == 0


def valid_number(x):
    return type(x) in (int,float) and math.isfinite(x)


def validate_observations(identifier, row, cutoff):
    insist(valid_isin(identifier), f'invalid ISIN {identifier}')
    row_fields = {'kind','exchange','currency','source','resolutionMs','latestBarAt','observed'}
    insist(set(row) in (row_fields, row_fields | {'basis'}), 'unexpected observation field')
    insist(row['kind'] in {'stock','etf'} and row['currency']=='EUR', 'unknown asset or currency')
    def check_origin(record):
        source, market = record['source'], record['exchange']
        basis = record.get('basis','completed_bar_close')
        step, latest = record['resolutionMs'], record['latestBarAt']
        bar = source=='Yahoo Finance' and market in ('XETR','XFRA') and basis=='completed_bar_close'
        mid = source=='LS Exchange' and market=='LSX' and basis=='mid'
        insist(bar or mid,'unrecognised quote origin')
        insist(type(step) is int and step in ((60000,300000) if bar else (60000,)), 'unrecognised quote cadence')
        insist(type(latest) is int and 0 < latest <= cutoff and latest % step == 0,'latest quote time invalid')
        return step, latest, bar
    check_origin(row)
    insist(isinstance(row['observed'],dict) and set() < set(row['observed']) <= MEASURES, 'unsupported or absent interval')
    fields = {'fromAt','toAt','fromPrice','toPrice','changePct'}
    origin = {'source','exchange','basis','resolutionMs','latestBarAt'}
    for key, measurement in row['observed'].items():
        insist(set(measurement) in (fields, fields | origin), 'unexpected measurement fields or partial source override')
        step, latest, bar = check_origin({**row, **measurement})
        start, end = measurement['fromAt'], measurement['toAt']
        insist(type(start) is int and type(end) is int and start>0 and end-start==int(key)*60000,'wrong interval')
        insist(start % step == end % step == 0, 'not a completed price bar')
        insist(0 <= latest-end <= 30*60000, 'end older than published observation tolerance')
        p0, p1, pct = [measurement[k] for k in ('fromPrice','toPrice','changePct')]
        insist(all(valid_number(x) for x in (p0,p1,pct)) and min(p0,p1)>0,'invalid observed price')
        insist(math.isclose(100*(p1/p0-1),pct,rel_tol=1e-12,abs_tol=1.1e-8), 'observed return disagrees with prices')


def build(source,out):
    manifest = decode((source/'manifest.json').read_bytes())
    insist(manifest['schema']==1 and (manifest['source'],manifest['basis']) in SOURCE_MODES and manifest['exactDuration'] is True and manifest['maxEndLagFromLatestMinutes']==30, 'unexpected collection schema')
    at=manifest['asOf'];cut=iso_ms(at)
    insist(cut<=datetime.now(timezone.utc).timestamp()*1000+1000, 'future snapshot')
    rows={};used=set()
    for part in manifest['shards']:
        filename=part['file']
        insist(re.fullmatch(r'rows-\d{4,8}\.json',filename) and filename not in used,'invalid shard name')
        used.add(filename)
        f=source/filename
        insist(not f.is_symlink() and f.is_file() and f.stat().st_size==part['size'], 'shard size mismatch')
        raw=f.read_bytes();insist(sha(raw)==part['sha256'], 'shard hash mismatch')
        parsed=decode(raw);insist(set(parsed)=={'rows'} and len(parsed['rows'])==part['count'],'shard count mismatch')
        for identifier,row in parsed['rows'].items():
            insist(identifier not in rows,'duplicate ISIN')
            validate_observations(identifier,row,cut);rows[identifier]=row
    insist(bool(rows),'empty snapshot')
    payload=encode({'schema':1,'asOf':at,'basis':manifest['basis'],'source':manifest['source'],'rows':rows})
    insist(len(payload)<=MAX_BYTES,'payload too large for screener')
    hashed=sha(payload);name='recent-'+hashed[:12]+'.json'
    pointer={'schema':1,'asOf':at,'file':name,'sha256':hashed,'size':len(payload),'count':len(rows)}
    wire=payload if len(payload)<=PACK_ABOVE else encode({'algstoGzip':base64.b64encode(gzip.compress(payload,compresslevel=7,mtime=0)).decode()})
    directory=out/'v1';directory.mkdir(parents=True,exist_ok=True)
    (directory/name).write_bytes(wire);(directory/'index.json').write_bytes(encode(pointer))
    return pointer,wire


def ensure_pointer(p):
    insist(set(p)=={'schema','asOf','file','sha256','size','count'} and p['schema']==1, 'unrelated pointer schema')
    iso_ms(p['asOf'])
    insist(re.fullmatch(r'[a-f0-9]{64}',p['sha256']) and p['file']=='recent-'+p['sha256'][:12]+'.json','pointer name mismatch')
    insist(type(p['size']) is int and 0<p['size']<=MAX_BYTES and type(p['count']) is int and p['count']>0,'pointer size/count invalid')


def unwrap(wire, pointer):
    obj=decode(wire)
    if set(obj)=={'algstoGzip'}:
        packed=base64.b64decode(obj['algstoGzip'], validate=True)
        from io import BytesIO
        with gzip.GzipFile(fileobj=BytesIO(packed)) as z:
            raw=z.read(pointer['size']+1)
    else:
        raw=wire
    insist(len(raw)==pointer['size'] and sha(raw)==pointer['sha256'],'decoded hash/size mismatch')
    return raw


def publish(out):
    folder=out/'v1'
    ptr=(folder/'index.json').read_bytes(); p=decode(ptr); ensure_pointer(p)
    wire=(folder/p['file']).read_bytes()
    obj=decode(unwrap(wire,p));cutoff=iso_ms(p['asOf'])
    insist(set(obj)=={'schema','asOf','basis','source','rows'} and obj['schema']==1 and obj['asOf']==p['asOf'] and (obj['source'],obj['basis']) in SOURCE_MODES and len(obj['rows'])==p['count'],'invalid published object')
    for identifier,row in obj['rows'].items():
        validate_observations(identifier,row,cutoff)
    with tempfile.TemporaryDirectory() as temp:
        def git(*args,body=None):
            return subprocess.run(['git','-C',temp,'-c','user.name=Codex','-c','user.email=codex@users.noreply.github.com',*args],input=body,capture_output=True,check=True).stdout
        def remote_head():
            lines=git('ls-remote','--heads',REMOTE,'refs/heads/'+BRANCH).splitlines()
            return lines[0].split()[0].decode() if lines else None
        git('init','--bare','-q')
        parent=remote_head();index={}
        if parent:
            git('fetch','--no-tags','--depth=1',REMOTE,'refs/heads/'+BRANCH)
            insist(git('rev-parse','FETCH_HEAD').decode().strip()==parent, 'branch changed; re-evaluate')
            listing=git('ls-tree','-r',parent).decode().splitlines()
            tree={}
            for line in listing:
                fields,name=line.split('\t',1)
                insist(name=='v1/index.json' or re.fullmatch('v1/recent-[a-f0-9]{12}\\.json',name),'unrelated data in intraday branch')
                tree[name]=fields.split()[-1]
            old=decode(git('show',parent+':v1/index.json'));ensure_pointer(old)
            if old == p:
                oldwire=git('show',parent+':v1/'+p['file'])
                unwrap(oldwire,p)
                return parent
            insist(iso_ms(old['asOf'])<iso_ms(p['asOf']),'refusing same-time mismatch or downgrade')
            # Keep the preceding object available to a client that just read its pointer.
            index['v1/'+old['file']]=tree['v1/'+old['file']]
        for name,value in [('v1/index.json',ptr),('v1/'+p['file'],wire)]:
            index[name]=git('hash-object','-w','--stdin',body=value).decode().strip()
        git('read-tree','--empty')
        git('update-index','-z','--index-info',body=b''.join(f'100644 {digest}\t{name}\0'.encode() for name,digest in sorted(index.items())))
        tree=git('write-tree').decode().strip()
        ancestors=['-p',parent] if parent else []
        commit=git('commit-tree',tree,*ancestors,body=('Publish intraday observations '+p['asOf']+'\n').encode()).decode().strip()
        insist(remote_head()==parent,'branch changed before update')
        git('push','--porcelain',REMOTE,commit+':refs/heads/'+BRANCH)
        insist(remote_head()==commit,'branch update unreadable')
        return commit


def check_http(url, expected, require_cors):
    with urlopen(url,timeout=22) as response:
        insist(response.status==200, f'HTTP {response.status}')
        if require_cors:
            insist(response.headers.get('Access-Control-Allow-Origin')=='*' and 'json' in response.headers.get('Content-Type',''), 'CDN CORS or MIME mismatch')
        raw=response.read(MAX_BYTES+1)
        if expected is not None:insist(raw==expected,'HTTP bytes mismatch '+url)
        return raw


def purge_pointer():
    url = 'https://purge.jsdelivr.net/gh/'+REPOSITORY+'@'+BRANCH+'/v1/index.json'
    try:
        with urlopen(url, timeout=15) as response:
            response.read(65536)
    except OSError:
        pass


def verify(out,commit):
    insist(re.fullmatch('[a-f0-9]{40}',commit), 'invalid git commit')
    ptr=(out/'v1/index.json').read_bytes();p=decode(ptr);ensure_pointer(p)
    results={}
    for channel,uri,cors in [('raw',RAW+commit+'/',False),('pin',CDN+commit+'/',True),
                             ('stableRaw',RAW+BRANCH+'/',False),('stableCdn',CDN+BRANCH+'/',True)]:
        index_url = uri+'v1/index.json'
        if channel=='stableRaw':
            index_url += '?v='+p['sha256'][:12]
        try:
            check_http(index_url,ptr,cors)
            wire=check_http(uri+'v1/'+p['file'],None,cors);unwrap(wire,p)
            results[channel]={'index':index_url,'wireBytes':len(wire),'sha256':p['sha256']}
        except (ValueError,OSError) as exc:
            if channel!='stableCdn':
                raise
            results[channel]={'index':index_url,'status':'propagation_pending','reason':str(exc)}
    return results


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('action',choices=['prepare','publish','verify'])
    parser.add_argument('--source',type=Path);parser.add_argument('--out',required=True,type=Path);parser.add_argument('--commit')
    args=parser.parse_args()
    if args.action=='prepare':
        insist(args.source is not None,'source required')
        pointer,wire=build(args.source,args.out);result={**pointer,'wireBytes':len(wire)}
    elif args.action=='publish':
        result={'commit':publish(args.out)}
        purge_pointer()
    else:result=verify(args.out,args.commit)
    print(json.dumps(result,ensure_ascii=False,indent=2))


if __name__=='__main__':main()
