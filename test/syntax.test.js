// I file dell'app nel browser (public/js) non sono tutti importati dai test: un errore di sintassi lì ferma l'intera app
// e verrebbe scoperto solo dalla verifica finale, dopo l'intera costruzione dei dati. Qui si controlla subito.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

test('sintassi valida in tutti i file JavaScript di app, librerie e script', () => {
  for (const dir of ['public/js', 'lib', 'scripts']) {
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.js'))) {
      const r = spawnSync(process.execPath, ['--check', path.join(dir, f)], { encoding: 'utf8' });
      assert.equal(r.status, 0, `${dir}/${f}: ${r.stderr.split('\n').slice(0, 4).join(' ')}`);
    }
  }
});
