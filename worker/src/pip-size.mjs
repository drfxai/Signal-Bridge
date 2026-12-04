// Pip sizes for SL/TP written as a distance ("sl 30 pips", "tp2 60p").
// A pip is a fixed price step per instrument; a point is the broker's own
// SYMBOL_POINT and is resolved by the EA, never here.
// Defaults follow trading convention and can be overridden per deployment with
// SIGNAL_PIP_SIZES, a JSON object such as {"XAUUSD":0.1,"US30":1}.
export const DEFAULT_PIP_SIZES=Object.freeze({
 XAUUSD:0.1,   // gold: 1 pip = $0.10 (30 pips = $3.00)
 XAGUSD:0.01,  // silver: 1 pip = $0.01
 BTCUSD:1,ETHUSD:1,
 US30:1,NAS100:1
});
export const FX_PIP=0.0001;
export const JPY_PIP=0.01;
export const INDEX_CRYPTO_PIP=1;
const SYMBOL=/^[A-Z0-9][A-Z0-9._-]{0,31}$/;
const FX=/^[A-Z]{3}(?:USD|EUR|JPY|GBP|CHF|AUD|CAD|NZD)$/;

export function pipSizesFromEnv(env){
 const raw=env?.SIGNAL_PIP_SIZES;
 if(!raw)return null;
 let parsed;try{parsed=typeof raw==='string'?JSON.parse(raw):raw}catch{return null}
 if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))return null;
 const out={};
 for(const [k,v] of Object.entries(parsed)){const s=String(k).toUpperCase(),n=Number(v);if(SYMBOL.test(s)&&Number.isFinite(n)&&n>0&&n<=1000)out[s]=n;}
 return Object.keys(out).length?out:null;
}

export function pipSize(symbol,overrides=null){
 const s=String(symbol||'').toUpperCase();
 if(overrides&&Number.isFinite(overrides[s])&&overrides[s]>0)return overrides[s];
 if(Object.hasOwn(DEFAULT_PIP_SIZES,s))return DEFAULT_PIP_SIZES[s];
 if(FX.test(s))return s.endsWith('JPY')?JPY_PIP:FX_PIP;
 return INDEX_CRYPTO_PIP;
}

// Price distance of one SL/TP offset, or null for points (broker-specific).
export function offsetPrice(offset){
 if(!offset||!Number.isFinite(offset.value)||offset.value<=0)return null;
 return offset.unit==='pips'&&Number.isFinite(offset.price)&&offset.price>0?offset.price:null;
}
export function hasDistanceLevels(order){
 return !!(order&&(order.stop_loss_distance||(Array.isArray(order.take_profit_distances)&&order.take_profit_distances.some(Boolean))));
}
// Entry the bridge can measure against before the EA fills: the stated entry or the zone middle.
export function referenceEntry(order){
 if(order?.entry_range&&Number.isFinite(order.entry_range.min)&&Number.isFinite(order.entry_range.max))return (order.entry_range.min+order.entry_range.max)/2;
 return Number.isFinite(order?.reference_price)&&order.reference_price>0?order.reference_price:null;
}
const round=v=>+v.toFixed(8);
// Absolute levels as far as they can be known here: pips from the stated entry.
// Returns null for a level that only the EA can place (points, or no entry).
export function approximateLevels(side,order){
 const entry=referenceEntry(order),dir=side==='SELL'?-1:1;
 const at=(abs,off,sign)=>{if(Number.isFinite(abs)&&abs>0)return abs;const d=offsetPrice(off);return entry!=null&&d!=null?round(entry+sign*dir*d):null;};
 const tps=order?.take_profits||[],offs=order?.take_profit_distances||[];
 return {entry,stop_loss:at(order?.stop_loss,order?.stop_loss_distance,-1),take_profits:tps.map((v,i)=>at(v,offs[i],1))};
}

const decimalsOf=v=>{const s=String(v);const i=s.indexOf('.');return i<0?0:s.length-i-1;};
const plain=v=>String(+Number(v).toFixed(5));
// "3761", "30 pips", "30 points": the level as the trader wrote it.
export function levelText(abs,offset){
 if(offset&&Number.isFinite(offset.value))return plain(offset.value)+' '+(offset.unit==='pips'?'pips':'points');
 return Number.isFinite(abs)&&abs>0?plain(abs):'?';
}
// "30 pips (≈ entry − 3.00)" for the bot reply: what the EA will place from the fill.
export function levelDetail(abs,offset,side,kind){
 const text=levelText(abs,offset);if(!offset)return text;
 const below=(side==='SELL')!==(kind==='SL');
 if(offset.unit!=='pips'||!Number.isFinite(offset.price))return text+' (from fill)';
 const digits=Math.max(2,decimalsOf(offset.pip)+1);
 return text+' (≈ entry '+(below?'−':'+')+' '+offset.price.toFixed(digits)+')';
}
