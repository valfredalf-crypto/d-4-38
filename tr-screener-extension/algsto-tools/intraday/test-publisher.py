"""Offline publication and retention tests. Run with python test-publisher.py."""
import importlib.util
import json
import os
from datetime import datetime, timedelta, timezone
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('recent_publisher', Path(__file__).with_name('publish-recent.py'))
publisher = importlib.util.module_from_spec(spec)
spec.loader.exec_module(publisher)
START = datetime(2026, 1, 4, 9, 0, tzinfo=timezone.utc)
ISIN = 'US0378331005'


def run_git(directory, *args):
    return subprocess.run(['git', '-C', directory, '-c', 'user.name=Test',
                           '-c', 'user.email=test@example.invalid', *args],
                          capture_output=True, check=True).stdout


def slot_name(time):
    utc = time.astimezone(timezone.utc)
    slot = utc.replace(minute=utc.minute // 30 * 30)
    return slot.strftime('v1/slots/%Y%m%dT%H%MZ.json')


class LocalPublication(unittest.TestCase):
    def setUp(self):
        session = tempfile.TemporaryDirectory()
        self.addCleanup(session.cleanup)
        self.root = Path(session.name)
        self.remote = self.root / 'remote.git'
        self.remote.mkdir()
        run_git(self.remote, 'init', '--bare', '--quiet')
        self.enterContext(patch.dict(os.environ, {'GIT_ALLOW_PROTOCOL': 'file'}))
        self.enterContext(patch.object(publisher, 'REMOTE', str(self.remote)))
        self.enterContext(patch.object(publisher, 'urlopen', side_effect=AssertionError('no external HTTP in offline tests')))
        self.counter = 0

    def snapshot(self, time, price=102):
        stamp = time.isoformat(timespec='seconds').replace('+00:00', 'Z')
        cutoff = int(time.timestamp()) // 60 * 60000
        observation = {'fromAt': cutoff - 900000, 'toAt': cutoff, 'fromPrice': 100,
                       'toPrice': price, 'changePct': price - 100}
        row = {'kind': 'stock', 'exchange': 'XETR', 'source': 'Yahoo Finance', 'currency': 'EUR',
               'latestBarAt': cutoff, 'resolutionMs': 60000, 'observed': {'15': observation}}
        self.counter += 1
        source = self.root / f'input-{self.counter}'
        out = self.root / f'output-{self.counter}'
        source.mkdir()
        shard = publisher.encode({'rows': {ISIN: row}})
        shard_name = 'rows-0000.json'
        (source / shard_name).write_bytes(shard)
        manifest = {'schema': 1, 'source': publisher.PRICES_SOURCE, 'basis': 'completed_bar_close',
                    'asOf': stamp, 'exactDuration': True, 'maxEndLagFromLatestMinutes': 30,
                    'shards': [{'file': shard_name, 'size': len(shard), 'sha256': publisher.sha(shard), 'count': 1}]}
        (source / 'manifest.json').write_bytes(publisher.encode(manifest))
        pointer, data = publisher.build(source, out)
        self.assertEqual((out / slot_name(time)).read_bytes(), (out / 'v1/index.json').read_bytes())
        return out, pointer, data

    def write_branch(self, files):
        scratch = self.root / f'work-{len(list(self.root.glob("work-*")))}'
        scratch.mkdir()
        run_git(scratch, 'init', '-b', publisher.BRANCH, '--quiet')
        run_git(scratch, 'remote', 'add', 'origin', str(self.remote))
        refs = run_git(self.remote, 'for-each-ref', '--format=%(refname)')
        if refs:
            run_git(scratch, 'fetch', '--quiet', 'origin', publisher.BRANCH)
            run_git(scratch, 'reset', '--hard', 'FETCH_HEAD')
        for path, body in files.items():
            dest = scratch / path
            dest.parent.mkdir(parents=True, exist_ok=True)
            if body is None:
                dest.unlink()
            else:
                dest.write_bytes(body)
        run_git(scratch, 'add', '-A')
        run_git(scratch, 'commit', '-qm', 'Fixture state')
        run_git(scratch, 'push', '--quiet', 'origin', publisher.BRANCH)
        return self.head()

    def head(self):
        return run_git(self.remote, 'rev-parse', publisher.BRANCH).decode().strip()

    def read(self, commit, path):
        return run_git(self.remote, 'show', commit + ':' + path)

    def listings(self, commit):
        return set(run_git(self.remote, 'ls-tree', '-r', '--name-only', commit).decode().splitlines())

    def seed_state(self, time):
        out, first, wire = self.snapshot(time)
        files = {'v1/index.json': publisher.encode(first), 'v1/' + first['file']: wire}
        return out, first, files

    def test_equal_legacy_migration_same_slot_updates_and_downgrade(self):
        out, first, legacy = self.seed_state(START)
        _, preceding, wire = self.snapshot(START-timedelta(minutes=30))
        preceding_key = 'v1/'+preceding['file']
        legacy[preceding_key]=wire
        old = self.write_branch(legacy)
        migrated = publisher.publish(out)
        self.assertNotEqual(old, migrated)
        self.assertEqual(self.listings(migrated), self.listings(old)|{slot_name(START)})
        self.assertEqual(self.read(migrated,preceding_key), wire)
        self.assertEqual(self.read(migrated, slot_name(START)), legacy['v1/index.json'])
        self.assertEqual(publisher.publish(out), migrated)
        # Later in the same UTC half hour, with a different wall clock offset.
        time = (START + timedelta(minutes=14)).astimezone(timezone(timedelta(hours=2)))
        second_out, second, _ = self.snapshot(time, 104)
        changed = publisher.publish(second_out)
        self.assertNotEqual(changed, migrated)
        self.assertEqual(self.read(changed, slot_name(START)), legacy['v1/index.json'])
        self.assertEqual(json.loads(self.read(changed, 'v1/index.json')), second)
        self.assertEqual({p for p in self.listings(changed) if p.startswith('v1/slots/')}, {slot_name(START)})
        self.assertEqual(publisher.publish(second_out), changed)
        with self.assertRaises((ValueError, RuntimeError)):
            publisher.publish(out)
        conflict_output, _, _ = self.snapshot(time, 105)
        with self.assertRaises((ValueError, RuntimeError)):
            publisher.publish(conflict_output)
        self.assertEqual(self.head(), changed)

    def test_new_tick_preserves_eligible_previous_slot_and_payload(self):
        _, old, files = self.seed_state(START)
        self.write_branch(files)
        now = START + timedelta(minutes=30)
        out, new, _ = self.snapshot(now)
        tip = publisher.publish(out)
        for t, pointer in [(START, old), (now, new)]:
            actual = json.loads(self.read(tip, slot_name(t)))
            self.assertEqual(actual, pointer)
            publisher.unwrap(self.read(tip, 'v1/' + actual['file']), actual)

    def test_window_keeps_exactly_48_half_hours_and_their_objects(self):
        files = {}
        snapshots = {}
        for i in range(48):
            time = START + timedelta(minutes=30*i)
            _, pointer, wire = self.snapshot(time)
            files[slot_name(time)] = publisher.encode(pointer)
            files['v1/' + pointer['file']] = wire
            snapshots[slot_name(time)] = pointer
        files['v1/index.json'] = publisher.encode(pointer)
        self.write_branch(files)
        next_time = START + timedelta(days=1, minutes=29)
        out, pointer, _ = self.snapshot(next_time)
        tip = publisher.publish(out)
        del snapshots[slot_name(START)]
        snapshots[slot_name(next_time)] = pointer
        paths = self.listings(tip)
        self.assertEqual({p for p in paths if p.startswith('v1/slots/')}, set(snapshots))
        for filename, ptr in snapshots.items():
            self.assertEqual(json.loads(self.read(tip, filename)), ptr)
            publisher.unwrap(self.read(tip, 'v1/' + ptr['file']), ptr)
        self.assertEqual({p for p in paths if p.startswith('v1/recent-')}, {'v1/' + p['file'] for p in snapshots.values()})
        # A long gap prunes every old slot. The last stable payload may remain
        # for a reader that fetched the former stable pointer immediately before the update.
        future = next_time + timedelta(days=2)
        out, _, _ = self.snapshot(future)
        tip = publisher.publish(out)
        self.assertEqual({p for p in self.listings(tip) if p.startswith('v1/slots/')}, {slot_name(future)})

    def test_verify_reads_both_snapshot_hashes_on_every_channel(self):
        _, old, files = self.seed_state(START)
        self.write_branch(files)
        now = START + timedelta(minutes=5)
        out, new, _ = self.snapshot(now, 108)
        tip = publisher.publish(out)
        urls = []
        corrupt = set()

        def local_http(url, expected, require_cors):
            urls.append((url, require_cors))
            route = 'v1/' + url.partition('/v1/')[2].partition('?')[0]
            raw = self.read(tip, route)
            if url in corrupt:
                raw = publisher.encode({'corrupted': True})
            if expected is not None and expected != raw:
                raise ValueError('Unexpected mocked channel bytes')
            return raw

        with patch.object(publisher, 'check_http', side_effect=local_http):
            received = publisher.verify(out, tip)
            self.assertEqual(set(received), {'raw','pin','stableRaw','stableCdn'})
            for result in received.values():
                self.assertEqual(result['slotSha256'], old['sha256'])
                self.assertEqual(result['sha256'], new['sha256'])
            self.assertEqual(len([True for url, _ in urls if url.endswith('/' + old['file'])]), 4)
            self.assertEqual(len([True for url, _ in urls if url.endswith('/' + new['file'])]), 4)
            # Pinned channel corruption of the older slot payload must fail closed.
            corrupt.add(publisher.CDN + tip + '/v1/' + old['file'])
            with self.assertRaises(ValueError):
                publisher.verify(out, tip)
            # A stale stable CDN slot is recorded and never labelled verified.
            corrupt.clear()
            corrupt.add(publisher.CDN + publisher.BRANCH + '/' + slot_name(now))
            received = publisher.verify(out, tip)
            self.assertEqual(received['stableCdn']['status'], 'propagation_pending')

    def test_invalid_prior_tree_never_moves_branch(self):
        _, previous, base = self.seed_state(START)
        incoming, _, _ = self.snapshot(START + timedelta(hours=1))
        slot = slot_name(START)
        cases = {
            'unexpected file': {'v1/not-a-snapshot.json': b'{}'},
            'invalid slot minute': {slot.replace('0900Z', '0910Z'): base['v1/index.json']},
            'slot timestamp mismatch': {slot_name(START - timedelta(minutes=30)): base['v1/index.json']},
            'missing slot payload': {slot: publisher.encode({**previous, 'file': 'recent-' + 'e'*12 + '.json', 'sha256': 'e'*64})},
            'absent stable payload': {'v1/' + previous['file']: None},
        }
        for reason, changes in cases.items():
            with self.subTest(reason=reason):
                # Each damaged repository is independent.
                remote = self.root / ('broken-' + str(len(list(self.root.glob('broken-*')))))
                remote.mkdir()
                run_git(remote, 'init', '--bare', '--quiet')
                with patch.object(self, 'remote', remote), patch.object(publisher, 'REMOTE', str(remote)):
                    initial = dict(base)
                    initial.update(changes)
                    initial = {k:v for k,v in initial.items() if v is not None}
                    bad_tip = self.write_branch(initial)
                    with self.assertRaises((ValueError, RuntimeError, subprocess.CalledProcessError, KeyError)):
                        publisher.publish(incoming)
                    self.assertEqual(self.head(), bad_tip)


if __name__ == '__main__':
    unittest.main(verbosity=2)
