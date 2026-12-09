"""Collect observed LS Exchange mid prices. Verify each chart identity, unit and time basis."""
import argparse
import concurrent.futures
import datetime as dt
import gzip
import hashlib
from email.utils import parsedate_to_datetime
import html
import json
import math
import os
from pathlib import Path
import re
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from zoneinfo import ZoneInfo

UTC = dt.timezone.utc
BERLIN = ZoneInfo("Europe/Berlin")
HOST = "https://www.ls-x.de"
WINDOWS = (15, 30, 60, 120, 720)

def atomic(path, content):
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_suffix(path.suffix + ".tmp")
    temp.write_bytes(content)
    os.replace(temp,path)

def digest(raw):
    return hashlib.sha256(raw).hexdigest()

def verified_page(raw, instrument):
    page = html.unescape(raw.decode(errors="replace"))
    return bool(re.search(r'item="' + str(instrument) + r'@2" field="mid" decimals="\d+">[^<]*</span>\s*€', page))

def berlin_wall_to_utc(timestamp):
    wall = dt.datetime.fromtimestamp(timestamp / 1000, UTC).replace(tzinfo=None)
    first, second = (wall.replace(tzinfo=BERLIN, fold=f) for f in (0, 1))
    if first.utcoffset() != second.utcoffset():
        raise ValueError("ambiguous or nonexistent Berlin wall time")
    return int(first.timestamp() * 1000)

def parse_curve(payload, record, acquired):
    instrument = str(record["instrumentId"])
    curve = payload["series"]["intraday"]
    history = payload["series"]["history"]
    if (payload["info"]["isin"] != record["isin"] or curve["id"] != instrument + "midi"
            or curve["timeline"] != "intraday" or history["id"] != instrument + "midh"):
        raise ValueError("ISIN, instrument or series mismatch")
    # LS-X encodes the intraday series with Berlin civil time as pseudo-UTC.
    # History's transient final mark is true epoch UTC. Double-check against it
    # per instrument, to reject a source schema/timezone change or a stale chart.
    anchor = history["data"][-1][0]
    if anchor % 86400000 == 0 or anchor > acquired + 60000:
        raise ValueError("independent UTC timestamp unavailable")
    values, conflicts = {}, set()
    for entry in curve["data"]:
        epoch, price = entry[:2]
        if not isinstance(epoch, int) or epoch % 60000 or not isinstance(price, (int,float)) or not math.isfinite(price) or price <= 0:
            continue
        stamp = berlin_wall_to_utc(epoch)
        if stamp > acquired:
            continue
        if stamp in values and values[stamp] != price:
            conflicts.add(stamp)
        values[stamp] = price
    for stamp in conflicts:
        values.pop(stamp)
    if not values:
        raise ValueError("no valid minute mids")
    latest = max(values)
    if abs(anchor - latest) > 20 * 60000:
        raise ValueError("latest minute and independent UTC timestamp disagree")
    marks = {}
    for window in WINDOWS:
        for end in sorted(values, reverse=True):
            if latest-end > 30 * 60000:
                break
            earlier = end - window * 60000
            if earlier in values:
                end_price, start_price = values[end], values[earlier]
                pct = round((end_price / start_price - 1) * 100, 8)
                marks[str(window)] = dict(fromAt=earlier, toAt=end, fromPrice=start_price, toPrice=end_price, changePct=pct)
                break
    if not marks:
        raise ValueError("no exact pairs")
    return dict(kind=record["kind"],exchange="LSX",source="LS Exchange",currency="EUR",basis="mid",resolutionMs=60000,latestBarAt=latest,observed=marks)

class Collector:
    def __init__(self, path, cache, delay):
        self.path, self.cache, self.delay = path, cache, delay
        self.lock = threading.Lock()
        self.stopped = threading.Event()
        self.resume_at = 0
        self.next_request = 0

    def request(self, url):
        for retry in range(3):
            with self.lock:
                if self.stopped.is_set():
                    raise RuntimeError("source stopped")
                time.sleep(max(0, self.next_request - time.monotonic()))
                self.next_request = time.monotonic() + self.delay
            try:
                request = urllib.request.Request(url,headers={"User-Agent":"Mozilla/5.0 (public market data)","Accept-Encoding":"gzip"})
                with urllib.request.urlopen(request,timeout=18) as response:
                    body = response.read(4 << 20)
                    return gzip.decompress(body) if response.headers.get("Content-Encoding") == "gzip" else body
            except urllib.error.HTTPError as error:
                if error.code in (401,403):
                    self.resume_at = max(self.resume_at,time.time()+86400)
                    self.stopped.set()
                    raise
                if error.code == 429:
                    wait = error.headers.get("Retry-After","60")
                    try:
                        delay = int(wait) if wait.isdecimal() else parsedate_to_datetime(wait).timestamp()-time.time()
                    except (ValueError,TypeError):
                        delay = 60
                    with self.lock:
                        self.next_request = max(self.next_request,time.monotonic()+max(30,delay))
                        self.resume_at = max(self.resume_at,time.time()+max(30,delay))
                    if retry == 2:
                        self.stopped.set()
                elif error.code < 500:
                    raise
            except (TimeoutError,urllib.error.URLError):
                pass
            time.sleep(2**retry)
        raise ValueError("request retries exhausted")

    def instrument(self, record):
        isin, iid = record["isin"], record["instrumentId"]
        receipt = dict(isin=isin,instrumentId=iid)
        try:
            page = self.cache / (isin + ".page.gz")
            if not page.exists() or time.time()-page.stat().st_mtime>86400:
                category = "aktie" if record["kind"] == "stock" else "etf"
                url = f"{HOST}/de/{category}/{iid}"
                page_bytes = self.request(url)
                if not verified_page(page_bytes,iid):
                    raise ValueError("EUR missing at LS instrument and venue")
                atomic(page,gzip.compress(page_bytes,mtime=0))
            else:
                page_bytes = gzip.decompress(page.read_bytes())
                if not verified_page(page_bytes,iid):
                    raise ValueError("EUR page mismatch")
            receipt["pageSha256"] = digest(page_bytes)
            proof = self.cache / "evidence" / (receipt["pageSha256"] + ".page.gz")
            if not proof.exists():
                atomic(proof,gzip.compress(page_bytes,compresslevel=2,mtime=0))
            params = dict(container="chart1", instrumentId=iid, marketId=2, quotetype="mid", series="intraday,history,flags",type="", localeId=2)
            receipt["chartUrl"] = HOST + "/_rpc/json/instrument/chart/dataForInstrument?" + urllib.parse.urlencode(params)
            raw = self.request(receipt["chartUrl"])
            acquired = int(time.time()*1000)
            atomic(self.path / "raw" / (isin+".json.gz"),gzip.compress(raw,compresslevel=2,mtime=0))
            receipt.update(acquiredAt=acquired,chartSha256=digest(raw))
            receipt["row"] = parse_curve(json.loads(raw),record,acquired)
            receipt["status"] = "ok"
        except (ValueError,TypeError,KeyError,IndexError,OSError,RuntimeError) as error:
            receipt.update(status="unavailable",reason=str(error)[:160])
        return receipt

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--mapping",required=True,type=Path)
    parser.add_argument("--run",required=True,type=Path)
    parser.add_argument("--cache",required=True,type=Path,help="Persistent public instrument unit pages")
    parser.add_argument("--delay",type=float,default=.48)
    parser.add_argument("--workers",type=int,default=3)
    parser.add_argument("--limit",type=int)
    args = parser.parse_args()
    args.run.mkdir(parents=True,exist_ok=True)
    records = json.loads(args.mapping.read_bytes())
    priority = {"IE00B4L5Y983","IE00B3RBWM25","US0378331005","DE0007164600"}
    records.sort(key=lambda r:(r["isin"] not in priority, not (args.cache/(r["isin"]+".page.gz")).is_file(),digest(r["isin"].encode())))
    if args.limit:
        records = records[:args.limit]
    ledger = args.run / "manifest.jsonl"
    seen = {json.loads(l)["isin"] for l in ledger.read_text().splitlines()} if ledger.exists() else set()
    pending_records = iter(r for r in records if r["isin"] not in seen)
    collector = Collector(args.run,args.cache,max(args.delay,.38))
    with ledger.open("a",buffering=1) as out, concurrent.futures.ThreadPoolExecutor(max(1,min(4,args.workers))) as pool:
        active = set()
        def add():
            if not collector.stopped.is_set() and (item := next(pending_records,None)):
                active.add(pool.submit(collector.instrument,item))
        for _ in range(max(1,min(4,args.workers))):
            add()
        while active:
            ready, active = concurrent.futures.wait(active,return_when=concurrent.futures.FIRST_COMPLETED)
            for future in ready:
                result = future.result()
                out.write(json.dumps(result,separators=(",",":"))+"\n")
                add()
    completed = [json.loads(line) for line in ledger.read_text().splitlines()]
    summary = {"eligible":len(records), "attempted":len(completed),
               "withObservations":sum(row["status"]=="ok" for row in completed),
               "stoppedByProvider":collector.stopped.is_set(), "deferUntil":int(collector.resume_at)}
    atomic(args.run/"summary.json",json.dumps(summary).encode())
    print(json.dumps(summary),flush=True)
if __name__ == "__main__":
    main()
