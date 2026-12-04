// Human feedback for Telegram -> MT5 routing: what was recognized, or exactly why not.
const fmt=v=>Number.isFinite(v)?String(+v.toFixed(5)):'?';
const T={
 en:{recognized:'Recognized',entry:'Entry',market:'market',notExecuted:'Signal not executed',managed:'Management',status:'Status',source:'Read from',image:'chart image',caption:'caption',
  hint:{
   STALE_SIGNAL:'Older than your freshness window. Forward signals within the window; old forwards are never executed.',
   ENTRY_RANGE_TOO_WIDE:'Entry zone is wider than 2%. Use a tighter zone or one entry price.',
   INVALID_ENTRY_RANGE:'Entry zone could not be read as two prices (e.g. Entry: 3639 - 3649).',
   AMBIGUOUS_ENTRY:'Both an entry zone and a single entry were found. Keep one.',
   INVALID_PRICE_GEOMETRY:'SL/TP are on the wrong side of the entry. BUY: SL below, TPs above the whole zone; SELL: the reverse.',
   MULTIPLE_ENTRIES_REQUIRES_REVIEW:'More than one entry was found. Send one entry per signal.',
   PENDING_ORDER_REQUIRES_REVIEW:'BUY/SELL LIMIT or STOP orders are not copied automatically.',
   STOP_LOSS_REQUIRED:'Add a stop loss line (SL: price).',
   TP1_REQUIRED:'Add at least one target (TP1: price).',
   DIRECTION_REQUIRED:'Add BUY or SELL.',
   SYMBOL_REQUIRED:'Add the symbol (e.g. XAUUSD or GOLD).',
   CONFLICTING_DIRECTION:'Both BUY and SELL were found.',
   CONFLICTING_SYMBOLS:'More than one symbol was found.',
   IMAGE_UNREADABLE:'The chart image could not be read reliably. Add the signal as a caption or text.',
   IMAGE_CAPTION_MISMATCH:'The caption and the chart image disagree. Nothing was executed.',
   IMAGE_LOW_CONFIDENCE:'The chart levels do not match the caption (side or stated R:R). Nothing was executed; add the levels as text.',
   EDIT_CHANGES_SIDE_OR_SYMBOL:'An edit cannot change side or symbol of an open trade.',
   EDIT_TRADE_NOT_OPEN:'The edited signal has no open trade to update.',
   EDITED_MESSAGE_REQUIRES_REVIEW:'Edited messages update SL/TP only for a trade this bot opened.'
  },
  generic:'Include BUY/SELL, symbol, one entry or entry zone, SL and TP1-TP3.'},
 fa:{recognized:'شناسایی شد',entry:'ورود',market:'قیمت بازار',notExecuted:'سیگنال اجرا نشد',managed:'مدیریت',status:'وضعیت',source:'خوانده‌شده از',image:'تصویر چارت',caption:'کپشن',
  hint:{
   STALE_SIGNAL:'سیگنال از بازهٔ تازگی قدیمی‌تر است. فوروارد قدیمی هرگز اجرا نمی‌شود.',
   ENTRY_RANGE_TOO_WIDE:'محدودهٔ ورود بیش از ۲٪ است. محدودهٔ باریک‌تر یا یک قیمت بفرستید.',
   INVALID_ENTRY_RANGE:'محدودهٔ ورود به‌صورت دو قیمت خوانده نشد (مثلاً ورود: ۳۶۳۹ - ۳۶۴۹).',
   AMBIGUOUS_ENTRY:'هم محدودهٔ ورود و هم یک قیمت ورود پیدا شد. فقط یکی را نگه دارید.',
   INVALID_PRICE_GEOMETRY:'حد ضرر/تارگت‌ها در سمت اشتباه ورود هستند.',
   MULTIPLE_ENTRIES_REQUIRES_REVIEW:'بیش از یک ورود پیدا شد.',
   PENDING_ORDER_REQUIRES_REVIEW:'سفارش‌های LIMIT/STOP خودکار کپی نمی‌شوند.',
   STOP_LOSS_REQUIRED:'خط حد ضرر (SL) را اضافه کنید.',
   TP1_REQUIRED:'حداقل یک تارگت (TP1) اضافه کنید.',
   DIRECTION_REQUIRED:'خرید یا فروش (BUY/SELL) را اضافه کنید.',
   SYMBOL_REQUIRED:'نماد را اضافه کنید (مثلاً XAUUSD یا طلا).',
   IMAGE_UNREADABLE:'تصویر چارت با اطمینان خوانده نشد. سیگنال را به‌صورت متن یا کپشن بفرستید.',
   IMAGE_CAPTION_MISMATCH:'کپشن و تصویر با هم مغایرت دارند. چیزی اجرا نشد.',
   IMAGE_LOW_CONFIDENCE:'سطوح چارت با کپشن (جهت یا نسبت ریسک به ریوارد) جور نیست. چیزی اجرا نشد؛ سطوح را به‌صورت متن بفرستید.',
   EDIT_CHANGES_SIDE_OR_SYMBOL:'ویرایش نمی‌تواند جهت یا نماد معامله باز را تغییر دهد.',
   EDIT_TRADE_NOT_OPEN:'برای این سیگنال ویرایش‌شده معامله بازی وجود ندارد.'
  },
  generic:'خرید/فروش، نماد، یک ورود یا محدودهٔ ورود، حد ضرر و TP1 تا TP3 را بنویسید.'}
};
const lang=code=>String(code||'').toLowerCase().startsWith('fa')?'fa':'en';

export function describeSignal(signal,locale){
 const t=T[lang(locale)],o=signal?.order||{};
 if(signal?.action==='MANAGE'){
  const ev=String(signal.management_event||'');
  const value=signal.management_value!=null?' '+fmt(signal.management_value)+(ev==='CLOSE_PCT'?'%':''):'';
  const levels=ev==='MODIFY'?' · SL '+fmt(o.stop_loss)+' · TP '+(o.take_profits||[]).map(fmt).join(' / '):'';
  return t.managed+': '+ev+value+levels;
 }
 const entry=o.entry_range?fmt(o.entry_range.min)+'–'+fmt(o.entry_range.max):o.reference_price?fmt(o.reference_price):t.market;
 return t.recognized+': '+signal.side+' '+signal.symbol+'\n'+t.entry+' '+entry+' · SL '+fmt(o.stop_loss)+'\nTP '+(o.take_profits||[]).map(fmt).join(' / ');
}
export function rejectionText(reason,locale,detail){
 const t=T[lang(locale)];const code=String(reason||'UNKNOWN');
 const hint=t.hint[code]||T.en.hint[code]||t.generic;
 return t.notExecuted+' · '+code+(detail?' ('+String(detail).slice(0,80)+')':'')+'\n'+hint;
}
export function sourceLine(kind,locale){const t=T[lang(locale)];return kind?t.source+': '+(kind==='image'?t.image:t.caption):'';}
