import {signalMetadata} from './signal-metadata.mjs';
import {parseTelegramTrade,normalizeSignalText} from './telegram-parser.mjs';
import {parseGodModeAlert} from './godmode-parser.mjs';
import {validateTradingView} from './validate.mjs';
// Explicit formats only. Unknown indicator prose is never guessed into an order.
export function parseSignalMessage(text,now=Date.now(),options={}){
 if(typeof text!=='string'||!text.trim()||text.length>4096)return {ok:false,reason:'EMPTY_OR_TOO_LONG'};
 const raw=text.trim();
 if(raw.includes('[[DRFX]]'))return parseGodModeAlert(raw,now);
 if(raw.startsWith('{')){
  try{const b=JSON.parse(raw);if(b.schema_version)return {ok:true,signal:validateTradingView(b,now)};const allowed=['symbol','action','side','entry','sl','tp','tp1','tp2','tp3','sl_pips','tp1_pips','tp2_pips','tp3_pips','lot','volume','id','external_signal_id','timeframe','tf','engines','engine'];if(!b||Array.isArray(b)||Object.keys(b).some(k=>!allowed.includes(k)))return {ok:false,reason:'INVALID_SIMPLE_JSON'};if(b.sl!=null&&b.sl_pips!=null)return {ok:false,reason:'DUPLICATE_STOP_LOSS'};if([1,2,3].some(n=>b['tp'+n]!=null&&b['tp'+n+'_pips']!=null)||(Array.isArray(b.tp)&&[1,2,3].some(n=>b['tp'+n+'_pips']!=null)))return {ok:false,reason:'DUPLICATE_TAKE_PROFIT_PRICE'};const pips=v=>v==null?null:String(v)+' pips';const tps=Array.isArray(b.tp)?b.tp:[b.tp1??pips(b.tp1_pips),b.tp2??pips(b.tp2_pips),b.tp3??pips(b.tp3_pips)].filter(v=>v!=null);const lines=[b.side||b.action,b.symbol,...(b.entry!=null?['ENTRY: '+b.entry]:[]),'SL: '+(b.sl??pips(b.sl_pips)),...tps.map((v,i)=>'TP'+(i+1)+': '+v),...(b.lot!=null||b.volume!=null?['LOT: '+(b.lot??b.volume)]:[])];const parsed=parseTelegramTrade(lines.join('\n'),now,options);const id=b.external_signal_id??b.id;if(id!==undefined){if(typeof id!=='string'||!/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,95}$/.test(id))return {ok:false,reason:'INVALID_SIGNAL_ID'};if(parsed.ok)parsed.signal.external_signal_id=id;}if(parsed.ok){const metadata=signalMetadata({timeframe:b.timeframe??b.tf,engines:b.engines??b.engine});if(Object.keys(metadata).length)parsed.signal.metadata=metadata;}return parsed}
  catch(e){return {ok:false,reason:e.code||'INVALID_INDICATOR_JSON'}}
 }
 const fields={};
 const orderText=raw.replace(/^(TF|TIMEFRAME|ENGINES?)\s*[:=]\s*(.+)$/gim,(_,label,value)=>{
  fields[label.toUpperCase().startsWith('ENGINE')?'engines':'timeframe']=value;
  return '';
 });
 const parsed=parseTelegramTrade(orderText,now,options);
 const metadata=signalMetadata(fields);
 if(parsed.ok&&Object.keys(metadata).length)parsed.signal.metadata=metadata;
 return parsed;
}
// Forwarded and slightly delayed signals: both the delivery time (msg.date) and,
// when present, the original post time (forward_origin.date) must sit inside a
// configurable window. Execution is re-validated by the EA against live price.
export const SIGNAL_FRESHNESS_DEFAULT_SECONDS=600;
export const SIGNAL_FRESHNESS_MIN_SECONDS=60;
export const SIGNAL_FRESHNESS_MAX_SECONDS=1800;
export function freshnessWindowSeconds(value){
 const n=Number(value);
 if(value===null||value===undefined||value===''||!Number.isInteger(n)||n<=0)return SIGNAL_FRESHNESS_DEFAULT_SECONDS;
 return Math.min(SIGNAL_FRESHNESS_MAX_SECONDS,Math.max(SIGNAL_FRESHNESS_MIN_SECONDS,n));
}
export function telegramMessageFresh(msg,now=Date.now(),windowSeconds=SIGNAL_FRESHNESS_DEFAULT_SECONDS){
 const windowMs=freshnessWindowSeconds(windowSeconds)*1000;
 const valid=t=>Number.isInteger(t)&&t>0&&t*1000<=now+30000&&now-t*1000<windowMs;
 if(!valid(msg?.date))return false;
 const origin=msg?.forward_origin?.date??msg?.forward_date;
 if(origin!==undefined&&(!valid(origin)||origin>msg.date+30))return false;
 return true;
}

const MGMT_MAX=300;
const PRICE='([0-9]+(?:\\.[0-9]+)?)';
// Reply-based management. Every pattern is anchored to the whole message so a
// sentence that merely mentions "close" never manages a trade.
export function parseManagementCommand(text){
 const raw=normalizeSignalText(text).replace(/[.!✅✔️]+$/u,'').replace(/\s+/g,' ').trim();
 if(!raw||raw.length>MGMT_MAX)return null;
 let m;
 if((m=raw.match(/^(?:TP\s*([123])|TARGET\s*([123])|هدف\s*([123]))\s*(?:HIT|REACHED|DONE|SMASHED|خورد|زد|تحقق)?$/i)))return {event:'TP'+(m[1]||m[2]||m[3])};
 if(/^(?:(?:STOP\s*LOSS|SL)\s*(?:HIT|REACHED)?|استاپ\s*خورد|حد\s*ضرر\s*خورد)$/i.test(raw))return {event:'SL'};
 if(/^(?:CLOSE(?:\s+(?:ALL|POSITION|TRADE|NOW|FULL))?|CLOSE\s+100\s*%|بستن|ببند|ببندید|کلوز|اغلق|إغلاق)$/i.test(raw))return {event:'CLOSE'};
 if(/^(?:(?:MOVE\s+)?(?:SL|STOP(?:\s*LOSS)?)\s+(?:TO\s+)?(?:BE|B\/E|BREAK\s*-?\s*EVEN|ENTRY|ENTRY\s+PRICE)|BREAK\s*-?\s*EVEN|BE|RISK\s*-?\s*FREE|SET\s+RISK\s*-?\s*FREE|ریسک\s*فری|ریسکفری|سربسر|سر\s*به\s*سر|استاپ\s*(?:روی|به)\s*(?:نقطه\s*)?ورود)$/i.test(raw))return {event:'BE'};
 if((m=raw.match(/^(?:CLOSE|TAKE|SECURE)\s+(?:HALF|50\s*%)(?:\s+(?:POSITION|PROFIT|PROFITS|NOW))?$|^(?:نصف|نیمی)\s*(?:از\s*)?(?:حجم\s*)?(?:را\s*)?(?:ببند|ببندید|سیو)$|^سیو\s*سود\s*50\s*%?$/i)))return {event:'CLOSE_PCT',value:50};
 if((m=raw.match(/^(?:CLOSE|TAKE|SECURE)\s+([0-9]{1,3})\s*%(?:\s+(?:POSITION|PROFIT|PROFITS|NOW))?$|^([0-9]{1,3})\s*%\s*(?:را\s*)?(?:ببند|ببندید|سیو)$|^سیو\s*سود\s*([0-9]{1,3})\s*%?$/i))){const pct=Number(m[1]||m[2]||m[3]);if(pct===100)return {event:'CLOSE'};if(pct>=1&&pct<=99)return {event:'CLOSE_PCT',value:pct};return null;}
 if((m=raw.match(new RegExp('^(?:(?:MOVE|SET|NEW|CHANGE)\\s+)?(?:SL|STOP(?:\\s*LOSS)?)\\s*(?:TO|AT|@|:|=|-)?\\s*'+PRICE+'$|^(?:حد\\s*ضرر|استاپ)\\s*(?:جدید)?\\s*(?:به|روی|:)?\\s*'+PRICE+'$','i')))){const value=Number(m[1]||m[2]);return value>0?{event:'SL_MOVE',value}:null;}
 return null;
}
export function parseManagement(text){return parseManagementCommand(text)?.event??null;}
