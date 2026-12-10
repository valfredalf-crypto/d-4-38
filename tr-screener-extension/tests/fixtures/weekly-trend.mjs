import {weeklyEvidenceFromNative} from '../../autorun/weekly-trend-evidence.mjs';
const HOUR=3600000,DAY=86400000;
/** Synthetic five-day native OHLC fixture, independent of any actual exchange. */
export function syntheticWeeklyEvidence(isin,at){
 const lastEnd=Math.floor((at-600000)/HOUR)*HOUR,bars=[];let i=0;
 for(let date=4;date>=0;date--)for(let h=9;h>=0;h--){
  const time=lastEnd-HOUR-date*DAY-h*HOUR,close=100+i++*.04;
  bars.push({time,open:close-.01,high:close+.02,low:close-.02,close});
 }
 return weeklyEvidenceFromNative({isin,requestId:isin+'.TIB',routeVerified:true,
  identity:{isin,listings:[{slug:'TIB',currencyId:'EUR',active:true}]},
  chart:{resolution:HOUR,lastAggregateEndTime:lastEnd,aggregates:bars},receivedAt:at-100,quoteAt:at-1000});
}
