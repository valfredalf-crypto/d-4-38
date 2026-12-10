/** One independent crypto pass. Never shares the leveraged-ETF cohort or quote cache. */
import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {collectCrypto} from './crypto-collect-market.mjs';
import {runObservedCrypto} from './observed-crypto-monitor.mjs';

const application=path.dirname(fileURLToPath(import.meta.url));
const root=process.env.TR_LIVE||path.join(application,'push');
const data=process.env.TR_CRYPTO_DATA||path.join(root,'data','cache','crypto-tactical');
const exportsDirectory=process.env.TR_EXPORTS||path.resolve(root,'..','esportazioni');

export async function cryptoCycle({notify=false,collector=collectCrypto,observer=runObservedCrypto}={}){
  const startedAt=new Date().toISOString();let market=null,observed=null;
  try{
    market=await collector({output:data,exportsDirectory});
    observed=await observer({notify,root,data});
    const report={schema:1,startedAt,completedAt:new Date().toISOString(),mode:notify?'notify':'check',
      state:market.blocked||observed.status!=='completed'?'blocked':'complete',
      reason:market.blocked||observed.reason||
        (observed.status==='completed'?null:observed.status),requested:market.requested,routeCount:market.routeCount,
      books:market.withBook,missingDepth:market.missingDepth,observed:{status:observed.status,
        validBooks:observed.validBooks,eligible:observed.eligible,actionable:observed.actionable,
        priceOnly:observed.priceOnly,sent:observed.sent,reasons:observed.reasons}};
    await fs.mkdir(data,{recursive:true,mode:0o700});
    await fs.writeFile(path.join(data,'cycle-status.json'),JSON.stringify(report),{mode:0o600});
    return report;
  }catch(e){
    const report={schema:1,startedAt,completedAt:new Date().toISOString(),mode:notify?'notify':'check',
      state:'failed',reason:String(e?.message||e).slice(0,80),requested:market?.requested||0,
      routeCount:market?.routeCount||0,books:market?.withBook||0};
    await fs.mkdir(data,{recursive:true,mode:0o700});
    await fs.writeFile(path.join(data,'cycle-status.json'),JSON.stringify(report),{mode:0o600});
    return report;
  }
}

if(process.argv[1]===fileURLToPath(import.meta.url)){
  const arg=process.argv[2];if(!['--check','--notify'].includes(arg))throw Error('Uso: node crypto-tactical-cycle.mjs --check|--notify');
  const result=await cryptoCycle({notify:arg==='--notify'});
  console.log(JSON.stringify(result));
  if(result.state==='failed')process.exitCode=1;
}
