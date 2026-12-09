"""Validate a derived snapshot and promote a verified immutable Git commit on the Algsto data channel."""
import argparse
import base64
import gzip
import io
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
import hashlib
import json
import math
from pathlib import Path, PurePosixPath
import re
import shutil
import subprocess
import tempfile
import time
from urllib.request import urlopen

REMOTE = 'https://github.com/valfredalf-crypto/d-4-38.git'
BRANCH = 'algsto-data'
PREFIX = 'public/segnali/algsto/v1'
PAGES = 'https://valfredalf-crypto.github.io/d-4-38/segnali/algsto/v1/'
CDN = 'https://cdn.jsdelivr.net/gh/valfredalf-crypto/d-4-38@'
# Keep headroom below the 50 MB limit observed on the production GitHub CDN path.
PACKAGE_LIMIT = 45_000_000
MAX_SHARD_BYTES = 2_000_000

HEX = re.compile('[a-f0-9]{64}\\Z')
ID = re.compile('[A-Za-z0-9][A-Za-z0-9._-]{0,135}\\Z')
ROWS_FILE = re.compile('rows-[0-9]{4,8}\\.json\\Z')
ENTRY_KEYS = {'kind', 'name', 'historySource', 'priceBasis', 'exchange', 'identityEvidence', 'currency', 'historyDigest', 'fits', 'replay', 'quality', 'historyReason', 'excludedAssetClass'}
BLOCKED = {'portfolio', 'holdings', 'wallet', 'positions', 'accountid', 'accountnumber', 'customerid', 'userid', 'accesstoken', 'refreshtoken', 'cookie', 'auth', 'webpush', 'subscription', 'endpoint', 'p256dh', 'secret', 'password', 'candles', 'rawbars', 'rawhistory'}

def check(ok, msg):
    if not ok:
        raise ValueError(msg)

def unique(items):
    found = {}
    for key, value in items:
        check(key not in found, 'Duplicate JSON key ' + key)
        found[key] = value
    return found

def load_json(raw):

    def invalid_number(value):
        raise ValueError('Nonfinite JSON number ' + value)

    def valid_float(s):
        n = float(s)
        check(math.isfinite(n), 'Nonfinite number')
        return n
    return json.loads(raw.decode('utf-8'), object_pairs_hook=unique, parse_constant=invalid_number, parse_float=valid_float)

def scan_public(obj):
    if isinstance(obj, dict):
        for k, v in obj.items():
            check(isinstance(k, str) and re.sub('[^a-z0-9]', '', k.lower()) not in BLOCKED, 'Unexpected private or raw field ' + str(k))
            scan_public(v)
    elif isinstance(obj, list):
        for v in obj:
            scan_public(v)
    elif isinstance(obj, str):
        check(not re.search('(?:Bearer\\s+|-----BEGIN [^\\n]*PRIVATE KEY|web\\.push\\.apple\\.com/|fcm\\.googleapis\\.com/fcm/send/|/(?:Users|home)/[^ /]+/)', obj, re.I), 'Private data in snapshot')

def is_isin(s):
    if not isinstance(s, str) or not re.fullmatch('[A-Z]{2}[A-Z0-9]{9}[0-9]', s):
        return False
    digits = ''.join((str(ord(x) - 55) if 'A' <= x <= 'Z' else x for x in s))
    return sum(((lambda n: n - 9 if n > 9 else n)(int(x) * (1 + i % 2)) for i, x in enumerate(reversed(digits)))) % 10 == 0

def millis(value):
    if type(value) in (float, int):
        check(math.isfinite(value) and value > 1000000000000.0, 'Invalid asOf timestamp')
        return int(value)
    check(isinstance(value, str), 'Invalid asOf type')
    parsed = datetime.fromisoformat(value.replace('Z', '+00:00'))
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return round(parsed.timestamp() * 1000)

def sha(raw):
    return hashlib.sha256(raw).hexdigest()

def decode_asset(path, body):
    if not ROWS_FILE.fullmatch(PurePosixPath(path).name):
        return body
    data = load_json(body)
    if not isinstance(data, dict) or set(data) != {'algstoGzip'}:
        return body
    check(isinstance(data['algstoGzip'], str), 'Invalid gzip envelope')
    compressed = base64.b64decode(data['algstoGzip'], validate=True)
    with gzip.GzipFile(fileobj=io.BytesIO(compressed)) as stream:
        decoded = stream.read(MAX_SHARD_BYTES + 1)
    check(len(decoded) <= MAX_SHARD_BYTES, 'Decoded shard exceeds transport limit')
    return decoded


def encode_asset(path, raw):
    if not ROWS_FILE.fullmatch(PurePosixPath(path).name):
        return raw
    check(len(raw) <= MAX_SHARD_BYTES, 'Shard exceeds transport limit')
    compressed = gzip.compress(raw, compresslevel=8, mtime=0)
    return json.dumps({'algstoGzip': base64.b64encode(compressed).decode('ascii')},
                      separators=(',', ':')).encode('ascii')


def read(root, path):
    rel = PurePosixPath(path)
    check(not rel.is_absolute() and all((v not in ('', '..', '.') for v in rel.parts)) and ('\\' not in path), 'Unsafe asset path')
    p = root / rel
    check(p.resolve() == p and p.is_file(), 'Missing or redirected ' + path)
    raw = decode_asset(path, p.read_bytes())
    return (raw, load_json(raw))

def validate(root, expected_sha):
    root = root.resolve()
    check(bool(HEX.fullmatch(expected_sha)), 'Invalid manifest freeze')
    raw, index = read(root, 'index.json')
    scan_public(index)
    check(set(index) == {'schema', 'snapshotId', 'asOf', 'manifest', 'manifestSha256'} and type(index['schema']) is int and (index['schema'] == 1), 'Invalid index schema')
    sid = index['snapshotId']
    check(isinstance(sid, str) and ID.fullmatch(sid), 'Invalid snapshot identifier')
    base = f'snapshots/{sid}/'
    mpath = base + 'manifest.json'
    check(index['manifest'] == mpath and index['manifestSha256'] == expected_sha, 'Unexpected index target')
    mb, manifest = read(root, mpath)
    check(sha(mb) == expected_sha, 'Frozen manifest mismatch')
    scan_public(manifest)
    check(manifest['schema'] == 1 and manifest['snapshotId'] == sid and (manifest['asOf'] == index['asOf']) and re.fullmatch('\\d{4}-\\d{2}-\\d{2}', manifest['anchor']) and isinstance(manifest['modelId'], str) and manifest['modelId'], 'Manifest identity mismatch')
    cutoff = millis(index['asOf'])
    check(millis(manifest['anchor']) <= cutoff, 'Future replay anchor')
    shards = manifest['shards']
    check(isinstance(shards, list) and shards, 'Snapshot has no shards')
    files = {'index.json': sha(raw), mpath: expected_sha}
    sizes = {'index.json': len(raw), mpath: len(mb)}
    seen = set()
    classes = {}
    exclusions = {}
    histories = {}
    for desc in shards:
        file = desc['file']
        check(isinstance(file, str) and ROWS_FILE.fullmatch(file), 'Invalid shard path')
        path = base + file
        check(path not in files, 'Duplicate shard entry')
        data, block = read(root, path)
        check(type(desc['size']) is int and desc['size'] == len(data) and (sha(data) == desc['sha256']), f'Shard checksum or size mismatch {file}')
        check(isinstance(block, dict) and set(block) == {'rows'} and isinstance(block['rows'], dict), 'Invalid row dictionary')
        check(type(desc['count']) is int and desc['count'] == len(block['rows']) and (desc['count'] > 0), 'Invalid shard count')
        for isin, entry in block['rows'].items():
            check(is_isin(isin) and isin not in seen, 'Invalid or duplicate ISIN ' + isin)
            seen.add(isin)
            check(isinstance(entry, dict) and (not set(entry) - ENTRY_KEYS) and (ENTRY_KEYS - {'quality', 'historyReason', 'excludedAssetClass'} <= set(entry)), 'Unknown/missing entry field ' + isin)
            check(isinstance(entry['name'], str) and entry['name'].strip() and (entry['currency'] == 'EUR'), 'Missing name/currency ' + isin)
            if 'excludedAssetClass' in entry:
                check(entry['excludedAssetClass'] in ('ETC', 'ETN') and entry['kind'] == 'etf', 'Unknown debt product exclusion ' + isin)
            missing = entry['historyDigest'] is None
            if missing:
                check(not entry['fits'] and (not entry['replay']) and (entry['priceBasis'] == 'unavailable') and isinstance(entry.get('historyReason'), str) and entry['historyReason'].strip(), 'Unavailable row lacks missing-data evidence ' + isin)
            else:
                check(isinstance(entry['historyDigest'], str) and HEX.fullmatch(entry['historyDigest']), 'Invalid history digest ' + isin)
            if 'excludedAssetClass' in entry:
                check(missing, 'Ineligible debt products must be excluded from fitted forecasts')
                label = entry['excludedAssetClass']
                exclusions[label] = exclusions.get(label, 0) + 1
            elif not missing:
                kind = entry['kind']
                histories[kind] = histories.get(kind, 0) + 1
            scan_public(entry)
            fits = entry['fits']
            expected_horizons = set() if missing else {'1w', '3m', '6m', '1y'}
            check(isinstance(fits, dict) and set(fits) == expected_horizons, 'Invalid fit horizons ' + isin)
            replay = entry['replay']
            check(isinstance(replay, dict) and set(replay) == expected_horizons, 'Invalid replay horizons ' + isin)
            for key, fit in fits.items():
                check(isinstance(fit, dict), 'Invalid fit ' + isin)
                check(fit.get('status') in ('available', 'unavailable'), 'Unexpected fit status ' + isin)
                if fit.get('status') == 'available':
                    factors = fit.get('factors')
                    check(isinstance(factors, list) and len(factors) == 48 and all((type(v) in (float, int) and math.isfinite(v) and (v > 0) for v in factors)), 'Invalid model factors ' + isin)
                    check(fit.get('historyAt', cutoff) <= fit.get('fitAt', cutoff) <= cutoff, 'Future fit component ' + isin)
                    check(fit.get('modelId') == manifest['modelId'] and fit.get('isin') == isin and (fit.get('key') == key), 'Fit identity mismatch ' + isin)
            kind = entry['kind']
            check(kind in ('stock', 'etf'), 'Unknown asset kind ' + str(kind))
            classes[kind] = classes.get(kind, 0) + 1
        files[path] = sha(data)
        sizes[path] = len(data)
    if 'report' in manifest:
        desc = manifest['report']
        check(desc['file'] == 'backtest.json', 'Unexpected auxiliary report')
        name = base + desc['file']
        raw, report = read(root, name)
        check(sha(raw) == desc['sha256'] and len(raw) == desc['size'], 'Backtest report mismatch')
        scan_public(report)
        check(report['universe'] == classes and report['anchor'] == manifest['anchor'] and (report['asOf'] == index['asOf']) and (report['method']['modelId'] == manifest['modelId']), 'Backtest report metadata mismatch')
        if 'excludedNonFunds' in report:
            check(report['excludedNonFunds'] == exclusions, 'Debt product exclusions mismatch')
        if 'seriesWithHistory' in report:
            check(report['seriesWithHistory'] == histories, 'Source history coverage mismatch')
        files[name] = sha(raw)
        sizes[name] = len(raw)
    actual = {'index.json'} | {str(f.relative_to(root)) for f in (root / base).rglob('*') if f.is_file() or f.is_symlink()}
    check(actual == set(files), 'Unreferenced or missing asset in publish directory')
    return {'version': 1, 'snapshotId': sid, 'asOf': index['asOf'], 'rows': len(seen), 'assetTypes': classes, 'withHistory': histories, 'excludedDebt': exclusions, 'manifestSha256': expected_sha, 'manifestURL': PAGES + mpath, 'indexURL': PAGES + 'index.json', 'files': files, 'sizes': sizes, 'bytes': sum(sizes.values())}


def git(repo, *args):
    """Use the host's configured Git credentials. Never write credential settings."""
    cmd = ['git', '-c', 'user.name=Algsto snapshot publisher',
           '-c', 'user.email=codex@users.noreply.github.com', *args]
    return subprocess.check_output(cmd, cwd=repo, text=True).strip()


def verify_cdn(proof, ref, paths):
    def verify(rel):
        url = f'{CDN}{ref}/{PREFIX}/{rel}'
        for attempt in range(5):
            try:
                with urlopen(url, timeout=30) as response:
                    data = decode_asset(rel, response.read())
                    check(response.status == 200 and sha(data) == proof['files'][rel]
                          and len(data) == proof['sizes'][rel], 'CDN content mismatch: ' + rel)
                    check(response.headers.get('Access-Control-Allow-Origin') in ('*', 'https://app.traderepublic.com'),
                          'CDN CORS mismatch: ' + rel)
                    check(response.headers.get_content_type() == 'application/json', 'CDN MIME mismatch: ' + rel)
                return
            except (OSError, ValueError):
                if attempt == 4:
                    raise
                time.sleep(2**attempt)
    with ThreadPoolExecutor(max_workers=6) as pool:
        list(pool.map(verify, paths))


def prepare(repo, source, proof):
    folder = repo / PREFIX
    old_raw, old = read(folder, 'index.json')
    validate(folder, old['manifestSha256'])
    current_id = old['snapshotId']
    new_id = proof['snapshotId']
    if new_id == current_id:
        check(sha(old_raw) == proof['files']['index.json'], 'Snapshot ID collision')
        return False

    check(millis(old['asOf']) < millis(proof['asOf']), 'New snapshot must be more recent')
    new_folder = folder / 'snapshots' / new_id
    check(not new_folder.exists(), 'Snapshot ID already exists')
    for rel, expected in proof['files'].items():
        data = decode_asset(rel, (source / rel).read_bytes())
        check(sha(data) == expected, 'Source changed during preparation: ' + rel)
        dest = folder / rel
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(encode_asset(rel, data))
    for child in (folder / 'snapshots').iterdir():
        if child.name in (current_id, new_id):
            continue
        check(not child.is_symlink() and child.is_dir() and ID.fullmatch(child.name), 'Unexpected prior snapshot directory')
        # Prune only this new tree. Previously pinned Git commits still contain every byte.
        shutil.rmtree(child)

    git(repo, 'add', '--all', '--', PREFIX)
    sizes = git(repo, 'ls-files', '-z').split('\0')
    total = sum((repo / name).stat().st_size for name in sizes if name)
    check(total <= PACKAGE_LIMIT, 'The latest two versions would exceed the conservative CDN package limit')
    return True


def distribute(source, proof, action):
    with tempfile.TemporaryDirectory(prefix='algsto-publication-') as name:
        folder = Path(name)
        repo = folder / 'repository'
        git(folder, 'clone', '--quiet', '--single-branch', '--depth=1', '--branch', BRANCH, REMOTE, str(repo))
        parent = git(repo, 'rev-parse', 'HEAD')
        changed = prepare(repo, source, proof)
        if changed:
            git(repo, 'commit', '--quiet', '-m', 'Publish Algsto snapshot ' + proof['snapshotId'])
        candidate = git(repo, 'rev-parse', 'HEAD')
        tag = 'refs/tags/algsto-snapshot-' + proof['snapshotId']
        report = {'snapshotId': proof['snapshotId'], 'parent': parent, 'commit': candidate, 'changed': changed,
                  'files': len(proof['files']), 'manifestSha256': proof['manifestSha256'], 'action': action}
        if action == 'plan':
            return report
        if changed:
            # First publish and verify the immutable candidate while the tracking branch is still unchanged.
            existing = git(repo, 'ls-remote', '--refs', 'origin', tag)
            if existing:
                pinned = existing.split()[0]
                git(repo, 'fetch', '--quiet', '--depth=2', 'origin', tag)
                check(git(repo, 'rev-parse', 'FETCH_HEAD^{tree}') == git(repo, 'rev-parse', 'HEAD^{tree}')
                      and git(repo, 'rev-parse', 'FETCH_HEAD^') == parent, 'Snapshot tag collision')
                candidate = pinned
                report['commit'] = pinned
            else:
                git(repo, 'push', '--quiet', 'origin', candidate + ':' + tag)
            verify_cdn(proof, candidate, proof['files'])
            # Normal fast-forward push refuses concurrent writers without rewriting their history.
            git(repo, 'push', '--quiet', 'origin', candidate + ':refs/heads/' + BRANCH)
        else:
            verify_cdn(proof, candidate, proof['files'])
        check(git(repo, 'ls-remote', '--refs', 'origin', 'refs/heads/' + BRANCH).split()[0] == candidate,
              'Unexpected data branch head')
        # A CDN branch alias can remain cached after a successful promotion. Request invalidation.
        if changed:
            try:
                with urlopen(f'https://purge.jsdelivr.net/gh/valfredalf-crypto/d-4-38@{BRANCH}/{PREFIX}/index.json',
                             timeout=20) as response:
                    response.read()
            except OSError:
                pass
        verify_cdn(proof, BRANCH, ['index.json'])
        report.update(immutableVerified=True, currentIndexVerified=True)
        return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=['check', 'plan', 'publish', 'verify'])
    parser.add_argument('--source', required=True, type=Path)
    parser.add_argument('--manifest-sha256', help='Expected digest from the generator receipt')
    parser.add_argument('--commit', help='Pinned 40-character data commit for verification')
    parser.add_argument('--receipt', type=Path, help='Write a JSON receipt to this local file')
    options = parser.parse_args()
    source = options.source.resolve()
    _, index = read(source, 'index.json')
    digest = options.manifest_sha256 or index['manifestSha256']
    proof = validate(source, digest)
    if options.action == 'check':
        report = {key: value for key, value in proof.items() if key not in ('files', 'sizes')}
        report['files'] = len(proof['files'])
    elif options.action == 'verify':
        check(options.commit and re.fullmatch('[a-f0-9]{40}', options.commit), 'Immutable commit required')
        verify_cdn(proof, options.commit, proof['files'])
        verify_cdn(proof, BRANCH, ['index.json'])
        report = {'commit': options.commit, 'snapshotId': proof['snapshotId'], 'files': len(proof['files']),
                  'manifestSha256': digest, 'immutableVerified': True, 'currentIndexVerified': True}
    else:
        report = distribute(source, proof, options.action)
    payload = json.dumps(report, indent=2, ensure_ascii=False)
    if options.receipt:
        options.receipt.write_text(payload+'\n')
    print(payload)


if __name__ == '__main__':
    main()
