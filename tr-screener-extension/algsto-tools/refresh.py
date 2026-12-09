"""Rebuild one public market snapshot. Collection checkpoints and publication are separate."""
import argparse
import calendar
import csv
import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile
from contextlib import contextmanager
from datetime import date, datetime, timezone
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import urljoin, urlsplit
from urllib.request import Request, urlopen

HERE = Path(__file__).resolve().parent
LANDING = {
    'xetra':'https://www.cashmarket.deutsche-boerse.com/cash-en/trading/Tradable-Instruments-Xetra',
    'frankfurt':'https://www.cashmarket.deutsche-boerse.com/cash-en/trading/Tradable-Instruments-Xetra/boersefrankfurt',
}
HOSTS = {'www.xetra.com','www.cashmarket.deutsche-boerse.com','www.deutsche-boerse-cash-market.com'}
FILES = {'xetra': 't7-xetr-alltradableinstruments.csv','frankfurt':'t7-xfra-bf-alltradableinstruments.csv'}

def encoded(value):
    return json.dumps(value, ensure_ascii=False, separators=(',', ':'), sort_keys=True, allow_nan=False).encode()

def digest(raw):
    return hashlib.sha256(raw).hexdigest()

def checksum(path):
    with path.open('rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()

def replace(path, raw):
    fd, temp = tempfile.mkstemp(dir=path.parent, prefix='.'+path.name+'-')
    with os.fdopen(fd, 'wb') as f:
        f.write(raw)
    os.replace(temp, path)

@contextmanager
def lock(path):
    with path.open('a+b') as f:
        if os.name == 'nt':
            import msvcrt
            if f.tell()==0: f.write(b'0');f.flush()
            f.seek(0)
            msvcrt.locking(f.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield

def month_shift(d, steps):
    y,m=divmod(d.year*12+d.month-1+steps, 12)
    return date(y,m+1,min(d.day,calendar.monthrange(y,m+1)[1]))

def load_catalog(path):
    with path.open(encoding='utf-8-sig',newline='') as f:
        r=csv.DictReader(f)
        if r.fieldnames!=['isin','type']: raise ValueError('Catalogo richiesto: solo colonne isin,type')
        rows={}
        for v in r:
            key=v['isin'];kind=v['type']
            if not re.fullmatch(r'[A-Z]{2}[A-Z0-9]{9}[0-9]',key) or kind not in ('stock','etf') or key in rows:
                raise ValueError('ISIN, tipo o duplicato non valido')
            rows[key]={'isin':key,'type':kind,'name':key}
        if not rows: raise ValueError('Catalogo vuoto')
        return [rows[k] for k in sorted(rows,key=lambda x:digest(x.encode()))]

class Links(HTMLParser):
    def __init__(self):
        super().__init__();self.urls={}
    def handle_starttag(self,tag,attrs):
        href=dict(attrs).get('href','')
        for market,filename in FILES.items():
            if urlsplit(href).path.lower().endswith('/'+filename): self.urls[market]=href

def fetch(url, limit):
    if urlsplit(url).scheme!='https' or urlsplit(url).hostname not in HOSTS: raise ValueError('URL del master non ufficiale')
    req=Request(url,headers={'User-Agent':'Mozilla/5.0 (public instrument reference data)'})
    with urlopen(req, timeout=50) as r:
        if urlsplit(r.geturl()).hostname not in HOSTS: raise ValueError('Redirect del master non ufficiale')
        content=r.read(limit+1)
        if len(content)>limit: raise ValueError('Risposta del master oltre limite')
        return r.geturl(),content

def download_masters(sup):
    if all((sup/(x+'.csv')).exists() and (sup/(x+'.url')).exists() for x in FILES): return
    for market in FILES:
        if (sup/(market+'.csv')).exists() and (sup/(market+'.url')).exists():continue
        base,page=fetch(LANDING[market],10_000_000)
        parser=Links();parser.feed(page.decode('utf-8',errors='replace'))
        href=parser.urls.get(market)
        if not href: raise ValueError('Master assente nella pagina ufficiale per '+market)
        url,body=fetch(urljoin(base,href),140_000_000)
        mic='XETR' if market=='xetra' else 'XFRA'
        if ('Market:;'+mic).encode() not in body.splitlines()[0] or b'ISIN;' not in body.splitlines()[2]:
            raise ValueError('Intestazione del master errata: '+market)
        replace(sup/(market+'.csv'),body);replace(sup/(market+'.url'),url.encode())

def check_snapshot(root, expected):
    index=json.loads((root/'index.json').read_bytes()); manifest_path=root/index['manifest']
    manifest=json.loads(manifest_path.read_bytes()); total=0; seen=set()
    if checksum(manifest_path)!=index['manifestSha256'] or manifest['snapshotId']!=index['snapshotId']: raise ValueError('Manifest incoerente')
    for item in [manifest['report'],*manifest['shards']]:
        f=manifest_path.parent/item['file']
        if f.stat().st_size!=item['size'] or checksum(f)!=item['sha256']: raise ValueError('Dimensione o SHA-256 incoerente '+item['file'])
        if 'count' in item:
            rows=json.loads(f.read_bytes())['rows']; total+=len(rows)
            if len(rows)!=item['count'] or seen.intersection(rows): raise ValueError('Righe duplicate o mancanti')
            seen.update(rows)
    if total!=len(expected) or seen!=expected: raise ValueError('Copertura diversa dal catalogo')
    return index

def main():
    arg=argparse.ArgumentParser(description=__doc__)
    arg.add_argument('--state',type=Path,required=True,help='Directory di lavoro persistente')
    arg.add_argument('--output',type=Path,required=True,help='Canale locale degli snapshot derivati')
    arg.add_argument('--as-of',help='ISO 8601 con offset UTC. Default mezzanotte UTC di oggi')
    arg.add_argument('--anchor',help='Prima data del replay. Default un anno prima del cutoff')
    arg.add_argument('--catalog',type=Path,default=HERE/'catalog.csv')
    arg.add_argument('--source',choices=['both','tr','exchange'],default='both')
    arg.add_argument('--offline',action='store_true',help='Ricomputare solo dalla raccolta archiviata per questo cutoff')
    arg.add_argument('--base-url',default='',help='URL pubblico di destinazione per il seed di avvio')
    arg.add_argument('--rate',type=float,default=5,help='Messaggi pubblici TR al secondo')
    args=arg.parse_args()
    clock=datetime.now(timezone.utc)
    instant=datetime.fromisoformat(args.as_of.replace('Z','+00:00')) if args.as_of else clock.replace(hour=0,minute=0,second=0,microsecond=0)
    if instant.tzinfo is None or instant>clock: raise ValueError('--as-of richiede un istante passato o corrente con fuso orario')
    instant=instant.astimezone(timezone.utc)
    asof=instant.isoformat(timespec='milliseconds').replace('+00:00','Z')
    anchor=date.fromisoformat(args.anchor) if args.anchor else month_shift(instant.date(),-12)
    if anchor>=instant.date():raise ValueError("L'origine deve precedere il cutoff")
    origins=[month_shift(anchor,x).isoformat() for x in (0,3,6,9) if month_shift(anchor,x)<instant.date()]
    rows=load_catalog(args.catalog); ids={r['isin'] for r in rows}
    args.state=args.state.resolve();args.output=args.output.resolve()
    job_files=['refresh.py','collect_tr.py','collect_exchange.py','alternate_exchange.py','normalize.py','recalculate.cjs','publish.py','algsto-model.cjs','confirmed-non-funds.json','confirmed-non-fund-evidence.json','provider-exclusions.json']
    code_digest=digest(b''.join(name.encode()+bytes.fromhex(checksum(HERE/name)) for name in sorted(job_files)))
    catalog_digest=digest(encoded(sorted((r['isin'],r['type']) for r in rows)))
    run_id=instant.strftime('%Y%m%dT%H%M%S')+'-'+digest(encoded([asof,origins,catalog_digest,args.source]))[:12]
    day=args.state/run_id
    for p in (day,day/'algsto-bulk',day/'algsto-supplement',day/'algsto-data/input',args.output/'snapshots'):
        p.mkdir(exist_ok=True,parents=True)
    env={**os.environ,'ALGSTO_RUN':str(day),'ALGSTO_ASOF':asof,'ALGSTO_ORIGINS':json.dumps(origins),'ALGSTO_ANCHOR':anchor.isoformat(),'ALGSTO_BASE_URL':args.base_url}
    def call(name,*extra):
        tool='node' if name.endswith('.cjs') else sys.executable
        subprocess.run([tool,str(HERE/name),*extra],check=True,env=env)
    with lock(day/'update.lock'):
        cat=day/'algsto-bulk/catalog.json';replace(cat,encoded({'items':rows}))
        sup=day/'algsto-supplement'
        for local,path in [('confirmed-non-funds.json',sup/'confirmed-non-funds.json'),('provider-exclusions.json',sup/'justetf/qa-precision.json')]:
            path.parent.mkdir(parents=True,exist_ok=True)
            if local=='confirmed-non-funds.json' and path.exists():
                # Keep exchange-discovered classifications and apply newly verified exclusions on retries.
                saved=json.loads(path.read_bytes())
                merged={**saved, **json.loads((HERE/local).read_bytes())}
                if merged!=saved:replace(path,encoded(merged))
            elif not path.exists():
                replace(path,(HERE/local).read_bytes())
        if args.offline and not any((day/sub).is_file() for sub in ('algsto-bulk/manifest.jsonl','algsto-supplement/exchange/manifest.jsonl')):
            raise ValueError('Nessuna raccolta archiviata per questo cutoff/catalogo/fonte')
        if not args.offline:
            if args.source in ('both','exchange'):
                download_masters(day/'algsto-supplement');call('collect_exchange.py');call('alternate_exchange.py')
            if args.source in ('both','tr'):
                call('collect_tr.py','--rate',str(args.rate))
        call('normalize.py');call('recalculate.cjs')
        calculated=day/'algsto-data/calculated'
        rows_hash=digest(b''.join(p.stem.encode()+bytes.fromhex(checksum(p)) for p in sorted(calculated.glob('*.json'))))
        sid='algsto-'+instant.strftime('%Y%m%dT%H%M%SZ')+'-'+digest(encoded([catalog_digest,code_digest,rows_hash,origins]))[:16]
        with tempfile.TemporaryDirectory(dir=args.output,prefix='.preparing-') as staged:
            temp=Path(staged);call('publish.py',sid,'--as-of',asof,'--out',staged)
            index=check_snapshot(temp,ids)
            with lock(args.output/'publish.lock'):
                old=args.output/'index.json'
                if old.exists() and datetime.fromisoformat(json.loads(old.read_bytes())['asOf'].replace('Z','+00:00'))>instant:
                    raise ValueError('Il canale contiene un cutoff successivo')
                new=temp/'snapshots'/sid; dest=args.output/'snapshots'/sid
                if dest.exists():
                    if checksum(dest/'manifest.json')!=index['manifestSha256']:raise ValueError('ID immutabile con contenuto diverso')
                    # Verify every existing object before switching the index.
                    for artifact in new.iterdir():
                        if not (dest/artifact.name).exists() or checksum(dest/artifact.name)!=checksum(artifact):raise ValueError('Snapshot esistente corrotto')
                else:new.rename(dest)
                replace(old,(temp/'index.json').read_bytes())
        sources={}
        for rel in ('algsto-bulk/manifest.jsonl','algsto-supplement/exchange/manifest.jsonl','algsto-supplement/exchange-alt/preferred.jsonl','algsto-supplement/justetf/manifest.jsonl','algsto-supplement/chart/manifest.jsonl'):
            p=day/rel
            if p.exists():sources[rel]=checksum(p)
        metadata={'asOf':asof,'anchor':anchor.isoformat(),'origins':origins,'source':args.source,'catalogSha256':catalog_digest,'catalogCount':len(rows),'normalizedInputs':len(list((day/'algsto-data/input').glob('*.json.gz'))),'codeSha256':code_digest,'modelSha256':checksum(HERE/'algsto-model.cjs'),'calculatedSha256':rows_hash,'collectionManifestSha256':sources,'index':index}
        replace(day/'receipt.json',encoded(metadata))
        print(json.dumps(metadata,ensure_ascii=False))
if __name__=='__main__':main()
