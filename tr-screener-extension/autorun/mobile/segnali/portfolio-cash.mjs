const cashMaxAge=15*60*1000;
export const validAccountContext=value=>typeof value==='string'&&/^[A-Za-z0-9_-]{16,128}$/.test(value);

export function currentPortfolioCash(record,now){
 if(record?.source?.method!=='passive_visible_dom'){
  return {cashEUR:Number.isFinite(record?.cashEUR)?record.cashEUR:null,cashObservedAt:null,cashAccountContext:null};
 }
 const scope=record.source.accountContext,at=record.cashObservedAt;
 const verified=validAccountContext(scope)&&record.cashAccountContext===scope&&Number.isFinite(record.cashEUR)&&
  Number.isSafeInteger(at)&&at>=1e12&&at<=now&&now-at<=cashMaxAge;
 return verified?{cashEUR:record.cashEUR,cashObservedAt:at,cashAccountContext:scope}:{cashEUR:null,cashObservedAt:null,cashAccountContext:null};
}
