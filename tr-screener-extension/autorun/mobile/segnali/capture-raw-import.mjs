/** Convert a filtered visible-DOM capture on the PC; no raw account data leave via stdout. */
import fs from 'node:fs/promises';
import {normalizePortfolio,parseHeaderEUR} from '../dom-portfolio.mjs';
import {receivePortfolio} from './mobile-host.mjs';
const [file,nativeRoot]=process.argv.slice(2);
try {
 if(!file || !nativeRoot)throw Error('Percorsi acquisizione e native richiesti');
 const stat=await fs.stat(file);if(stat.size>200000)throw Error('Acquisizione troppo grande');
 const raw=JSON.parse(await fs.readFile(file,'utf8'));
 if(raw.kind!=='tr-portfolio-raw-dom-v1' || !Number.isFinite(raw.collectedAt) || Date.now()-raw.collectedAt>15*60000)throw Error('Acquisizione assente o da aggiornare');
 const labels=(raw.totalLabels || []).filter(x=>parseHeaderEUR(x)!==null);
 const observed=normalizePortfolio({rows:raw.rows,totalLabel:labels.length===1?labels[0]:null,collectedAt:raw.collectedAt});
 if(!observed.portfolioComplete)throw Error('Riconciliazione fallita: '+observed.errors.join(','));
 const capture={kind:'tr-portfolio-dom-v1',source:{...observed.source,method:'passive_visible_dom',scope:'brokerage_visible_panel',portfolioComplete:false,portfolioWidgetComplete:true},positions:observed.positions,portfolioValueEUR:observed.portfolioValueEUR,cashEUR:null,cashObservedAt:null};
 console.log(JSON.stringify(await receivePortfolio(capture,nativeRoot)));
}catch(e){console.error(String(e.message));process.exitCode=1;}
