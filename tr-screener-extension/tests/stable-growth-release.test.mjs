import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';

const root=new URL('../autorun/',import.meta.url);
const release=JSON.parse(readFileSync(new URL('stable-growth-release.json',root),'utf8'));
const install=readFileSync(new URL('install-stable-growth-filter.ps1',root),'utf8');

test('the recovery release cannot reinstall the obsolete 12/24 hour filter',()=>{
  assert.equal(release.policyVersion,'tr-native-5d-trend-v1');
  const expected=['balanced-candidates.mjs','stable-growth-filter.mjs','stable-intraday-retention.mjs','weekly-trend-evidence.mjs'];
  assert.deepEqual(release.files.map(f=>f.path).sort(),expected);
  for(const entry of release.files){
    const bytes=readFileSync(new URL(entry.path,root));
    assert.equal(entry.bytes,bytes.length,entry.path);
    assert.equal(entry.sha256,createHash('sha256').update(bytes).digest('hex'),entry.path);
  }
  assert.match(install,/\$manifest\.policyVersion -ne 'tr-native-5d-trend-v1'/);
  assert.doesNotMatch(install,/Native OHLC retained for 48h/);
});
