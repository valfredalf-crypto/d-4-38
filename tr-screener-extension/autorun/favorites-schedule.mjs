// These slots are Rome wall-clock slots, including Saturday/Sunday and DST dates.
const fmt=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Rome',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
export const FAVORITES_SLOT_MS=30*60000;
export const FAVORITES_SLOTS=Object.freeze(Array.from({length:32},(_,i)=>{const m=450+i*30;return String(Math.floor(m/60)).padStart(2,'0')+':'+String(m%60).padStart(2,'0');}));
export function favoritesSlot(now=Date.now()){
 if(!Number.isSafeInteger(now)||now<1e12)throw Error('Orario non valido');
 const slotAt=Math.floor(now/FAVORITES_SLOT_MS)*FAVORITES_SLOT_MS;
 const [day,localTime]=fmt.format(slotAt).split(' ');
 return {slotAt,day,localTime,timeZone:'Europe/Rome',allowed:FAVORITES_SLOTS.includes(localTime),endOfDay:localTime==='23:00',key:day+'_'+localTime.replace(':','-')};
}
