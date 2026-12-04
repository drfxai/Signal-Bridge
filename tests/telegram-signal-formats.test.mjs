import test from 'node:test';
import assert from 'node:assert/strict';
import {parseSignalMessage,parseManagementCommand} from '../worker/src/signal-adapters.mjs';
import {parseTelegramTrade,extractSignalTimestamp} from '../worker/src/telegram-parser.mjs';
import {validateTradingView} from '../worker/src/validate.mjs';

// Fixed clock: 2026-12-04 08:58 UTC = 12:58 Dubai.
const NOW=Date.UTC(2026,11,4,8,58);
const LOTS={defaultLots:0.01};

// Real failing layouts from production (now accepted) plus the common variants.
const OK=[
 ['DrFX emoji SELL with entry zone, pipe TPs and Dubai timestamp',
  '🤖 DrFXAi Signal\n🥇 XAUUSD — SELL\n📍 Entry: 3639 – 3649\n🎯 TP1: 3635 | TP2: 3629 | TP3: 3609\n🛑 SL: 3654\n🕐 04 Dec 2026, 12:56 Dubai',
  {side:'SELL',symbol:'XAUUSD',sl:3654,tps:[3635,3629,3609],range:{min:3639,max:3649}}],
 ['DrFX chart caption BUY',
  '🤖 DrFXAi Signal\n🥇 XAUUSD — BUY\n📍 Entry: 3635 – 3645\n🎯 TP1: 3649 | TP2: 3655 | TP3: 3675\n🛑 SL: 3630\n🕐 04 Dec 2026, 12:55 Dubai',
  {side:'BUY',symbol:'XAUUSD',sl:3630,tps:[3649,3655,3675],range:{min:3635,max:3645}}],
 ['chart image transcription with thousands separators and header timestamp',
  'XAUUSD • BUY • M3 • Dubai 04 Dec 2026, 12:50\nEntry 3,635.00 – 3,645.00\nTP1 3,649.00\nTP2 3,655.00\nTP3 3,675.00\nSL 3,630.00',
  {side:'BUY',symbol:'XAUUSD',sl:3630,tps:[3649,3655,3675],range:{min:3635,max:3645}}],
 ['unlabelled zone after side and symbol','SELL GOLD 3640-3650\nSL 3660\nTP 3630\nTP 3620',
  {side:'SELL',symbol:'XAUUSD',sl:3660,tps:[3630,3620],range:{min:3640,max:3650}}],
 ['zone written high-to-low and with "to"','XAUUSD BUY zone 3645 to 3635 SL 3625 TP1 3655',
  {side:'BUY',symbol:'XAUUSD',sl:3625,tps:[3655],range:{min:3635,max:3645}}],
 ['shorthand zone 3639-49','XAUUSD SELL Entry 3639-49 SL 3654 TP1 3635',
  {side:'SELL',symbol:'XAUUSD',sl:3654,tps:[3635],range:{min:3639,max:3649}}],
 ['Buy now @ price with slash targets','Buy now @ 2300 XAUUSD\nSL: 2290\nTP: 2310 / 2320 / 2330',
  {side:'BUY',symbol:'XAUUSD',sl:2290,tps:[2310,2320,2330],ref:2300}],
 ['target list lines','GOLD BUY\nSL 2290\nTargets:\n1) 2310\n2) 2320\n3) 2330',
  {side:'BUY',symbol:'XAUUSD',sl:2290,tps:[2310,2320,2330]}],
 ['comma separated target list','GOLD SELL\nStop: 2330\nTargets: 2300, 2290, 2280',
  {side:'SELL',symbol:'XAUUSD',sl:2330,tps:[2300,2290,2280]}],
 ['TP labels with spaces and dashes','XAUUSD BUY\nSL 2290\nTP 1 - 2310\nTP-2 2320\nTP#3: 2330',
  {side:'BUY',symbol:'XAUUSD',sl:2290,tps:[2310,2320,2330]}],
 ['S/L and T/P slashes','GOLD BUY S/L 2290 T/P 2310',{side:'BUY',symbol:'XAUUSD',sl:2290,tps:[2310]}],
 ['Persian labels, digits and zone','خرید طلا\nورود: ۲۳۰۰ - ۲۳۰۵\nحد ضرر: ۲۲۹۰\nهدف اول: ۲۳۱۰\nهدف دوم: ۲۳۲۰',
  {side:'BUY',symbol:'XAUUSD',sl:2290,tps:[2310,2320],range:{min:2300,max:2305}}],
 ['Persian RTL marks and استاپ','\u200fفروش طلا\u200f\nاستاپ: ۲۳۳۰\nهدف 1: ۲۳۰۰',{side:'SELL',symbol:'XAUUSD',sl:2330,tps:[2300]}],
 ['Arabic labels and digits','ذهب بيع\nسعر الدخول ٢٣١٠\nوقف الخسارة ٢٣٣٠\nالهدف الأول ٢٣٠٠\nالهدف الثاني ٢٢٩٠',
  {side:'SELL',symbol:'XAUUSD',sl:2330,tps:[2300,2290],ref:2310}],
 ['legacy emoji repeated TP','GOLD SELL 3916.5\n💰 TP : 3912.5 💰 TP : 3906.5 💰 TP : 3886.5\n⚠️ SL : 3931',
  {side:'SELL',symbol:'XAUUSD',sl:3931,tps:[3912.5,3906.5,3886.5],ref:3916.5}],
 ['ISO timestamp line is never read as a price','XAUUSD BUY\n2026-12-04 08:55 UTC\nSL 2290\nTP1 2310',{side:'BUY',symbol:'XAUUSD',sl:2290,tps:[2310]}],
 ['keycap emoji labels','XAUUSD SELL\nSL 2330\nTP1️⃣ 2300\nTP2️⃣ 2290',{side:'SELL',symbol:'XAUUSD',sl:2330,tps:[2300,2290]}]
];
for(const [name,text,want] of OK)test('format ok: '+name,()=>{
 const r=parseSignalMessage(text,NOW,LOTS);
 assert.equal(r.ok,true,JSON.stringify(r));
 const o=r.signal.order;
 assert.equal(r.signal.side,want.side);assert.equal(r.signal.symbol,want.symbol);
 assert.equal(o.stop_loss,want.sl);assert.deepEqual(o.take_profits,want.tps);
 assert.deepEqual(o.entry_range,want.range);assert.equal(o.reference_price,want.ref);
 assert.equal(o.type,'MARKET');assert.equal(o.volume.value,0.01);
});

const REVIEW=[
 ['zone geometry: SL inside the zone','XAUUSD BUY Entry 3635-3645 SL 3640 TP1 3650','INVALID_PRICE_GEOMETRY'],
 ['zone geometry: TP inside the zone','XAUUSD SELL Entry 3639-3649 SL 3654 TP1 3645','INVALID_PRICE_GEOMETRY'],
 ['zone too wide','XAUUSD BUY Entry 3000-3700 SL 2990 TP1 3710','ENTRY_RANGE_TOO_WIDE'],
 ['zone plus a separate single entry','XAUUSD BUY Entry 3635-3645 @ 3640 SL 3630 TP1 3650','AMBIGUOUS_ENTRY'],
 ['two different zones','XAUUSD BUY Entry 3635-3645\nZone 3600-3610 SL 3590 TP1 3650','MULTIPLE_ENTRIES_REQUIRES_REVIEW'],
 ['stale by its own timestamp','🥇 XAUUSD — SELL\nEntry: 3639 – 3649\nTP1: 3635\nSL: 3654\n🕐 04 Dec 2026, 12:30 Dubai','STALE_SIGNAL'],
 ['pending order wording','BUY LIMIT GOLD 2300 SL 2290 TP1 2310','PENDING_ORDER_REQUIRES_REVIEW'],
 ['four targets','GOLD BUY SL 2290\nTP: 2310 2320 2330 2340','TOO_MANY_TARGETS_REQUIRES_REVIEW'],
 ['no stop','XAUUSD BUY Entry 3635-3645 TP1 3650','STOP_LOSS_REQUIRED'],
 ['no target','XAUUSD SELL Entry 3639-3649 SL 3654','TP1_REQUIRED'],
 ['no side','XAUUSD Entry 3639-3649 SL 3654 TP1 3635','DIRECTION_REQUIRED'],
 ['both sides','XAUUSD BUY SELL SL 2290 TP1 2310','CONFLICTING_DIRECTION']
];
for(const [name,text,reason] of REVIEW)test('format review: '+name,()=>{
 const r=parseSignalMessage(text,NOW,LOTS);
 assert.equal(r.ok,false);assert.equal(r.reason,reason);
});

test('a signal timestamp only tightens freshness and never becomes a price',()=>{
 const t=extractSignalTimestamp('🕐 04 Dec 2026, 12:56 Dubai');assert.equal(t.time,Date.UTC(2026,11,4,8,56));assert.doesNotMatch(t.text,/\d/);
 assert.equal(extractSignalTimestamp('04 Dec 2026, 12:56 London').time,null,'daylight-saving zones are not guessed');
 // A per-member window is honoured: 30 minutes old is fine with a 40-minute window.
 const old='XAUUSD SELL Entry 3639-3649 SL 3654 TP1 3635\n04 Dec 2026, 12:28 Dubai';
 assert.equal(parseTelegramTrade(old,NOW,{...LOTS,maxAgeMs:600_000}).reason,'STALE_SIGNAL');
 assert.equal(parseTelegramTrade(old,NOW,{...LOTS,maxAgeMs:2_400_000}).ok,true);
 assert.equal(parseTelegramTrade('XAUUSD BUY SL 2290 TP1 2310\nGMT+4 04 Dec 2026, 12:57',NOW,LOTS).signal_time,new Date(Date.UTC(2026,11,4,8,57)).toISOString());
});

test('signal contract validates entry_range against both edges',()=>{
 const base={schema_version:'1.0',external_signal_id:'zone-1',source_type:'tradingview',action:'OPEN',side:'SELL',symbol:'XAUUSD',order:{type:'MARKET',volume:{mode:'FIXED_LOTS',value:0.01},stop_loss:3654,take_profits:[3635,3629],entry_range:{min:3639,max:3649}},occurred_at:new Date(NOW).toISOString(),expires_at:new Date(NOW+60000).toISOString()};
 assert.deepEqual(validateTradingView(base,NOW).order.entry_range,{min:3639,max:3649});
 const bad=(patch)=>{try{validateTradingView({...base,order:{...base.order,...patch}},NOW);return null}catch(e){return e.code}};
 assert.equal(bad({entry_range:{min:3649,max:3639}}),'INVALID_ENTRY_RANGE');
 assert.equal(bad({entry_range:{min:3639,max:3649,extra:1}}),'INVALID_ENTRY_RANGE');
 assert.equal(bad({stop_loss:3645}),'INVALID_PRICE_GEOMETRY');
 assert.equal(bad({take_profits:[3640]}),'INVALID_PRICE_GEOMETRY');
 assert.equal(bad({entry_range:{min:3000,max:3649}}),'ENTRY_RANGE_TOO_WIDE');
 assert.equal(bad({reference_price:3644}),'AMBIGUOUS_ENTRY');
});

const MANAGE=[
 ['TP1 hit',{event:'TP1'}],['TP 2 reached',{event:'TP2'}],['TP3 ✅',{event:'TP3'}],['هدف ۱ خورد',{event:'TP1'}],
 ['SL hit',{event:'SL'}],['close all',{event:'CLOSE'}],['Close 100%',{event:'CLOSE'}],['ببند',{event:'CLOSE'}],
 ['move SL to BE',{event:'BE'}],['SL to entry',{event:'BE'}],['risk free',{event:'BE'}],['ریسک فری',{event:'BE'}],['breakeven',{event:'BE'}],
 ['close half',{event:'CLOSE_PCT',value:50}],['close 50%',{event:'CLOSE_PCT',value:50}],['Close 30%',{event:'CLOSE_PCT',value:30}],['نصف حجم را ببند',{event:'CLOSE_PCT',value:50}],
 ['SL to 3650',{event:'SL_MOVE',value:3650}],['move SL to 3,650.5',{event:'SL_MOVE',value:3650.5}],['حد ضرر به ۳۶۵۰',{event:'SL_MOVE',value:3650}],
 ['close all accounts now',null],['I will close half tomorrow',null],['close 0%',null],['close 250%',null]
];
for(const [text,want] of MANAGE)test('management: '+text,()=>assert.deepEqual(parseManagementCommand(text),want));
