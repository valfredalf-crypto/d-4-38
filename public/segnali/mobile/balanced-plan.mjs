import {validateSnapshot,snapshotState} from './snapshot.mjs';
const classes=new Set(['equity','bond','other']);
const round=n=>Math.round((n+Number.EPSILON)*100)/100;

export function positionClass(position,local={}){
 const type=position.assetType || position.type;
 if(type==='stock')return {assetClass:'equity',source:'position_type'};
 if(type==='bond')return {assetClass:'bond',source:'position_type'};
 if(type==='crypto')return {assetClass:'other',source:'position_type'};
 const choice=Object.hasOwn(local || {},position.id)?local[position.id]:null;
 if(choice && classes.has(choice.assetClass) && Number.isFinite(choice.at))return {assetClass:choice.assetClass,source:'local_user_choice'};
 return {assetClass:'unknown',source:'unclassified'};
}

/** Indicative weights on observed market values, before unknown taxes/costs. No trade or return prediction. */
export function buildBalancedPlan(snapshot,local={},now=Date.now()){
 if(!snapshot)return {status:'missing',reason:'Attendi le posizioni dal PC.'};
 try{validateSnapshot(snapshot,now);}catch{return {status:'unavailable',reason:'Snapshot non riconosciuto: aggiorna i dati.'};}
 if(!snapshot.positions.length || snapshot.positions.some(p=>!Number.isFinite(p.marketValueEUR)||p.marketValueEUR<0))return {status:'unavailable',reason:'Servono valori EUR per tutte le posizioni rilevate.'};
 const total=snapshot.positions.reduce((s,p)=>s+p.marketValueEUR,0);
 if(!(total>0))return {status:'unavailable',reason:'Valore osservato non positivo.'};
 const totals={equity:0,bond:0,other:0,unknown:0};
 const positions=snapshot.positions.map(p=>{const c=positionClass(p,local);totals[c.assetClass]+=p.marketValueEUR;return {id:p.id,name:p.name || p.id,valueEUR:p.marketValueEUR,weightPct:p.marketValueEUR/total*100,...c};});
 const equityTarget=round(total*.6),targets=[{assetClass:'equity',label:'Azionario diversificato',targetPct:60,targetEUR:equityTarget},{assetClass:'bond',label:'Obbligazionario',targetPct:40,targetEUR:round(total-equityTarget)}];
 for(const t of targets){t.classifiedEUR=round(totals[t.assetClass]);t.classifiedPct=totals[t.assetClass]/total*100;t.adjustmentMinEUR=round(t.targetEUR-totals[t.assetClass]-totals.unknown);t.adjustmentMaxEUR=round(t.targetEUR-totals[t.assetClass]);}
 return {status:snapshotState(snapshot,now).status,asOf:snapshot.source.collectedAt,totalObservedEUR:round(total),scope:'observed_positions_excluding_cash',coverageComplete:snapshot.source.portfolioComplete===true,
  positions,targets,unclassifiedEUR:round(totals.unknown),unclassifiedPct:totals.unknown/total*100,otherEUR:round(totals.other),
  executionCostsEUR:null,saleTaxEUR:null,incrementalNetBenefitEUR:null,ordersAvailable:false,
  note:'Ipotesi di pesi 60/40 sul valore osservato, prima di costi e imposte. Esclude liquidità e strumenti non rilevati. Non è un elenco di ordini né una previsione di rendimento.'};
}
