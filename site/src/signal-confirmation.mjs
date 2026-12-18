import {approximateLevels,levelText} from '../../worker/src/pip-size.mjs';
// Manual confirmation for Telegram signals whose caption and chart image disagree,
// or that were read only from a chart image (always confirmed; flagged when unreliable). Nothing here executes a trade:
// it builds the warning, the inline keyboard and the plausibility checks.
export const CONFIRM_WINDOW_DEFAULT_SECONDS=300;
export const CONFIRM_WINDOW_MIN_SECONDS=60;
export const CONFIRM_WINDOW_MAX_SECONDS=1800;
export const RR_TOLERANCE=0.15;
const CALLBACK=/^sbc:(y|n):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;

export function confirmWindowSeconds(env){
 const n=Number(env?.TELEGRAM_SIGNAL_CONFIRM_SECONDS);
 if(!Number.isInteger(n)||n<=0)return CONFIRM_WINDOW_DEFAULT_SECONDS;
 return Math.min(CONFIRM_WINDOW_MAX_SECONDS,Math.max(CONFIRM_WINDOW_MIN_SECONDS,n));
}
// NULL or 1 means on (the default); only an explicit 0 turns the confirmation off.
export const mismatchConfirmEnabled=row=>Number(row?.image_mismatch_confirm??1)!==0;

export function confirmCallbackData(action,id){return 'sbc:'+(action==='confirm'?'y':'n')+':'+id;}
export function parseConfirmCallback(data){const m=CALLBACK.exec(String(data||''));return m?{action:m[1]==='y'?'confirm':'reject',id:m[2]}:null;}

// "1:3RR", "1:2.5 RR", "RR 1:3", "R:R 1/3", "risk reward 1:3". Only an explicit
// R:R label counts, so times such as 1:30 are never read as a ratio.
export function statedRiskReward(text){
 const s=String(text||'');
 const m=/(?:^|[^0-9.])1\s*[:/]\s*([0-9]{1,2}(?:\.[0-9]{1,2})?)\s*(?:R\s*[:/]?\s*R)(?![A-Z])/i.exec(s)||
  /(?:^|[^A-Z])(?:R\s*[:/]?\s*R|RISK\s*[-/ ]?\s*(?:TO\s*)?REWARD)\s*[:=]?\s*1\s*[:/]\s*([0-9]{1,2}(?:\.[0-9]{1,2})?)(?![0-9])/i.exec(s);
 const n=m?Number(m[1]):NaN;
 return Number.isFinite(n)&&n>0&&n<=20?n:null;
}
// Side named in a caption that has no full signal ("BUY #XAUUSD NOW 1:3RR").
export function captionSide(text){
 const s=String(text||'');
 const buy=/(?:^|[^A-Z])(?:BUY|LONG)(?![A-Z])|خرید/i.test(s),sell=/(?:^|[^A-Z])(?:SELL|SHORT)(?![A-Z])|فروش/i.test(s);
 return buy===sell?null:buy?'BUY':'SELL';
}
const entryOf=o=>o?.entry_range?(o.entry_range.min+o.entry_range.max)/2:Number.isFinite(o?.reference_price)?o.reference_price:null;

// Reward to the furthest target over the risk to the stop, compared with the
// ratio the caption states. Returns null when there is nothing to compare.
export function riskRewardCheck(signal,stated,tolerance=RR_TOLERANCE){
 // Pip offsets count from the stated entry; a level only the EA can place (points) is skipped.
 const o=signal?.order||{},entry=entryOf(o),levels=approximateLevels(signal?.side,o),sl=levels.stop_loss,tps=levels.take_profits.filter(v=>v!=null);
 if(!stated||entry==null||!Number.isFinite(sl)||!tps.length)return null;
 const risk=Math.abs(entry-sl),reward=Math.max(...tps.map(tp=>Math.abs(tp-entry)));
 if(!(risk>0))return {ok:false,stated,actual:null,deviation:null};
 const actual=reward/risk,deviation=Math.abs(actual-stated)/stated;
 return {ok:deviation<=tolerance,stated,actual:+actual.toFixed(2),deviation:+deviation.toFixed(3)};
}

const fmt=v=>Number.isFinite(v)?String(+v.toFixed(5)):'?';
const entryText=(o,market)=>o?.entry_range?fmt(o.entry_range.min)+'–'+fmt(o.entry_range.max):Number.isFinite(o?.reference_price)?fmt(o.reference_price):market;
// Field-by-field view of a disagreement, for the warning message.
export function signalFieldDifferences(caption,image,market='market'){
 const a=caption?.order||{},b=image?.order||{},out=[];
 if(caption?.side!==image?.side)out.push({field:'Side',caption:caption?.side||'?',image:image?.side||'?'});
 if(caption?.symbol!==image?.symbol)out.push({field:'Symbol',caption:caption?.symbol||'?',image:image?.symbol||'?'});
 const ea=entryText(a,null),eb=entryText(b,null);
 if(ea&&eb&&ea!==eb)out.push({field:'Entry',caption:ea,image:eb});
 const sa=levelText(a.stop_loss,a.stop_loss_distance),sb=levelText(b.stop_loss,b.stop_loss_distance);
 if(sa!==sb)out.push({field:'SL',caption:sa,image:sb});
 const tpText=o=>(o.take_profits||[]).map((v,i)=>levelText(v,(o.take_profit_distances||[])[i])).join(' / ');
 const ta=tpText(a),tb=tpText(b);
 if(ta!==tb)out.push({field:'TP',caption:ta||'?',image:tb||'?'});
 return out;
}

const T={
 en:{title:'⚠️ Check this signal before it opens',mismatch:'The caption and the chart image disagree:',caption:'caption',image:'image',
  useCaption:'If you confirm, the CAPTION values are used:',lowConfidence:'The chart reading looks unreliable:',imageOnly:'This signal was read only from the chart image (no text signal). Check every value.',useImage:'If you confirm, these values read from the chart are used:',
  rr:(s,a)=>'Caption states R:R 1:'+fmt(s)+', chart levels give 1:'+(a==null?'?':fmt(a)),side:(c,i)=>'Caption says '+c+', chart reads '+i,
  window:m=>'Nothing opens unless you confirm within '+m+' min. The EA still checks the live price.',confirm:'✅ Confirm & open',reject:'❌ Reject',
  confirmed:'✅ Confirmed',rejected:'❌ Rejected · not opened',expired:'⌛ Expired · not opened',notOwner:'Only the account that received this signal can answer it.',
  already:'Already answered',routeOff:'Telegram → MT5 is off for this account · not opened',unknown:'This confirmation is no longer available.',status:'Status'},
 fa:{title:'⚠️ این سیگنال را قبل از باز شدن بررسی کنید',mismatch:'کپشن و تصویر چارت با هم مغایرت دارند:',caption:'کپشن',image:'تصویر',
  useCaption:'در صورت تأیید، مقادیر کپشن استفاده می‌شود:',lowConfidence:'خوانش چارت قابل‌اعتماد به نظر نمی‌رسد:',imageOnly:'این سیگنال فقط از روی تصویر چارت خوانده شده (بدون متن سیگنال). همهٔ مقادیر را بررسی کنید.',useImage:'در صورت تأیید، این مقادیر خوانده‌شده از چارت استفاده می‌شود:',
  rr:(s,a)=>'نسبت ریسک به ریوارد کپشن ۱:'+fmt(s)+'، سطوح چارت ۱:'+(a==null?'?':fmt(a)),side:(c,i)=>'کپشن '+c+'، چارت '+i,
  window:m=>'تا '+m+' دقیقه تأیید نکنید، چیزی باز نمی‌شود. اکسپرت همچنان قیمت زنده را بررسی می‌کند.',confirm:'✅ تأیید و باز کردن',reject:'❌ رد',
  confirmed:'✅ تأیید شد',rejected:'❌ رد شد · باز نشد',expired:'⌛ منقضی شد · باز نشد',notOwner:'فقط حسابی که این سیگنال را دریافت کرده می‌تواند پاسخ دهد.',
  already:'قبلاً پاسخ داده شده',routeOff:'تلگرام → MT5 برای این حساب خاموش است · باز نشد',unknown:'این تأیید دیگر در دسترس نیست.',status:'وضعیت'}
};
export const confirmStrings=code=>T[String(code||'').toLowerCase().startsWith('fa')?'fa':'en'];

// kind: 'mismatch' (caption used), 'image_only' or 'low_confidence' (image values used).
export function confirmationMessage({kind,lang,differences=[],issues=[],summary,windowSeconds}){
 const t=confirmStrings(lang),lines=[t.title];
 if(kind==='mismatch'){
  lines.push(t.mismatch,...differences.map(d=>'• '+d.field+': '+t.caption+' '+d.caption+' · '+t.image+' '+d.image),'',t.useCaption);
 }else if(kind==='image_only'){
  lines.push(t.imageOnly,'',t.useImage);
 }else{
  lines.push(t.lowConfidence,...issues.map(i=>'• '+(i.type==='rr'?t.rr(i.stated,i.actual):t.side(i.caption,i.image))),'',t.useImage);
 }
 lines.push(summary,'',t.window(Math.round(windowSeconds/60)));
 return lines.join('\n');
}
export function confirmationKeyboard(id,lang){
 const t=confirmStrings(lang);
 return {inline_keyboard:[[{text:t.confirm,callback_data:confirmCallbackData('confirm',id)},{text:t.reject,callback_data:confirmCallbackData('reject',id)}]]};
}
