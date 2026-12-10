import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { deriveAccountVenues } from './tactical-account-venues.mjs';

const exec = promisify(execFile);
const application = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(process.env.TR_LIVE || path.join(application, 'push'));
const directory = path.resolve(process.env.TR_TACTICAL_DATA || path.join(root, 'data', 'cache', 'tactical'));
const venuesFile = path.join(directory, 'account-venues.json');

async function atomicWrite(file, bytes) {
  const temp = path.join(path.dirname(file), '.' + path.basename(file) + '.' + randomUUID() + '.tmp');
  try {
    await fs.writeFile(temp, bytes, { mode:0o600 });
    await fs.rename(temp, file);
  } finally {
    await fs.rm(temp, { force:true });
  }
}

async function child(name, args, timeout) {
  const options = { cwd:application, windowsHide:true, timeout, maxBuffer:256*1024,
    env:{ ...process.env, TR_LIVE:root, TR_TACTICAL_DATA:directory, TR_TACTICAL_VENUES:venuesFile } };
  const { stdout } = await exec(process.execPath, [path.join(application, name), ...args], options);
  return JSON.parse(stdout.trim());
}

async function cycle(mode) {
  const started = Date.now();
  const status = { startedAt:new Date(started).toISOString(), mode:mode.slice(2), stage:'collector' };
  let observedFailed=false;
  try {
    await fs.mkdir(directory, { recursive:true, mode:0o700 });
    const products = await fs.readFile(path.join(application, 'tactical-products.json'));
    const cohort = path.join(directory, 'cohort.json');
    let installed;
    try { installed = await fs.readFile(cohort); } catch (e) { if(e.code !== 'ENOENT') throw e; }
    if (!installed?.equals(products)) await atomicWrite(cohort, products);

    status.stage='account_venues';
    const venues = await deriveAccountVenues({ exportsDirectory:path.join(root,'..','esportazioni'),
      destination:venuesFile, products:JSON.parse(products) });
    status.verifiedAccountVenues=Object.keys(venues.rows).length;
    status.accountExport=venues.sourceId;
    status.stage='collector';
    const receipt = await child('collect-market.mjs', ['--cohort',cohort,'--output',directory,'--account-venues',venuesFile], 55000);
    status.stage='evidence';
    const market = JSON.parse(await fs.readFile(path.join(directory, 'market-status.json'),'utf8'));
    const now = Date.now();
    if (!Number.isSafeInteger(market.generation) || market.generation < started || market.generation !== receipt.started ||
        !Number.isSafeInteger(market.asOfMs) || market.asOfMs < market.generation || market.asOfMs > now ||
        now-market.asOfMs > 120000) throw Error('unaudited_market_generation');
    status.receivedAt=new Date(market.asOfMs).toISOString();
    status.freshBooks=market.withBook;
    status.histories=market.withHistory;

    // Independent observed-price monitor. A legacy tactical-model failure must
    // not prevent the fresh-book check from recording or delivering its result.
    try {
      const observedMode=mode==='--notify'?'--notify':'--check';
      const observed=await child('observed-leverage-monitor.mjs',[observedMode],15000);
      status.observed={state:observed.status,validBooks:observed.validBooks,
        eligible:observed.eligible,actionable:observed.actionable,priceOnly:observed.priceOnly,
        sent:observed.sent,reasons:observed.reasons};
      if(observed.status!=='completed')observedFailed=true;
    } catch (e) {
      observedFailed=true;
      status.observed={state:'failed',reason:e.killed?'child_timeout':'observer_failed'};
    }

    // Always update the private diagnostic report, including on an empty market.
    // The valuation and freshness checks inside the monitor remain per instrument.
    status.stage='monitor';
    const action = mode==='--notify' && market.withBook > 0 ? '--notify' : '--check';
    const result = await child('tactical-monitor.mjs', [action], 50000);
    status.signals = { state:result.status, bookReceived:result.bookReceived, eligible:result.eligible,
      sent:result.sent, suppressed:result.suppressed, samplesAdded:result.samplesAdded,
      archivedDates:result.archivedDates, window:result.window };
    status.ok=!observedFailed;
    status.stage=observedFailed?'partial':'complete';
    if(observedFailed){status.reason='observer_failed';process.exitCode=1;}
    status.monitorMode=action.slice(2);
  } catch (e) {
    status.ok=false;
    // Child stderr and push data can contain private information. Keep only the failure category.
    status.reason=e.killed?'child_timeout':e.message==='unaudited_market_generation'?e.message:
      /^[A-Z0-9_]+$/.test(String(e.code))?String(e.code):'cycle_failed';
    process.exitCode=1;
  }
  status.completedAt=new Date().toISOString();
  await atomicWrite(path.join(directory,'cycle-status.json'), JSON.stringify(status));
  console.log(JSON.stringify(status));
}

const args = process.argv.slice(2);
if (args.length!==1 || !['--notify','--check'].includes(args[0])) {
  console.error('Uso: node tactical-cycle.mjs --check|--notify');
  process.exitCode=2;
} else {
  await cycle(args[0]);
}
