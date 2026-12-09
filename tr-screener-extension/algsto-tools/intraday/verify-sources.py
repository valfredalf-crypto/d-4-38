"""Verify every published interval against archived public market data, including carried-over intervals."""
import argparse
from collections import Counter, defaultdict
from datetime import datetime, timezone
from functools import lru_cache
import gzip
import hashlib
import html
import json
import math
from pathlib import Path
import re
from zoneinfo import ZoneInfo

UTC = timezone.utc
BERLIN = ZoneInfo("Europe/Berlin")
WINDOWS = (15, 30, 60, 120, 720)

def check(condition, message):
    if not condition:
        raise ValueError(message)

def sha(raw):
    return hashlib.sha256(raw).hexdigest()

def index_sources(yahoo_runs, lsx_runs):
    receipts = defaultdict(list)
    for venue, paths in (("LSX", lsx_runs), ("Yahoo", yahoo_runs)):
        for path in paths:
            ledger = path / "manifest.jsonl"
            if not ledger.is_file():
                continue
            with ledger.open() as stream:
                for line in stream:
                    rec = json.loads(line)
                    if rec["status"]=="ok":
                        name = rec["row"]["exchange"] if venue=="Yahoo" else venue
                        receipts[rec["isin"],name].append((path,rec))
    return receipts

@lru_cache(maxsize=32)
def load_spark(path):
    with gzip.open(path) as stream:
        return {r["symbol"]:r["response"][0] for r in json.load(stream)["spark"]["result"] if r.get("response")}

def read_curve(venue, isin, receipt, path, cache):
    if venue=="LSX":
        content = gzip.decompress((path/"raw"/(isin+".json.gz")).read_bytes())
        check(sha(content)==receipt["chartSha256"], "LS chart checksum mismatch "+isin)
        page_file = cache/"evidence"/(receipt["pageSha256"]+".page.gz")
        if not page_file.is_file():
            page_file = cache/(isin+".page.gz")
        page = gzip.decompress(page_file.read_bytes())
        check(sha(page)==receipt["pageSha256"], "LS unit evidence checksum mismatch "+isin)
        iid = str(receipt["instrumentId"])
        euro = r'item="'+iid+r'@2" field="mid" decimals="\d+">[^<]*</span>\s*€'
        check(re.search(euro, html.unescape(page.decode(errors="replace"))) is not None, "unit not proven on official LS page "+isin)
        chart = json.loads(content)
        obs = chart["series"]["intraday"]
        check(chart["info"]["isin"]==isin and obs["id"]==iid+"midi" and obs["timeline"]=="intraday","LS instrument mismatch")
        def wall_epoch_to_utc(t):
            wall = datetime.fromtimestamp(t/1000,UTC).replace(tzinfo=BERLIN)
            check(wall.utcoffset()==wall.replace(fold=1).utcoffset(),"ambiguous Berlin time")
            return int(wall.timestamp()*1000)
        return {wall_epoch_to_utc(t):p for t,p in obs["data"] if isinstance(t,int) and t%60000==0 and type(p) in (float,int) and p>0}
    check(venue in ("XETR","XFRA") and receipt["exchange"]==venue,"Yahoo venue")
    curve = load_spark(path/"raw"/(receipt["batch"]+".json.gz"))[receipt["symbol"]]
    meta = curve["meta"]
    check(meta["currency"]=="EUR" and meta["exchangeName"]=={"XETR":"GER","XFRA":"FRA"}[venue] and meta["symbol"]==receipt["symbol"], "Yahoo mapping mismatch")
    check(meta["exchangeTimezoneName"]=="Europe/Berlin" and meta["dataGranularity"] in ("1m","5m"),"Yahoo granularity/timezone")
    step = int(meta["dataGranularity"][:-1])*60
    points = list(zip(curve["timestamp"],curve["indicators"]["quote"][0]["close"]))
    if points and points[-1][0]==meta.get("regularMarketTime"):
        points.pop()
    return {(t+step)*1000:p for t,p in points if p is not None and t%step==0}

def verify(directory, yahoo, lsx, cache):
    manifest_file = directory/"manifest.json"
    manifest = json.loads(manifest_file.read_bytes())
    asof = int(datetime.fromisoformat(manifest["asOf"].replace("Z","+00:00")).timestamp()*1000)
    receipts = index_sources(yahoo,lsx)
    counts, dates = Counter(), Counter()
    seen = set()
    for shard in manifest["shards"]:
        path = directory/shard["file"]
        check(path.parent==directory and not path.is_symlink(),"invalid shard name")
        raw = path.read_bytes()
        check(sha(raw)==shard["sha256"] and len(raw)==shard["size"], "shard checksum/length")
        rows = json.loads(raw)["rows"]
        check(len(rows)==shard["count"],"shard count")
        for isin,row in rows.items():
            check(isin not in seen and row["currency"]=="EUR" and row["kind"] in ("stock","etf"), "instrument or unit")
            seen.add(isin)
            candidates = {}
            for window,pair in row["observed"].items():
                venue = pair.get("exchange",row["exchange"])
                source,basis,step,last = [pair.get(k,row.get(k,"completed_bar_close" if k=="basis" else None)) for k in ("source","basis","resolutionMs","latestBarAt")]
                known = ((source,basis,step)==("LS Exchange","mid",60000) if venue=="LSX" else source=="Yahoo Finance" and basis=="completed_bar_close" and step in (60000,300000))
                check(known,"unknown source "+isin)
                end,start = pair["toAt"],pair["fromAt"]
                check(int(window) in WINDOWS and end-start==int(window)*60000 and end<=last<=asof and 0<=last-end<=1800000,"duration or cutoff "+isin)
                check(all(type(pair[k]) in (float,int) and math.isfinite(pair[k]) and pair[k]>0 for k in ("fromPrice","toPrice")), "invalid price")
                check(math.isclose(pair["changePct"],(pair["toPrice"]/pair["fromPrice"]-1)*100,abs_tol=1.1e-8), "return differs "+isin)
                if venue not in candidates:
                    candidates[venue]=[read_curve(venue,isin,rcpt,run,cache) for run,rcpt in receipts[isin,venue]]
                matched=any(points.get(start)==pair["fromPrice"] and points.get(end)==pair["toPrice"] for points in candidates[venue])
                check(matched,f"bare original quotes do not match {isin} {venue} {window} min; include prior source runs for retained data")
                counts[row["kind"],window]+=1
                dates[datetime.fromtimestamp(end/1000,UTC).date().isoformat()]+=1
    return {"manifestSha256":sha(manifest_file.read_bytes()),"instruments":len(seen),"pairsVerifiedAgainstSource":sum(counts.values()),"originSessionDates":dict(sorted(dates.items())),"byKindAndWindow":{kind:{str(w):counts[kind,str(w)] for w in WINDOWS} for kind in ("stock","etf")}}

if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--publish",type=Path,required=True,help="Local directory containing manifest.json and shards")
    parser.add_argument("--yahoo",type=Path,action="append",default=[],help="Yahoo receipt and raw directory; repeat for prior runs")
    parser.add_argument("--lsx",type=Path,action="append",default=[],help="LSX receipt and raw directory; repeat for prior runs")
    parser.add_argument("--unit-cache",type=Path,required=True,help="LS public instrument pages and historical unit evidence")
    args=parser.parse_args()
    print(json.dumps(verify(args.publish,args.yahoo,args.lsx,args.unit_cache),indent=2))
