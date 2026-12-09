"""Offline regression for partial LS coverage, Yahoo-only updates, provenance and four-day expiry."""
import argparse
from copy import deepcopy
from datetime import datetime
import importlib.util
import json
from pathlib import Path

HERE = Path(__file__).resolve().parent
MINUTE = 60000
DAY = 86400000
APPLE = "US0378331005"

def load(name):
    spec = importlib.util.spec_from_file_location(name,HERE/(name+".py"))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod

def check(condition, message):
    if not condition:
        raise ValueError(message)

def quote(window,end,start_price,end_price):
    return {"fromAt":end-window*MINUTE,"toAt":end,"fromPrice":start_price,"toPrice":end_price,
            "changePct":round((end_price/start_price-1)*100,8)}

def sample_case():
    # Prices/timestamps reproduced from the two public Apple feeds on 9 Dec 2026.
    yahoo = dict(kind="stock",currency="EUR",exchange="XETR",source="Yahoo Finance",
                 basis="completed_bar_close",resolutionMs=300000,latestBarAt=1796833800000,
                 observed={"15":quote(15,1796833800000,324.2,323.85)})
    lsx = dict(kind="stock",currency="EUR",exchange="LSX",source="LS Exchange",basis="mid",
               resolutionMs=60000,latestBarAt=1796841060000,
               observed={"15":quote(15,1796841060000,322.9,323.0),
                         "720":quote(720,1796841000000,323.925,323.025)})
    return yahoo,lsx

def replay_sample(refresh,combined,publisher):
    yahoo,lsx = sample_case()
    cutoff = lsx["latestBarAt"]+30*MINUTE
    # The previously retained 12h midpoint carried explicit LSX overrides on a Yahoo row.
    prev = deepcopy(yahoo)
    prev["observed"]["720"] = {**lsx["observed"]["720"], **{k:lsx[k] for k in combined.FIELDS}}
    data = {APPLE:[deepcopy(yahoo)]}
    count = refresh.merge_previous(combined,data,{"rows":{APPLE:prev}},cutoff)
    row = combined.combine(data[APPLE])
    publisher.validate_observations(APPLE,row,cutoff)
    check(count==1,"a missing 12h interval should survive the LS outage")
    for w,original in (("15",yahoo),("720",lsx)):
        pair = row["observed"][w]
        check(all(pair.get(k,row[k])==original[k] for k in combined.FIELDS),"changed per-pair provenance")
        check(all(pair[k]==v for k,v in original["observed"][w].items()),"carried return, price or time changed")
    data = {APPLE:[deepcopy(yahoo)]}
    count = refresh.merge_previous(combined,data,{"rows":{APPLE:deepcopy(lsx)}},cutoff)
    chosen = combined.combine(data[APPLE])
    check(count==2 and chosen["observed"]["15"]["toAt"]==lsx["observed"]["15"]["toAt"],"newer verified quote should win")
    data = {}
    expiry = lsx["observed"]["720"]["toAt"]+4*DAY
    refresh.merge_previous(combined,data,{"rows":{APPLE:deepcopy(lsx)}},expiry)
    check("720" in combined.combine(data[APPLE])["observed"],"inclusive four-day boundary")
    data = {APPLE:[deepcopy(yahoo)]}
    refresh.merge_previous(combined,data,{"rows":{APPLE:deepcopy(lsx)}},expiry+1)
    check(set(combined.combine(data[APPLE])["observed"])=={"15"},"expiry must apply to each pair individually")
    data = {APPLE:[deepcopy(yahoo)]}
    refresh.merge_previous(combined,data,{"rows":{APPLE:deepcopy(lsx)}},cutoff+5*DAY)
    check(not data,"expired pairs survived")
    return {"sample":"Apple official EUR listings","retained12hPct":lsx["observed"]["720"]["changePct"],"expiryAndPerPairOrigin":"passed"}

def replay_real(refresh,combined,publisher,yahoo,lsx,snapshot,mapping):
    expected = {r["isin"] for r in json.loads(mapping.read_bytes())}
    ys = json.loads((yahoo/"summary.json").read_bytes())
    ys["eligible"] = json.loads((yahoo/"run.json").read_bytes())["eligible"]
    receipts = [json.loads(l) for l in (lsx/"manifest.jsonl").read_text().splitlines()]
    status = refresh.source_health(ys,receipts,expected)
    check((status["yahoo"]["eligible"],status["yahoo"]["attempted"],status["yahoo"]["partial"])==(12685,12685,False),"reference Yahoo health")
    h = status["lsx"]
    check((h["attempted"],h["eligible"],h["withObservations"],h["partial"],h["accessDenied"])==(323,1309,305,True,True),"reference LS partial health")
    previous = json.loads(snapshot.read_bytes())
    asof = int(datetime.fromisoformat(previous["asOf"].replace("Z","+00:00")).timestamp()*1000)+30*MINUTE
    # Reuse the complete original Yahoo input while simulating a following slot with no new LS data.
    data = {}
    yman = json.loads((yahoo/"publish/manifest.json").read_bytes())
    for shard in yman["shards"]:
        for isin,row in json.loads((yahoo/"publish"/shard["file"]).read_bytes())["rows"].items():
            combined.add(data,isin,row)
    health_following = refresh.source_health(ys,[],expected)
    check(health_following["lsx"]["attempted"]==0 and health_following["lsx"]["partial"],"no new LS quotes")
    kept = refresh.merge_previous(combined,data,previous,asof)
    measured = {isin:combined.combine(series) for isin,series in data.items()}
    for isin,row in measured.items():
        publisher.validate_observations(isin,row,asof)
    expected_pairs = {(isin,w):(pair,row) for isin,row in previous["rows"].items() for w,pair in row["observed"].items() if pair["toAt"]>=asof-4*DAY}
    actual = {(isin,w):(pair,row) for isin,row in measured.items() for w,pair in row["observed"].items()}
    check(actual.keys()==expected_pairs.keys(),"Yahoo-only refresh lost or introduced a measured pair")
    for key,(pair,row) in actual.items():
        old, original = expected_pairs[key]
        for field in ("fromAt","toAt","fromPrice","toPrice","changePct"):
            check(pair[field]==old[field],"return or timestamp changed "+str(key))
        for field in combined.FIELDS:
            check(pair.get(field,row.get(field))==old.get(field,original.get(field)),"provenance changed "+str(key))
    follow = {}
    refresh.merge_previous(combined,follow,{"rows":measured},asof+5*DAY)
    check(not follow,"five-day expiry failed")
    return {"sources":{"yahooAttempted":ys["attempted"],"lsx":h},"followingYahooOnly":{"instruments":len(measured),"pairs":len(actual),"carried":kept,"expired":sum(len(r['observed']) for r in previous['rows'].values())-len(actual)}}

if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--yahoo",type=Path)
    parser.add_argument("--lsx",type=Path)
    parser.add_argument("--snapshot",type=Path,help="Expanded public channel payload from 9 Dec 2026 18:39:09Z")
    parser.add_argument("--mapping",type=Path,default=HERE/"lsx-mapping.json")
    args = parser.parse_args()
    refresh,combined,publisher = [load(name) for name in ("refresh-recent","combine","publish-recent")]
    report = replay_sample(refresh,combined,publisher)
    if any((args.yahoo,args.lsx,args.snapshot)):
        if not all((args.yahoo,args.lsx,args.snapshot)):
            parser.error("--yahoo, --lsx and --snapshot must be supplied together")
        report["referenceReplay"] = replay_real(refresh,combined,publisher,args.yahoo,args.lsx,args.snapshot,args.mapping)
    print(json.dumps(report,indent=2))
