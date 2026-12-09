"""Combine independently measured return pairs, preserving the venue and price basis of each pair."""
import argparse
from collections import Counter
import datetime as dt
import hashlib
import json
import math
import os
from pathlib import Path
import tempfile

UTC = dt.timezone.utc
WINDOWS = (15, 30, 60, 120, 720)
FIELDS = ("source","exchange","basis","resolutionMs","latestBarAt")
FORMATS = {("Yahoo Finance","XETR","completed_bar_close",300000), ("Yahoo Finance","XFRA","completed_bar_close",300000),
           ("Yahoo Finance","XETR","completed_bar_close",60000), ("Yahoo Finance","XFRA","completed_bar_close",60000),
           ("LS Exchange","LSX","mid",60000)}

def encoded(obj):
    return json.dumps(obj,separators=(",",":"),allow_nan=False,sort_keys=True).encode()

def sha(raw):
    return hashlib.sha256(raw).hexdigest()

def validate(record):
    if (record["source"],record["exchange"],record["basis"],record["resolutionMs"]) not in FORMATS:
        raise ValueError("unrecognized market series")
    if record["currency"] != "EUR" or record["kind"] not in ("stock","etf"):
        raise ValueError("unit or instrument type")
    for window, pair in record["observed"].items():
        if int(window) not in WINDOWS or pair["toAt"] - pair["fromAt"] != int(window) * 60000:
            raise ValueError("duration")
        if not 0 <= record["latestBarAt"]-pair["toAt"] <= 30*60000:
            raise ValueError("distance to latest mark")
        if not all(math.isfinite(pair[key]) and pair[key] > 0 for key in ("fromPrice","toPrice")):
            raise ValueError("invalid price")
        if not math.isclose(pair["changePct"],100*(pair["toPrice"]/pair["fromPrice"]-1),abs_tol=1e-7):
            raise ValueError("return mismatch")

def add(data, isin, record):
    if not record.get("observed"):
        return
    record.setdefault("basis","completed_bar_close")
    validate(record)
    series = data.setdefault(isin,[])
    if series and series[0]["kind"] != record["kind"]:
        raise ValueError("asset class disagreement for "+isin)
    series.append(record)

def gather(yfile, lfile):
    data = {}
    manifest = json.loads(yfile.read_bytes())
    asof = int(dt.datetime.fromisoformat(manifest["asOf"].replace("Z","+00:00")).timestamp()*1000)
    for shard in manifest["shards"]:
        path = yfile.parent / shard["file"]
        raw = path.read_bytes()
        if sha(raw) != shard["sha256"] or len(raw) != shard["size"]:
            raise ValueError("Yahoo shard SHA/size mismatch")
        for isin, row in json.loads(raw)["rows"].items():
            add(data,isin,row)
    raw = lfile.read_bytes()
    # Read a frozen, completed prefix when producing a snapshot during the LS collection.
    lines = raw[:raw.rfind(b"\n")+1].splitlines()
    for line in lines:
        record = json.loads(line)
        if record["status"] == "ok":
            asof = max(asof,record["acquiredAt"])
            add(data, record["isin"], record["row"])
    return data, asof, len(lines)

def combine(choices):
    # Prefer the freshest end, then true minute quotes for a tie, never the best percentage.
    selected = {}
    for series in choices:
        for window, pair in series["observed"].items():
            score = (pair["toAt"],series["exchange"]=="LSX",-series["resolutionMs"])
            best = selected.get(window)
            if best is None or score > best[0]:
                selected[window] = (score,series,pair)
    default = max(choices,key=lambda r:(len([item for item in selected.values() if item[1] is r]),r["latestBarAt"]))
    result = {k:v for k,v in default.items() if k != "observed"}
    result["observed"] = {}
    for window, (_, series, raw) in selected.items():
        pair = dict(raw)
        if series is not default:
            pair.update({k:series[k] for k in FIELDS})
        result["observed"][window] = pair
    return result

def publish(data, asof, dest, receipts):
    dest.mkdir(parents=True,exist_ok=True)
    stats,counts,sources = Counter(), Counter(), Counter()
    parts, rows, size = [], {}, 0
    def write(path,content):
        with tempfile.NamedTemporaryFile(dir=dest,delete=False) as out:
            out.write(content)
        os.replace(out.name,path)
    def flush():
        nonlocal rows, size
        if not rows:
            return
        body = encoded({"rows":rows})
        tag = sha(body)
        name = f"rows-{len(parts):04d}.json"
        write(dest/name,body)
        parts.append({"file":name,"size":len(body),"count":len(rows),"sha256":tag})
        rows, size = {}, 0
    for isin, series in sorted(data.items()):
        row = combine(series)
        if size + len(encoded(row)) > 350000:
            flush()
        rows[isin]=row
        size += len(encoded(row))+16
        stats[row["kind"]] += 1
        for w,pair in row["observed"].items():
            counts[row["kind"],w]+=1
            sources[pair.get("exchange",row["exchange"]),w]+=1
    flush()
    stamp = dt.datetime.fromtimestamp(asof/1000,UTC).isoformat(timespec="milliseconds").replace("+00:00","Z")
    manifest = dict(schema=1,asOf=stamp,source="LS Exchange e Yahoo Finance; MIC e ISIN da Deutsche Börse",basis="per_row",exactDuration=True,maxEndLagFromLatestMinutes=30,shards=parts)
    body = encoded(manifest)
    write(dest/"manifest.json",body)
    return dict(asOf=stamp,manifestSha256=sha(body),withObservations=len(data),byKind=dict(stats),
                statusByHorizon={k:{str(w):counts[k,str(w)] for w in WINDOWS} for k in ("stock","etf")},
                byVenue={v:{str(w):sources[v,str(w)] for w in WINDOWS} for v in ("LSX","XETR","XFRA")},
                lsxReceipts=receipts,bytes=sum(s["size"] for s in parts),shards=len(parts))

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--yahoo",type=Path,required=True,help="Yahoo publish/manifest.json")
    parser.add_argument("--lsx",type=Path,required=True,help="LS Exchange run/manifest.jsonl")
    parser.add_argument("--output",type=Path,required=True,help="New snapshot directory")
    args = parser.parse_args()
    data,stamp,count = gather(args.yahoo,args.lsx)
    args.output.mkdir(parents=True,exist_ok=True)
    summary = publish(data, stamp,args.output/"publish",count)
    (args.output/"summary.json").write_bytes(encoded(summary))
    print(json.dumps(summary))
if __name__ == "__main__":
    main()
