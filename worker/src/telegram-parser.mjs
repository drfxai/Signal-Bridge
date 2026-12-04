// Deterministic, fail-closed parser for human Telegram trade signals.
// Only explicit, labelled values become prices. Anything ambiguous returns a
// precise reason and is routed to review; it never becomes an order.
import {pipSize,approximateLevels} from './pip-size.mjs';
const POSITIVE=v=>Number.isFinite(v)&&v>0;
const DIGITS={'۰':'0','۱':'1','۲':'2','۳':'3','۴':'4','۵':'5','۶':'6','۷':'7','۸':'8','۹':'9','٠':'0','١':'1','٢':'2','٣':'3','٤':'4','٥':'5','٦':'6','٧':'7','٨':'8','٩':'9'};
const NUM='[-+]?[0-9]+(?:\\.[0-9]+)?';
const UNUM='[0-9]+(?:\\.[0-9]+)?';
const WORD_EDGE='A-Z0-9_\\u0600-\\u06FF';
export const SIGNAL_MAX_AGE_DEFAULT_MS=600_000;
// Maximum entry-zone width relative to its lower edge. Wider zones are not a
// single trade idea and stay in review.
export const ENTRY_RANGE_MAX_WIDTH=0.02;
const MONTHS={JAN:0,FEB:1,MAR:2,APR:3,MAY:4,JUN:5,JUL:6,AUG:7,SEP:8,OCT:9,NOV:10,DEC:11};
// Fixed-offset zones only (minutes east of UTC). Zones with daylight saving are
// deliberately absent: a wrong guess must never make a signal look fresh.
const ZONES={UTC:0,GMT:0,Z:0,DUBAI:240,GST:240,UAE:240,TEHRAN:210,IRST:210,IRAN:210,RIYADH:180,KSA:180,ISTANBUL:180,TRT:180,MOSCOW:180,MSK:180,KARACHI:300,PKT:300};

export function normalizeSignalText(raw){
 return String(raw??'').normalize('NFKC')
  .replace(/[۰-۹٠-٩]/g,c=>DIGITS[c]||c)
  .replace(/\u066B/g,'.')
  .replace(/(\d)[,\u066C](?=\d{3}(?:\D|$))/g,'$1')
  .replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069\u061c]/g,'')
  .replace(/[\u200c\u200d]/g,' ')
  .replace(/[\p{Extended_Pictographic}\uFE0F\u20E3]/gu,' ')
  .replace(/[‐‑‒–—―−﹘﹣－]/g,'-')
  .replace(/[：]/g,':')
  .replace(/[•·●▪︎]/g,' ')
  .replace(/\bS\s*\/\s*L\b/gi,'SL').replace(/\bT\s*\/\s*P\b/gi,'TP')
  .replace(/\r/g,'')
  .trim();
}
function tokenRe(source,flags='i'){return new RegExp('(?:^|[^'+WORD_EDGE+'])(?:'+source+')(?=$|[^'+WORD_EDGE+'])',flags)}
function hasToken(text,source){return tokenRe(source,'i').test(text)}
function valuesAfter(text,labelSource){
 const re=new RegExp('(?:^|[\\s;,|/])(?:'+labelSource+')\\s*(?:[:=@]|-(?=\\s))?\\s*('+NUM+')(?=$|[\\s,;|/])','gim');
 return [...text.matchAll(re)].map(m=>Number(m[1]));
}
function oneField(text,labelSource,{required=false,code='INVALID_FIELD'}={}){
 const values=valuesAfter(text,labelSource);
 if(values.length>1)return {error:'DUPLICATE_'+code};
 if(!values.length)return required?{error:code+'_REQUIRED'}:{value:null};
 if(!POSITIVE(values[0]))return {error:'INVALID_'+code};
 return {value:values[0]};
}
function canonicalSymbols(text){
 const found=new Set();
 const direct=/\b(XAUUSD|XAGUSD|BTCUSD|ETHUSD|US30|NAS100|[A-Z]{3}(?:USD|EUR|JPY|GBP|CHF|AUD|CAD|NZD))\b/g;
 for(const m of text.toUpperCase().matchAll(direct))found.add(m[1]);
 const aliases=[
  ['XAUUSD','GOLD|XAU|طلا|ذهب'],
  ['XAGUSD','SILVER|XAG|نقره|فضة'],
  ['BTCUSD','BTC|BITCOIN|بیت\\s*کوین|بيت\\s*كوين'],
  ['ETHUSD','ETH|ETHEREUM|اتریوم|ايثيريوم']
 ];
 for(const [symbol,source] of aliases)if(hasToken(text,source))found.add(symbol);
 return [...found];
}
const BUY_WORDS='BUY|LONG|خرید|خريد|شراء';
const SELL_WORDS='SELL|SHORT|فروش|بيع';
function directions(text){
 const out=new Set();
 if(hasToken(text,BUY_WORDS))out.add('BUY');
 if(hasToken(text,SELL_WORDS))out.add('SELL');
 return [...out];
}

// "04 Dec 2026, 12:56 Dubai" / "Dubai 04 Dec 2026, 16:34" / "2026-12-04 12:56 UTC".
// Returns the stripped text and, when the zone is a known fixed offset, the time.
export function extractSignalTimestamp(text){
 let time=null,count=0;
 const zoneOf=s=>{const m=String(s||'').trim().toUpperCase().match(/^(?:(UTC|GMT)\s*([+-])\s*(\d{1,2})(?::?(\d{2}))?|([A-Z]{1,8}))$/);if(!m)return null;if(m[1])return (m[2]==='-'?-1:1)*(Number(m[3])*60+Number(m[4]||0));return Object.hasOwn(ZONES,m[5])?ZONES[m[5]]:null;};
 const ZONE='(?:(?:UTC|GMT)[ \\t]*[+-][ \\t]*\\d{1,2}(?::?\\d{2})?|'+Object.keys(ZONES).join('|')+')(?![A-Za-z])';
 const patterns=[
  new RegExp('(?:(?<![A-Za-z])('+ZONE+')[ \\t]+)?(\\d{1,2})[ \\t]+(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)[A-Z]*\\.?[ \\t]+(\\d{4}),?[ \\t]+(?:AT[ \\t]+)?(\\d{1,2}):(\\d{2})(?::\\d{2})?(?:[ \\t]*(AM|PM))?(?:[ \\t]+('+ZONE+'))?','gi'),
  new RegExp('(?:(?<![A-Za-z])('+ZONE+')[ \\t]+)?(\\d{4})-(\\d{2})-(\\d{2})[ T](\\d{1,2}):(\\d{2})(?::\\d{2})?(?:[ \\t]*(AM|PM))?(?:[ \\t]*('+ZONE+'))?','gi')
 ];
 let out=text;
 out=out.replace(patterns[0],(all,z1,d,mon,y,h,mi,ap,z2)=>{count++;let hour=Number(h);if(ap){hour%=12;if(/PM/i.test(ap))hour+=12;}const zone=zoneOf(z2)??zoneOf(z1);if(zone!=null){const t=Date.UTC(Number(y),MONTHS[mon.toUpperCase()],Number(d),hour,Number(mi))-zone*60000;if(Number.isFinite(t))time=time==null?t:Math.max(time,t);}return ' ';});
 out=out.replace(patterns[1],(all,z1,y,mo,d,h,mi,ap,z2)=>{count++;let hour=Number(h);if(ap){hour%=12;if(/PM/i.test(ap))hour+=12;}const zone=zoneOf(z2)??zoneOf(z1);if(zone!=null){const t=Date.UTC(Number(y),Number(mo)-1,Number(d),hour,Number(mi))-zone*60000;if(Number.isFinite(t))time=time==null?t:Math.max(time,t);}return ' ';});
 return {text:out,time,count};
}

const ENTRY_LABEL='ENTRY\\s*(?:ZONE|PRICE|AREA|RANGE)?|BUY\\s*ZONE|SELL\\s*ZONE|ZONE|ورود|نقطه\\s*ورود|ناحیه\\s*ورود|منطقه\\s*ورود|قیمت\\s*ورود|سعر\\s*الدخول|منطقة\\s*الدخول|الدخول|دخول';
const RANGE_SEP='\\s*(?:-|~|\\bTO\\b|تا|الى|إلى|/)\\s*';
function expandShorthand(a,b){
 // "3639-49" means 3639-3649 when the second figure is clearly a suffix.
 if(b>=a||!Number.isInteger(b))return b;
 const ai=String(Math.trunc(a)),bi=String(b);
 if(bi.length>=ai.length)return b;
 const expanded=Number(ai.slice(0,ai.length-bi.length)+bi);
 return expanded>a?expanded:b;
}
function extractEntryRanges(text){
 const ranges=[];
 const capture=(all,a,b)=>{let lo=Number(a),hi=expandShorthand(Number(a),Number(b));if(hi<lo)[lo,hi]=[hi,lo];ranges.push({min:lo,max:hi});return ' ENTRY_RANGE ';};
 let out=text.replace(new RegExp('(?:'+ENTRY_LABEL+')\\s*[:=@]?\\s*('+UNUM+')'+RANGE_SEP+'('+UNUM+')(?![0-9.])','gi'),(all,a,b)=>{const side=all.match(/^(BUY|SELL)/i);capture(all,a,b);return (side?' '+side[1]:'')+' ENTRY_RANGE ';});
 // Unlabelled zone directly after the side: "SELL GOLD 3640-3650", "BUY @ 2300 - 2305".
 out=out.replace(new RegExp('((?:^|[^'+WORD_EDGE+'])(?:'+BUY_WORDS+'|'+SELL_WORDS+'))(\\s+(?:NOW\\s+)?(?:[A-Z]{3,10}|طلا|ذهب)?\\s*(?:NOW\\s*)?(?:@|AT\\s)?\\s*)('+UNUM+')'+RANGE_SEP+'('+UNUM+')(?![0-9.])','gi'),(all,side,mid,a,b)=>{if(/\b(?:LOT|LOTS|SL|TP\d?)\b/i.test(mid))return all;capture(all,a,b);return side+mid+' ENTRY_RANGE ';});
 return {text:out,ranges};
}
function canonicalTargetLabels(text){
 return text
  .replace(/هدف\s*(?:اول)(?=$|[^\u0600-\u06FF])/g,'TP1:').replace(/هدف\s*(?:دوم)(?=$|[^\u0600-\u06FF])/g,'TP2:').replace(/هدف\s*(?:سوم)(?=$|[^\u0600-\u06FF])/g,'TP3:')
  .replace(/الهدف\s*(?:الأول|الاول)/g,'TP1:').replace(/الهدف\s*(?:الثاني)/g,'TP2:').replace(/الهدف\s*(?:الثالث)/g,'TP3:')
  .replace(/(?:الهدف|هدف|تارگت|تی\s*پی)\s*([123])(?![0-9.])(?=\s*[:=@-]|\s+\d)/g,'TP$1:')
  .replace(/(?<![A-Z0-9_])(?:TP|TARGET|T)\s*[-#.]?\s*([123])(?![0-9.])(?:\s*(?:[:=@)]|-))?(?=\s*\d)/gi,'TP$1: ')
  .replace(/TP([123]):\s*:/g,'TP$1:');
}
const LIST_LABEL='TPS?|TARGETS?|TAKE\\s*PROFITS?|اهداف|تارگت\\s*ها|الأهداف|الاهداف';
function expandTargetLists(text){
 let raw=text,error=null;
 const inline=new RegExp('(?:^|\\n)[ \\t]*(?:'+LIST_LABEL+')(?![0-9A-Z])[ \\t]*[:=]?[ \\t]*('+UNUM+'(?:[ \\t]*[,/|-][ \\t]*'+UNUM+'|[ \\t]+'+UNUM+')+)[ \\t]*(?=$|\\n)','i');
 const m=raw.match(inline);
 if(m){const values=m[1].trim().split(/[\s,\/|-]+/).filter(Boolean);if(values.length>3)error='TOO_MANY_TARGETS_REQUIRES_REVIEW';else raw=raw.replace(m[0],'\n'+values.map((v,i)=>'TP'+(i+1)+': '+v).join('\n'));}
 // Label alone on its line followed by one target per line: "Targets:\n1) 3635\n2) 3629".
 const block=new RegExp('(?:^|\\n)[ \\t]*(?:'+LIST_LABEL+')(?![0-9A-Z])[ \\t]*[:=]?[ \\t]*((?:\\n[ \\t]*(?:(?:TP[ \\t]*)?[1-9][ \\t]*[).:-][ \\t]*)?'+UNUM+'[ \\t]*)+)(?=$|\\n)','i');
 const b=!error&&raw.match(block);
 if(b){const values=b[1].split('\n').map(l=>l.trim()).filter(Boolean).map(l=>l.match(new RegExp(UNUM+'$'))[0]);if(values.length>3)error='TOO_MANY_TARGETS_REQUIRES_REVIEW';else raw=raw.replace(b[0],'\n'+values.map((v,i)=>'TP'+(i+1)+': '+v).join('\n'));}
 return {text:raw,error};
}

// SL/TP written as a distance: "sl 30 pips", "SL:30pip", "tp2 60p", "tp 30 points".
// Each distance is swapped for a placeholder number so the label rules above
// (numbering, duplicates, required fields) apply unchanged, then mapped back.
const DIST_BASE=987654300;
const DIST_UNIT='PIPS?|PTS?|POINTS?|P|پیپ|پوینت';
const DIST_EDGE='(?=$|[^'+WORD_EDGE+'])';
const SL_LABEL='SL|STOP\\s*LOSS|STOPLOSS|STOP|حد\\s*ضرر|استاپ\\s*لاس|استاپ|وقف\\s*الخسارة|وقف\\s*خسارة';
const TP_DIST_LABEL='TP[123]?|TAKE\\s*PROFIT|TARGET|هدف|تارگت';
const unitOf=u=>/^(?:PIPS?|P|پیپ)$/i.test(u)?'pips':'points';
function extractDistanceLevels(text){
 const offsets=[];let error=null;
 const slot=(value,unit)=>{const v=Number(value);offsets.push({value:v,unit:unitOf(unit)});return String(DIST_BASE+offsets.length-1);};
 // "TP 30/60/90 pips" or "TPs: 30 60 90 pips": one unit for the whole list.
 let out=text.replace(new RegExp('(?<!['+WORD_EDGE+'])(?:TPS?|TARGETS?|TAKE\\s*PROFITS?)[ \\t]*[:=]?[ \\t]*('+UNUM+'(?:[ \\t]*[,/|][ \\t]*'+UNUM+'|[ \\t]+'+UNUM+')+)[ \\t]*('+DIST_UNIT+')'+DIST_EDGE,'gi'),(all,list,unit)=>{
  const values=list.trim().split(/[\s,\/|]+/).filter(Boolean);
  if(values.length>3){error='TOO_MANY_TARGETS_REQUIRES_REVIEW';return all;}
  return '\n'+values.map((v,i)=>'TP'+(i+1)+': '+slot(v,unit)).join('\n')+'\n';
 });
 out=out.replace(new RegExp('(?<!['+WORD_EDGE+'])('+SL_LABEL+'|'+TP_DIST_LABEL+')(\\s*(?:[:=@]|-(?=\\s))?\\s*)('+UNUM+')\\s*('+DIST_UNIT+')'+DIST_EDGE,'gi'),(all,label,sep,value,unit)=>{const tp=label.match(/^TP([123])$/i);const canonical=new RegExp('^(?:'+SL_LABEL+')$','i').test(label)?'SL':tp?'TP'+tp[1]:'TP';return ' '+canonical+': '+slot(value,unit)+' ';});
 return {text:out,offsets,error};
}
const offsetIndex=v=>Number.isInteger(v)&&v>=DIST_BASE&&v<DIST_BASE+100?v-DIST_BASE:-1;
// A bare SL/TP number far from every other price is a unit mistake ("sl 30" meant
// 30 pips), never a price. Returns the suspicious fields, e.g. ["SL 30"].
export const LEVEL_MAX_DEVIATION=0.5;
function implausibleLevels(levels,entry,pip){
 const known=levels.filter(l=>POSITIVE(l.value));
 if(entry!=null)return known.filter(l=>Math.abs(l.value-entry)/entry>LEVEL_MAX_DEVIATION);
 if(known.length<2)return [];
 const near=(a,b)=>Math.max(a,b)/Math.min(a,b)<=1+LEVEL_MAX_DEVIATION;
 const counts=known.map(l=>known.filter(o=>o!==l&&near(o.value,l.value)).length);
 if(counts.every(c=>c===known.length-1))return [];
 const least=Math.min(...counts),odd=known.filter((l,i)=>counts[i]===least);
 // Even split ("sl 30 tp 3761"): blame the whole numbers that read as a sane pip distance.
 if(odd.length===known.length){
  const others=l=>known.filter(o=>o!==l).map(o=>o.value);
  const asPips=odd.filter(l=>Number.isInteger(l.value)&&others(l).every(v=>l.value*pip<v*LEVEL_MAX_DEVIATION));
  if(asPips.length&&asPips.length<odd.length)return asPips;
 }
 return odd;
}
const fmtLevel=v=>String(+v.toFixed(5));

export function parseTelegramTrade(text,nowMs=Date.now(),options={}){
 let raw=normalizeSignalText(text).replace(/[,;|](?=[A-Za-z])/g,' ' );
 if(!raw||raw.length>4096)return {ok:false,reason:'EMPTY_OR_TOO_LONG'};
 if(/\b(?:BUY|SELL)[ \t]+(?:LIMIT|STOP)\b/i.test(raw))return {ok:false,reason:'PENDING_ORDER_REQUIRES_REVIEW'};
 const stamp=extractSignalTimestamp(raw);raw=stamp.text;
 // "market", "@ market", "cmp", "mkt" all mean a market entry, written like "now".
 raw=raw.replace(/(?<![A-Z0-9_])(?:@\s*|AT\s+)?(?:CMP|MKT|MARKET(?:\s+PRICE)?|NOW)(?![A-Z0-9_])/gi,' NOW ');
 const maxAge=Number.isFinite(options.maxAgeMs)&&options.maxAgeMs>0?options.maxAgeMs:SIGNAL_MAX_AGE_DEFAULT_MS;
 // Minute precision in the stamp, so allow one extra minute.
 if(stamp.time!=null&&nowMs-stamp.time>maxAge+60_000)return {ok:false,reason:'STALE_SIGNAL'};
 if(/(?<![A-Z])MORE\s+(?:BUY|SELL)\b/i.test(raw))return {ok:false,reason:'MULTIPLE_ENTRIES_REQUIRES_REVIEW'};
 const zone=extractEntryRanges(raw);raw=zone.text;
 if(zone.ranges.length>1&&!zone.ranges.every(r=>r.min===zone.ranges[0].min&&r.max===zone.ranges[0].max))return {ok:false,reason:'MULTIPLE_ENTRIES_REQUIRES_REVIEW'};
 const range=zone.ranges[0]||null;
 if(range){
  if(!POSITIVE(range.min)||!POSITIVE(range.max)||range.min===range.max)return {ok:false,reason:'INVALID_ENTRY_RANGE'};
  if((range.max-range.min)/range.min>ENTRY_RANGE_MAX_WIDTH)return {ok:false,reason:'ENTRY_RANGE_TOO_WIDE'};
 }
 if(!/(?:^|\s)(?:LOT|LOTS|VOLUME|لات|حجم)(?=$|[\s:=])/i.test(raw)&&Number.isFinite(options.defaultLots)&&options.defaultLots>0)raw+='\nLOT: '+options.defaultLots;
 raw=canonicalTargetLabels(raw);
 const distances=extractDistanceLevels(raw);if(distances.error)return {ok:false,reason:distances.error};raw=distances.text;
 const lists=expandTargetLists(raw);if(lists.error)return {ok:false,reason:lists.error};raw=lists.text;
 const plainTargets=[...raw.matchAll(/(?:^|[^A-Z0-9])(?:TP|TARGET|هدف)(?![0-9A-Z])\s*[:=@]?\s*([0-9]+(?:\.[0-9]+)?)/gi)];
 if(plainTargets.length){if(plainTargets.length>3)return {ok:false,reason:'TOO_MANY_TARGETS_REQUIRES_REVIEW'};if(/\bTP\s*[123]\s*[:=]/i.test(raw))return {ok:false,reason:'MIXED_TARGET_LABELS_REQUIRES_REVIEW'};let n=0;raw=raw.replace(/(^|[^A-Z0-9])(?:TP|TARGET|هدف)(?![0-9A-Z])\s*[:=@]?\s*(?=[0-9])/gi,(all,pre)=>pre+'TP'+(++n)+': ');}
 raw=raw.replace(/\b(BUY|SELL|LONG|SHORT)\s+(?:(?:GOLD|XAUUSD|XAU|SILVER|XAGUSD|BTCUSD|BTC|ETHUSD|ETH|US30|NAS100|[A-Z]{3}(?:USD|EUR|JPY|GBP|CHF|AUD|CAD|NZD))\s+)?(?:NOW\s*)?(?:@|AT\s)?\s*(\d+(?:\.\d+)?)(?![0-9.]|\s*(?:LOT|LOTS)\b)/gi,(all,side,price)=>side+' ENTRY: '+price);

 const dirs=directions(raw);
 if(dirs.length!==1)return {ok:false,reason:dirs.length>1?'CONFLICTING_DIRECTION':'DIRECTION_REQUIRED'};

 const symbols=canonicalSymbols(raw);
 if(symbols.length!==1)return {ok:false,reason:symbols.length>1?'CONFLICTING_SYMBOLS':'SYMBOL_REQUIRED'};
 const symbol=symbols[0];

 const volume=oneField(raw,'LOT\\s*SIZE|LOTS|LOT|VOLUME|لات|حجم',{required:true,code:'LOT'});
 if(volume.error)return {ok:false,reason:volume.error};
 if(volume.value>100)return {ok:false,reason:'INVALID_LOT'};

 const sl=oneField(raw,'SL|STOP\\s*LOSS|STOPLOSS|STOP|حد\\s*ضرر|استاپ\\s*لاس|استاپ|وقف\\s*الخسارة|وقف\\s*خسارة',{required:true,code:'STOP_LOSS'});
 if(sl.error)return {ok:false,reason:sl.error};

 const tp1=oneField(raw,'TP\\s*1|TP1|TARGET\\s*1|TARGET1|هدف\\s*1|الهدف\\s*1',{required:true,code:'TP1'});
 if(tp1.error)return {ok:false,reason:tp1.error};
 const tp2=oneField(raw,'TP\\s*2|TP2|TARGET\\s*2|TARGET2|هدف\\s*2|الهدف\\s*2',{code:'TP2'});
 if(tp2.error)return {ok:false,reason:tp2.error};
 const tp3=oneField(raw,'TP\\s*3|TP3|TARGET\\s*3|TARGET3|هدف\\s*3|الهدف\\s*3',{code:'TP3'});
 if(tp3.error)return {ok:false,reason:tp3.error};
 if(tp3.value!=null&&tp2.value==null)return {ok:false,reason:'TP_SEQUENCE_GAP'};

 const side=dirs[0],buy=side==='BUY';
 // Map placeholders back: a level is either an absolute price or a distance offset.
 const pip=pipSize(symbol,options.pipSizes);
 const offsetOf=v=>{const i=offsetIndex(v);if(i<0)return null;const o=distances.offsets[i];if(!o||!POSITIVE(o.value))return {invalid:true};return o.unit==='pips'?{value:o.value,unit:'pips',pip,price:+(o.value*pip).toFixed(10)}:{value:o.value,unit:'points'};};
 const slOffset=offsetOf(sl.value);
 if(slOffset?.invalid)return {ok:false,reason:'INVALID_STOP_LOSS'};
 const rawTps=[tp1.value,tp2.value,tp3.value].filter(v=>v!=null);
 const tpOffsets=rawTps.map(offsetOf);
 if(tpOffsets.some(o=>o?.invalid))return {ok:false,reason:'INVALID_TP1'};
 const stopLoss=slOffset?null:sl.value;
 const tps=rawTps.map((v,i)=>tpOffsets[i]?null:v);
 const absTps=tps.filter(v=>v!=null);
 if(new Set(absTps).size!==absTps.length)return {ok:false,reason:'DUPLICATE_TAKE_PROFIT_PRICE'};
 for(const unit of ['pips','points']){const d=tpOffsets.filter(o=>o?.unit===unit).map(o=>o.value);if(new Set(d).size!==d.length)return {ok:false,reason:'DUPLICATE_TAKE_PROFIT_PRICE'};if(d.some((v,i)=>i>0&&v<=d[i-1]))return {ok:false,reason:'INVALID_TARGET_ORDER'};}
 if(absTps.some((v,i)=>i>0&&(buy?v<=absTps[i-1]:v>=absTps[i-1])))return {ok:false,reason:'INVALID_TARGET_ORDER'};

 const entry=oneField(raw.replace(/@\s*(\d+(?:\.\d+)?)/g,' ENTRY: $1'),'ENTRY\\s*PRICE|ENTRY|PRICE|قیمت\\s*ورود|ورود|سعر\\s*الدخول',{code:'REFERENCE_PRICE'});
 if(entry.error)return {ok:false,reason:entry.error};
 if(offsetIndex(entry.value)>=0)return {ok:false,reason:'INVALID_REFERENCE_PRICE'};
 if(range&&entry.value!=null)return {ok:false,reason:'AMBIGUOUS_ENTRY'};

 const hasOffsets=!!slOffset||tpOffsets.some(Boolean);
 const order={type:'MARKET',volume:{mode:'FIXED_LOTS',value:volume.value},stop_loss:stopLoss,take_profits:tps,...(entry.value!=null?{reference_price:entry.value}:{}),...(range?{entry_range:{min:range.min,max:range.max}}:{}),
  ...(slOffset?{stop_loss_distance:slOffset}:{}),...(tpOffsets.some(Boolean)?{take_profit_distances:tpOffsets}:{})};

 // Unit safety: a bare number that cannot be a price for this signal is refused.
 const levelList=[{label:'SL',value:stopLoss},...tps.map((v,i)=>({label:'TP'+(tps.length>1?i+1:''),value:v}))];
 const midEntry=range?(range.min+range.max)/2:entry.value;
 const odd=implausibleLevels(levelList,midEntry,pip);
 if(odd.length)return {ok:false,reason:'LEVEL_LOOKS_LIKE_PIPS',detail:odd.map(l=>l.label+' '+fmtLevel(l.value)).join(', ')};

 // Geometry: BUY needs SL below and every TP above the whole entry; SELL mirrors it.
 // A pip offset is measured from the fill, so against a zone it must clear the whole zone.
 const low=range?range.min:entry.value,high=range?range.max:entry.value;
 if(low!=null){
  if(stopLoss!=null&&(buy?stopLoss>=low:stopLoss<=high))return {ok:false,reason:'INVALID_PRICE_GEOMETRY'};
  if(absTps.some(x=>buy?x<=high:x>=low))return {ok:false,reason:'INVALID_PRICE_GEOMETRY'};
  const width=high-low,offs=[slOffset,...tpOffsets].filter(o=>o?.unit==='pips');
  if(offs.some(o=>o.price<=width))return {ok:false,reason:'INVALID_PRICE_GEOMETRY'};
  if(offs.some(o=>o.price/midEntry>LEVEL_MAX_DEVIATION))return {ok:false,reason:'DISTANCE_TOO_LARGE'};
  if(hasOffsets){
   const approx=approximateLevels(side,order).take_profits;
   const known=approx.filter(v=>v!=null);
   if(new Set(known).size!==known.length)return {ok:false,reason:'DUPLICATE_TAKE_PROFIT_PRICE'};
   if(known.some((v,i)=>i>0&&(buy?v<=known[i-1]:v>=known[i-1])))return {ok:false,reason:'INVALID_TARGET_ORDER'};
  }
 }

 return {ok:true,signal:{
  action:'OPEN',side:dirs[0],symbol,
  order,
  occurred_at:new Date(nowMs).toISOString(),
  expires_at:new Date(nowMs+60_000).toISOString()
 },...(stamp.time!=null?{signal_time:new Date(stamp.time).toISOString()}:{})};
}
