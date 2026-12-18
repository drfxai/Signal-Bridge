import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,readdirSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {routeTelegramSignal,signalConfirmationCallback} from '../site/src/signal-routing.mjs';
import {statedRiskReward,riskRewardCheck,captionSide,parseConfirmCallback,confirmWindowSeconds,signalFieldDifferences} from '../site/src/signal-confirmation.mjs';
import {memberControls} from '../site/src/member-controls.mjs';
import {DEFAULT_POLICY} from '../worker/src/member-policy.mjs';
import {parseSignalMessage} from '../worker/src/signal-adapters.mjs';

const digest=s=>createHash('sha256').update(s).digest('hex');
const OWNER=777,OTHER=888,CHANNEL=-100555;
const PNG=new Uint8Array([137,80,78,71,13,10,26,10,1,2,3,4]);
const PHOTO=[{file_id:'p',width:800,height:600,file_size:5000}];

// Case A: complete caption, chart labels a different trade.
const CASE_A_CAPTION='BUY XAUUSD NOW\nEntry: 3731\nSL: 3720\nTP1: 3739\nTP2: 3742\nTP3: 3745';
const CASE_A_CHART='XAUUSD BUY\nEntry 3,635\nSL 3,625\nTP1 3,645\nTP2 3,650\nTP3 3,660';
// Case B: caption names side and R:R only; the chart is a long-position box.
const CASE_B_CAPTION='BUY #XAUUSD NOW 1:3RR APPLY RISK MANAGEMENT';
const CASE_B_ROUNDED='XAUUSD BUY\nEntry 3740\nSL 3700\nTP 3800';
const CASE_B_EXACT='XAUUSD BUY\nEntry 3,735.40\nSL 3,712.10\nTP 3,808.55';

function fixture({ai,settings={},chat=OWNER,env:extra={}}={}){
 const db=new DatabaseSync(':memory:');
 for(const dir of ['worker/migrations','site/migrations'])for(const name of readdirSync(dir).sort())db.exec(readFileSync(dir+'/'+name,'utf8'));
 const exec=(sql,...args)=>db.prepare(sql).run(...args);
 exec("INSERT INTO site_users (id,email,telegram_id) VALUES ('usr_a','a@example.test',?)",String(OWNER));
 exec("INSERT INTO agent_connections (id,tenant_id,token_sha256) VALUES ('ea_a','usr_a',?)",digest('agent'));
 exec("INSERT INTO ea_licenses (id,agent_id,token_sha256,plan,duration_modifier,account_login,account_server,activated_at,expires_at) VALUES ('lic_a','ea_a',?,'trial','+1 month','123','Demo','2026-01-01','2099-01-01 00:00:00')",digest('license'));
 exec("INSERT INTO site_licenses (user_id,agent_id,license_id,encrypted_code,nonce) VALUES ('usr_a','ea_a','lic_a','x','x')");
 exec("INSERT INTO member_signal_settings(user_id,telegram_chat_id,telegram_verified,telegram_to_mt5) VALUES ('usr_a',?,1,1)",String(chat));
 if(settings.image_mismatch_confirm!==undefined)exec('UPDATE member_signal_settings SET image_mismatch_confirm=?',settings.image_mismatch_confirm);
 const calls=[],telegram=[],aiCalls=[];let nextMessage=500;
 const prepared=(sql,args=[])=>({bind(...v){return prepared(sql,v)},async first(){return db.prepare(sql).get(...args)||null},async all(){return {results:db.prepare(sql).all(...args)}},async run(){const r=exec(sql,...args);return {success:true,meta:{changes:Number(r.changes)}}}});
 const env={DB:{prepare:sql=>prepared(sql)},TELEGRAM_BOT_TOKEN:'test-bot-token',...extra,
  AGENT_HUB:{idFromName:id=>id,get(){return {async fetch(req){calls.push(JSON.parse(await req.text()));return Response.json({delivered:1})}}}}};
 if(ai)env.AI={async run(model,input){aiCalls.push({model,input});return {response:typeof ai==='function'?ai():ai}}};
 const realFetch=globalThis.fetch;
 globalThis.fetch=async(url,init={})=>{
  const u=String(url);
  if(u.endsWith('/getFile')){telegram.push({method:'getFile'});return Response.json({ok:true,result:{file_path:'photos/file_1.png',file_size:PNG.length}})}
  if(u.includes('/file/bot')){telegram.push({method:'download'});return new Response(PNG,{headers:{'content-type':'image/png','content-length':String(PNG.length)}})}
  const method=u.split('/').pop();telegram.push({method,body:init.body?JSON.parse(init.body):null});return Response.json({ok:true,result:{message_id:nextMessage++}});
 };
 const restore=()=>{globalThis.fetch=realFetch;db.close();};
 const sent=m=>telegram.filter(t=>t.method===m).map(t=>t.body);
 const warnings=()=>sent('sendMessage').filter(b=>b.reply_markup?.inline_keyboard);
 const confirmations=()=>db.prepare('SELECT * FROM telegram_signal_confirmations ORDER BY created_at,rowid').all().map(r=>({...r}));
 const reviews=()=>db.prepare('SELECT reason FROM signal_review_queue ORDER BY created_at,rowid').all().map(r=>r.reason);
 // A tap on the n-th warning's button (0 = Confirm, 1 = Reject).
 const tap=(button,{from=OWNER,chatId,index=-1,now}={})=>{
  const w=warnings().at(index),row=confirmations().find(r=>w.reply_markup.inline_keyboard[0][0].callback_data.endsWith(r.id));
  const cb={id:'cb-'+Math.random(),from:{id:from},data:w.reply_markup.inline_keyboard[0][button].callback_data,
   message:{message_id:Number(row.message_id),chat:{id:chatId??Number(w.chat_id),type:'private'},text:w.text}};
  return signalConfirmationCallback(cb,env,now);
 };
 return {db,env,calls,telegram,aiCalls,sent,warnings,confirmations,reviews,tap,restore};
}
const nowSec=()=>Math.floor(Date.now()/1000);
const photoMsg=(id,caption)=>({update_id:id,message:{message_id:id,date:nowSec(),chat:{id:OWNER,type:'private'},from:{id:OWNER},photo:PHOTO,...(caption?{caption}:{})}});

test('Case A: caption/image mismatch asks to confirm and lists each differing field',async()=>{
 const f=fixture({ai:CASE_A_CHART});
 try{
  await routeTelegramSignal(photoMsg(10,CASE_A_CAPTION),f.env);
  assert.equal(f.calls.length,0,'nothing is executed before the member confirms');
  assert.equal(f.warnings().length,1);
  const w=f.warnings()[0];
  assert.equal(String(w.chat_id),String(OWNER));assert.equal(w.reply_parameters.message_id,10);
  assert.match(w.text,/caption and the chart image disagree/);
  assert.match(w.text,/• Entry: caption 3731 · image 3635/);
  assert.match(w.text,/• SL: caption 3720 · image 3625/);
  assert.match(w.text,/• TP: caption 3739 \/ 3742 \/ 3745 · image 3645 \/ 3650 \/ 3660/);
  assert.match(w.text,/CAPTION values are used/);assert.match(w.text,/Entry 3731 · SL 3720/);assert.match(w.text,/within 5 min/);
  const [confirm,reject]=w.reply_markup.inline_keyboard[0];
  assert.equal(confirm.text,'✅ Confirm & open');assert.equal(reject.text,'❌ Reject');
  assert.ok(Buffer.byteLength(confirm.callback_data)<=64);
  const [row]=f.confirmations();
  assert.equal(row.status,'pending');assert.equal(row.origin,'caption');assert.equal(row.reason,'IMAGE_CAPTION_MISMATCH');assert.equal(row.message_id,'500');
  assert.deepEqual(f.reviews(),[],'a pending decision is not a rejection');
  assert.doesNotMatch(JSON.stringify(f.telegram.map(t=>t.body)),/test-bot-token/);
 }finally{f.restore();}
});

test('Confirm opens the caption signal once; a double tap never opens twice',async()=>{
 const f=fixture({ai:CASE_A_CHART});
 try{
  await routeTelegramSignal(photoMsg(11,CASE_A_CAPTION),f.env);
  const r=await f.tap(0);assert.equal((await r.json()).status,'confirmed');
  assert.equal(f.calls.length,1);
  const c=f.calls[0];
  assert.equal(c.action,'OPEN');assert.equal(c.side,'BUY');assert.equal(c.order.reference_price,3731);assert.equal(c.order.stop_loss,3720);assert.deepEqual(c.order.take_profits,[3739,3742,3745]);
  assert.equal(c.source.ref,'member-tg:'+OWNER+':11','the trade keeps the source message for reply/edit management');
  assert.ok(Date.parse(c.expires_at)>Date.now(),'validity restarts at the confirmation');
  const edit=f.sent('editMessageText').at(-1);
  assert.deepEqual(edit.reply_markup,{inline_keyboard:[]});assert.match(edit.text,/✅ Confirmed · Status: DELIVERED/);
  assert.ok(f.sent('answerCallbackQuery').length>=1);
  const again=await f.tap(0);assert.equal((await again.json()).duplicate,true);
  await f.tap(1);
  assert.equal(f.calls.length,1,'double tap or a late Reject cannot open or undo twice');
  assert.match(f.sent('answerCallbackQuery').at(-1).text,/Already answered · ✅ Confirmed/);
  const [row]=f.confirmations();assert.equal(row.status,'confirmed');assert.equal(row.resolved_by,String(OWNER));assert.ok(row.command_id);
  // Telegram redelivering the same photo update does not send a second warning.
  await routeTelegramSignal(photoMsg(11,CASE_A_CAPTION),f.env);
  assert.equal(f.warnings().length,1);assert.equal(f.calls.length,1);
 }finally{f.restore();}
});

test('Reject marks the decision, records review and removes the buttons',async()=>{
 const f=fixture({ai:CASE_A_CHART});
 try{
  await routeTelegramSignal(photoMsg(12,CASE_A_CAPTION),f.env);
  assert.equal((await (await f.tap(1)).json()).status,'rejected');
  assert.equal(f.calls.length,0);
  assert.equal(f.confirmations()[0].status,'rejected');
  assert.deepEqual(f.reviews(),['IMAGE_CAPTION_MISMATCH']);
  const edit=f.sent('editMessageText').at(-1);assert.deepEqual(edit.reply_markup,{inline_keyboard:[]});assert.match(edit.text,/❌ Rejected · not opened/);
  await f.tap(0);assert.equal(f.calls.length,0,'Confirm after Reject is ignored');
 }finally{f.restore();}
});

test('Confirm after the confirm window answers expired and opens nothing',async()=>{
 const f=fixture({ai:CASE_A_CHART});
 try{
  await routeTelegramSignal(photoMsg(13,CASE_A_CAPTION),f.env);
  const r=await f.tap(0,{now:Date.now()+11*60_000});
  assert.equal((await r.json()).status,'expired');
  assert.equal(f.calls.length,0);assert.equal(f.confirmations()[0].status,'expired');
  assert.match(f.sent('answerCallbackQuery').at(-1).text,/Expired · not opened/);
  assert.match(f.sent('editMessageText').at(-1).text,/⌛ Expired · not opened/);
  assert.deepEqual(f.reviews(),['IMAGE_CAPTION_MISMATCH']);
 }finally{f.restore();}
 assert.equal(confirmWindowSeconds({}),300);assert.equal(confirmWindowSeconds({TELEGRAM_SIGNAL_CONFIRM_SECONDS:'600'}),600);assert.equal(confirmWindowSeconds({TELEGRAM_SIGNAL_CONFIRM_SECONDS:'5'}),60);assert.equal(confirmWindowSeconds({TELEGRAM_SIGNAL_CONFIRM_SECONDS:'99999'}),1800);
});

test('only the owning member in the warning chat can confirm',async()=>{
 const f=fixture({ai:CASE_A_CHART});
 try{
  await routeTelegramSignal(photoMsg(14,CASE_A_CAPTION),f.env);
  const r=await f.tap(0,{from:OTHER});
  assert.equal((await r.json()).ignored,'CONFIRMATION_NOT_OWNER');
  await f.tap(0,{chatId:OTHER});
  assert.equal(f.calls.length,0);assert.equal(f.confirmations()[0].status,'pending');
  assert.equal(f.sent('editMessageText').length,0);
  assert.match(f.sent('answerCallbackQuery').at(-1).text,/Only the account that received this signal/);
  assert.equal(f.sent('answerCallbackQuery').at(-1).show_alert,true);
  const unknown=await signalConfirmationCallback({id:'x',from:{id:OWNER},data:'sbc:y:00000000-0000-4000-8000-000000000000',message:{message_id:1,chat:{id:OWNER}}},f.env);
  assert.equal((await unknown.json()).ignored,'CONFIRMATION_NOT_FOUND');
  assert.equal(await signalConfirmationCallback({id:'x',from:{id:OWNER},data:'native:home'},f.env),null,'other callbacks fall through');
  await f.tap(0);assert.equal(f.calls.length,1,'the owner can still confirm');
 }finally{f.restore();}
});

test('mismatch confirm OFF keeps the reject behaviour',async()=>{
 const f=fixture({ai:CASE_A_CHART,settings:{image_mismatch_confirm:0}});
 try{
  await routeTelegramSignal(photoMsg(15,CASE_A_CAPTION),f.env);
  assert.equal(f.calls.length,0);assert.equal(f.warnings().length,0);assert.deepEqual(f.confirmations(),[]);
  assert.deepEqual(f.reviews(),['IMAGE_CAPTION_MISMATCH']);
  const fb=f.sent('sendWidget').map(b=>JSON.stringify(b.chat_data)).join('\n');
  assert.match(fb,/IMAGE_CAPTION_MISMATCH \(entry, SL, TP\)/);
 }finally{f.restore();}
 const g=fixture();
 try{assert.throws(()=>g.db.prepare('UPDATE member_signal_settings SET image_mismatch_confirm=2').run(),/CHECK/);}finally{g.restore();}
});

test('TELEGRAM_IMAGE_CROSSCHECK=off executes the caption and skips the chart checks',async()=>{
 const f=fixture({ai:CASE_A_CHART,env:{TELEGRAM_IMAGE_CROSSCHECK:'off'}});
 try{
  await routeTelegramSignal(photoMsg(16,CASE_A_CAPTION),f.env);
  assert.equal(f.aiCalls.length,0);assert.equal(f.calls.length,1);assert.equal(f.calls[0].order.reference_price,3731);assert.equal(f.warnings().length,0);
 }finally{f.restore();}
 const g=fixture({ai:CASE_B_ROUNDED,env:{TELEGRAM_IMAGE_CROSSCHECK:'off'}});
 try{
  await routeTelegramSignal(photoMsg(17,CASE_B_CAPTION),g.env);
  assert.equal(g.calls.length,0,'a chart-only reading still needs Confirm when cross-checks are off');
  assert.match(g.warnings()[0].text,/read only from the chart image/);assert.doesNotMatch(g.warnings()[0].text,/unreliable/);
 }finally{g.restore();}
});

test('Case B: rounded chart reading that breaks the caption R:R goes to confirm, not MT5',async()=>{
 const f=fixture({ai:CASE_B_ROUNDED});
 try{
  await routeTelegramSignal(photoMsg(18,CASE_B_CAPTION),f.env);
  assert.equal(f.calls.length,0);
  const w=f.warnings()[0];
  assert.match(w.text,/chart reading looks unreliable/);
  assert.match(w.text,/Caption states R:R 1:3, chart levels give 1:1\.5/);
  assert.match(w.text,/values read from the chart are used/);assert.match(w.text,/Entry 3740 · SL 3700/);assert.match(w.text,/TP 3800/);
  const [row]=f.confirmations();assert.equal(row.reason,'IMAGE_LOW_CONFIDENCE');assert.equal(row.origin,'image');
  await f.tap(0);
  assert.equal(f.calls.length,1);assert.equal(f.calls[0].order.reference_price,3740);assert.equal(f.calls[0].order.stop_loss,3700);
  // The vision prompt asks for the exact price labels at the box edges, never round grid values.
  const prompt=f.aiCalls[0].input.messages[0].content.find(p=>p.type==='text').text;
  assert.match(prompt,/position tool/);assert.match(prompt,/price label/);assert.match(prompt,/never a nearby round grid number/);assert.match(prompt,/Never guess, round/);
 }finally{f.restore();}
 const off=fixture({ai:CASE_B_ROUNDED,settings:{image_mismatch_confirm:0}});
 try{
  await routeTelegramSignal(photoMsg(19,CASE_B_CAPTION),off.env);
  assert.equal(off.calls.length,0);assert.equal(off.warnings().length,0);assert.deepEqual(off.reviews(),['IMAGE_LOW_CONFIDENCE']);
  assert.match(off.sent('sendWidget').map(b=>JSON.stringify(b.chat_data)).join(''),/IMAGE_LOW_CONFIDENCE \(RR 1:1.5 vs 1:3\)/);
 }finally{off.restore();}
});

test('Case B: exact box-edge reading consistent with 1:3 still asks to confirm, then opens those values',async()=>{
 const f=fixture({ai:CASE_B_EXACT});
 try{
  await routeTelegramSignal(photoMsg(20,CASE_B_CAPTION),f.env);
  assert.equal(f.calls.length,0);assert.equal(f.warnings().length,1);
  assert.match(f.warnings()[0].text,/read only from the chart image/);assert.doesNotMatch(f.warnings()[0].text,/unreliable/);
  assert.equal(f.confirmations()[0].reason,'IMAGE_SIGNAL_REQUIRES_CONFIRM');
  await f.tap(0);assert.equal(f.calls.length,1);
  assert.equal(f.calls[0].order.reference_price,3735.4);assert.equal(f.calls[0].order.stop_loss,3712.1);assert.deepEqual(f.calls[0].order.take_profits,[3808.55]);
 }finally{f.restore();}
 const side=fixture({ai:CASE_B_EXACT.replace('BUY','SELL').replace('SL 3,712.10','SL 3,758.70').replace('TP 3,808.55','TP 3,665.30')});
 try{
  await routeTelegramSignal(photoMsg(21,CASE_B_CAPTION),side.env);
  assert.equal(side.calls.length,0);assert.match(side.warnings()[0].text,/Caption says BUY, chart reads SELL/);
 }finally{side.restore();}
});

test('R:R parsing and sanity check',()=>{
 assert.equal(statedRiskReward(CASE_B_CAPTION),3);
 assert.equal(statedRiskReward('gold buy 1:2.5 RR'),2.5);
 assert.equal(statedRiskReward('RR 1:4'),4);
 assert.equal(statedRiskReward('R:R 1/2'),2);
 assert.equal(statedRiskReward('Risk reward 1:3'),3);
 assert.equal(statedRiskReward('🕐 04 Dec 2026, 1:30 Dubai'),null);
 assert.equal(statedRiskReward('ERROR 1:3'),null);
 assert.equal(statedRiskReward('BUY XAUUSD'),null);
 const sig=t=>parseSignalMessage(t,Date.now(),{defaultLots:0.01}).signal;
 assert.deepEqual(riskRewardCheck(sig(CASE_B_ROUNDED),3),{ok:false,stated:3,actual:1.5,deviation:0.5});
 assert.equal(riskRewardCheck(sig(CASE_B_EXACT),3).ok,true);
 assert.equal(riskRewardCheck(sig('XAUUSD BUY\nEntry 3735\nSL 3712\nTP 3790'),3).ok,false,'~20% off');
 assert.equal(riskRewardCheck(sig('XAUUSD BUY\nEntry 3735\nSL 3712\nTP 3800'),3).ok,true,'~6% off is within tolerance');
 assert.equal(riskRewardCheck(sig(CASE_B_ROUNDED),null),null);
 assert.equal(riskRewardCheck(sig('XAUUSD SELL\nEntry 3640 - 3650\nSL 3655\nTP1 3630'),1.5).ok,true,'entry zone uses its midpoint');
 assert.equal(captionSide(CASE_B_CAPTION),'BUY');assert.equal(captionSide('SELL GOLD'),'SELL');assert.equal(captionSide('buy or sell'),null);assert.equal(captionSide('chart'),null);
 assert.deepEqual(signalFieldDifferences(sig(CASE_A_CAPTION),sig(CASE_A_CHART)).map(d=>d.field),['Entry','SL','TP']);
 assert.equal(parseConfirmCallback('sbc:y:not-a-uuid'),null);
 assert.deepEqual(parseConfirmCallback('sbc:n:12345678-1234-4234-8234-123456789abc'),{action:'reject',id:'12345678-1234-4234-8234-123456789abc'});
});

test('channel signals warn the owner privately and accept the owner tap there',async()=>{
 const f=fixture({ai:CASE_A_CHART,chat:CHANNEL});
 try{
  await routeTelegramSignal({update_id:30,channel_post:{message_id:30,date:nowSec(),chat:{id:CHANNEL,type:'channel'},photo:PHOTO,caption:CASE_A_CAPTION}},f.env);
  assert.equal(f.calls.length,0);
  const w=f.warnings()[0];assert.equal(String(w.chat_id),String(OWNER));assert.equal(w.reply_parameters,undefined);
  assert.equal(f.confirmations()[0].source_ref,'member-tg:'+CHANNEL+':30');
  await f.tap(0);assert.equal(f.calls.length,1);assert.equal(f.calls[0].source.ref,'member-tg:'+CHANNEL+':30');
 }finally{f.restore();}
});

test('confirm after Telegram → MT5 is switched off opens nothing',async()=>{
 const f=fixture({ai:CASE_A_CHART});
 try{
  await routeTelegramSignal(photoMsg(31,CASE_A_CAPTION),f.env);
  f.db.prepare('UPDATE member_signal_settings SET telegram_to_mt5=0').run();
  await f.tap(0);
  assert.equal(f.calls.length,0);assert.equal(f.confirmations()[0].status,'rejected');
  assert.match(f.sent('editMessageText').at(-1).text,/Telegram → MT5 is off/);
 }finally{f.restore();}
});

test('member settings expose and save the mismatch-confirm option (default on)',async()=>{
 const f=fixture();
 try{
  const user={id:'usr_a',telegram_id:String(OWNER)};
  const get=async()=>(await (await memberControls('/api/member/settings',undefined,f.env,user)).json()).settings;
  assert.equal((await get()).image_mismatch_confirm,true);
  const body={tv_to_telegram:false,telegram_to_mt5:true,confirm:true,policy:DEFAULT_POLICY,default_lots:0.01};
  assert.equal((await memberControls('/api/member/settings',{...body,image_mismatch_confirm:'no'},f.env,user)).status,400);
  assert.equal((await memberControls('/api/member/settings',{...body,image_mismatch_confirm:false},f.env,user)).status,200);
  assert.equal((await get()).image_mismatch_confirm,false);
  assert.equal((await memberControls('/api/member/settings',body,f.env,user)).status,200);
  assert.equal((await get()).image_mismatch_confirm,false,'omitting the field keeps the saved choice');
 }finally{f.restore();}
});

test('bot webhook routes confirmation taps before other callbacks and subscribes to callback_query',()=>{
 const worker=readFileSync('site/src/worker.mjs','utf8');
 const branch=worker.slice(worker.indexOf('if(data.callback_query){'));
 assert.ok(branch.indexOf('signalConfirmationCallback(')<branch.indexOf('nativeMenuCallback('));
 assert.match(worker,/requiredUpdates=\[[^\]]*'callback_query'/);
 const migration=readFileSync('worker/migrations/0016_image_signal_confirm.sql','utf8');
 assert.doesNotMatch(migration,/\bDROP\b|RENAME/i);
});

// ---- Confirm window default (5 min) and the low-latency delivery path ----
import {telegramImageRef,readTelegramImageText,crossCheckTimeoutMs,IMAGE_CROSSCHECK_TIMEOUT_MS} from '../site/src/telegram-image-signal.mjs';
const TEXT_SIGNAL='BUY XAUUSD NOW\nEntry: 3731\nSL: 3720\nTP1: 3739\nTP2: 3742\nTP3: 3745';
const textMsg=(id,text,chat=OWNER,type='private')=>({update_id:id,[type==='channel'?'channel_post':'message']:{message_id:id,date:nowSec(),chat:{id:chat,type},...(type==='private'?{from:{id:OWNER}}:{}),text}});
const waitCtx=()=>{const tasks=[];return {tasks,waitUntil(p){tasks.push(p)},drain:()=>Promise.all(tasks)};};

test('default confirm window is 5 minutes: Confirm at 4 min opens, at 6 min expires',async()=>{
 const f=fixture({ai:CASE_A_CHART});
 try{
  await routeTelegramSignal(photoMsg(30,CASE_A_CAPTION),f.env);
  await routeTelegramSignal(photoMsg(31,CASE_A_CAPTION),f.env);
  const [a,b]=f.confirmations();
  assert.ok(Math.abs(Number(a.expires_at)-Date.now()-300_000)<5_000,'pending decision expires 300 s after the warning');
  assert.match(f.warnings()[0].text,/within 5 min/);
  const late=await f.tap(0,{index:1,now:Date.now()+6*60_000});
  assert.equal((await late.json()).status,'expired');assert.equal(f.calls.length,0);
  const inTime=await f.tap(0,{index:0,now:Date.now()+4*60_000});
  assert.equal((await inTime.json()).status,'confirmed');assert.equal(f.calls.length,1);
  assert.deepEqual([a.status,b.status],['pending','pending']);
 }finally{f.restore();}
 assert.equal(confirmWindowSeconds({TELEGRAM_SIGNAL_CONFIRM_SECONDS:'900'}),900,'override still applies');
});

test('text signal: dispatched before any Telegram reply, and the webhook does not wait for the reply',async()=>{
 const f=fixture();
 let release;const gate=new Promise(r=>release=r);const order=[];
 const hub=f.env.AGENT_HUB.get;f.env.AGENT_HUB.get=()=>({async fetch(req){order.push('dispatch');f.calls.push(JSON.parse(await req.text()));return Response.json({delivered:1})}});
 const inner=globalThis.fetch;globalThis.fetch=async(url,init)=>{if(/sendWidget|sendMessage/.test(String(url))){order.push('reply');await gate;}return inner(url,init);};
 const ctx=waitCtx();
 try{
  const res=await routeTelegramSignal(textMsg(40,TEXT_SIGNAL),f.env,ctx);
  assert.equal((await res.json()).routed,true,'webhook answered while the reply is still in flight');
  assert.equal(f.calls.length,1);assert.equal(order[0],'dispatch');
  release();await ctx.drain();
  assert.deepEqual(order,['dispatch','reply']);
  assert.match(f.feedbackText?f.feedbackText():JSON.stringify(f.sent('sendWidget')),/Status: DELIVERED/);
 }finally{f.env.AGENT_HUB.get=hub;globalThis.fetch=inner;f.restore();}
});

test('text signal reaches the EA hub after two D1 statements (authorization + command insert)',async()=>{
 const f=fixture();
 const sql=[];let atDispatch=null;const prepare=f.env.DB.prepare;f.env.DB.prepare=s=>{sql.push(s);return prepare(s);};
 f.env.AGENT_HUB.get=()=>({async fetch(req){atDispatch=sql.slice();f.calls.push(JSON.parse(await req.text()));return Response.json({delivered:1})}});
 try{
  await routeTelegramSignal(textMsg(41,TEXT_SIGNAL),f.env,waitCtx());
  assert.equal(f.calls.length,1);
  assert.equal(atDispatch.length,2,atDispatch.join('\n---\n'));
  assert.match(atDispatch[0],/FROM member_signal_settings m/);assert.match(atDispatch[0],/route_delivery_mode/);
  assert.match(atDispatch[1],/^INSERT INTO commands/);
  assert.equal(f.calls[0].exit_policy.tp2,DEFAULT_POLICY.tp2,'exit policy comes from the same settings row');
 }finally{f.restore();}
});

test('Telegram redelivery of the same message is still executed once (insert is the duplicate check)',async()=>{
 const f=fixture();
 try{
  await routeTelegramSignal(textMsg(42,TEXT_SIGNAL),f.env);
  await routeTelegramSignal(textMsg(42,TEXT_SIGNAL),f.env);
  assert.equal(f.calls.length,1);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM commands').get().n,1);
 }finally{f.restore();}
 // A still-PENDING command (EA was offline) is re-offered on redelivery, as before.
 const g=fixture();let online=false;
 g.env.AGENT_HUB.get=()=>({async fetch(req){g.calls.push(JSON.parse(await req.text()));return Response.json(online?{delivered:1}:{delivered:0,reason:'EA_OFFLINE'})}});
 try{
  await routeTelegramSignal(textMsg(43,TEXT_SIGNAL),g.env);online=true;
  await routeTelegramSignal(textMsg(43,TEXT_SIGNAL),g.env);
  assert.equal(g.calls.length,2);assert.equal(g.calls[0].command_id,g.calls[1].command_id);
  assert.equal(g.db.prepare('SELECT status FROM commands').get().status,'DELIVERED');
 }finally{g.restore();}
});

test('execution mode stays scoped to the exact member and EA when read with the authorization',async()=>{
 const f=fixture({chat:CHANNEL});
 const ins=(id,tenant,agent,mode,status='active',at='2026-01-01')=>f.db.prepare("INSERT INTO ingress_connections(id,tenant_id,provider,token_sha256,status,agent_id,delivery_mode,created_at) VALUES (?,?,'tradingview',?,?,?,?,?)").run(id,tenant,digest(id),status,agent,mode,at);
 ins('c1','usr_a','ea_a','demo_execute');ins('c2','usr_a','ea_other','dry_run','active','2026-02-01');ins('c3','usr_b','ea_a','dry_run','active','2026-03-01');ins('c4','usr_a','ea_a','dry_run','revoked','2026-04-01');
 try{
  await routeTelegramSignal(textMsg(44,TEXT_SIGNAL,CHANNEL,'channel'),f.env);
  assert.equal(f.calls.length,1);assert.equal(f.calls[0].execution_mode,'demo_execute');
  f.db.prepare("UPDATE ingress_connections SET status='revoked' WHERE id='c1'").run();
  await routeTelegramSignal(textMsg(45,TEXT_SIGNAL,CHANNEL,'channel'),f.env);
  assert.equal(f.calls[1].execution_mode,'dry_run','no active agent-matched route fails closed to dry_run');
 }finally{f.restore();}
});

test('channel signal reaches every subscribed member in parallel',async()=>{
 const f=fixture({chat:CHANNEL});
 f.db.exec("INSERT INTO site_users (id,email,telegram_id) VALUES ('usr_b','b@example.test','999')");
 f.db.prepare("INSERT INTO agent_connections (id,tenant_id,token_sha256) VALUES ('ea_b','usr_b',?)").run(digest('agent-b'));
 f.db.prepare("INSERT INTO ea_licenses (id,agent_id,token_sha256,plan,duration_modifier,account_login,account_server,activated_at,expires_at) VALUES ('lic_b','ea_b',?,'trial','+1 month','456','Demo','2026-01-01','2099-01-01 00:00:00')").run(digest('license-b'));
 f.db.exec("INSERT INTO site_licenses (user_id,agent_id,license_id,encrypted_code,nonce) VALUES ('usr_b','ea_b','lic_b','x','x')");
 f.db.prepare("INSERT INTO member_signal_settings(user_id,telegram_chat_id,telegram_verified,telegram_to_mt5) VALUES ('usr_b',?,1,1)").run(String(CHANNEL));
 let inFlight=0,peak=0;
 f.env.AGENT_HUB.get=()=>({async fetch(req){inFlight++;peak=Math.max(peak,inFlight);await new Promise(r=>setTimeout(r,30));inFlight--;f.calls.push(JSON.parse(await req.text()));return Response.json({delivered:1})}});
 try{
  await routeTelegramSignal(textMsg(46,TEXT_SIGNAL,CHANNEL,'channel'),f.env);
  assert.deepEqual(f.calls.map(c=>c.tenant_id).sort(),['usr_a','usr_b']);
  assert.equal(peak,2,'both members were dispatched concurrently');
 }finally{f.restore();}
});

test('cross-check of a complete caption has a tight budget; on timeout the caption is used, never the image',async()=>{
 assert.equal(crossCheckTimeoutMs({}),IMAGE_CROSSCHECK_TIMEOUT_MS);assert.equal(crossCheckTimeoutMs({TELEGRAM_CROSSCHECK_TIMEOUT_MS:'100'}),2000);assert.equal(crossCheckTimeoutMs({TELEGRAM_CROSSCHECK_TIMEOUT_MS:'99999'}),12000);
 const f=fixture({ai:()=>new Promise(()=>{}),env:{TELEGRAM_CROSSCHECK_TIMEOUT_MS:'2000'}});
 f.env.AI.run=()=>new Promise(()=>{});
 try{
  const started=Date.now();
  await routeTelegramSignal(photoMsg(47,CASE_A_CAPTION),f.env);
  assert.ok(Date.now()-started<4000,'did not wait for the 12 s chart-only budget');
  assert.equal(f.calls.length,1);assert.equal(f.calls[0].order.stop_loss,3720,'caption values');
  assert.equal(f.warnings().length,0);
 }finally{f.restore();}
});

test('image read has one deadline for getFile, download and vision together',async()=>{
 const slow=async()=>{await new Promise(r=>setTimeout(r,200));return Response.json({ok:true,result:{file_path:'photos/a.png'}});};
 const env={AI:{run:async()=>({response:'x'})},TELEGRAM_BOT_TOKEN:'t'};
 const r=await readTelegramImageText(env,{file_id:'p'},{fetchImpl:slow,timeoutMs:50});
 assert.deepEqual(r,{ok:false,reason:'IMAGE_UNREADABLE',detail:'OCR_TIMEOUT'});
});

test('the smallest Telegram photo size that keeps price labels legible is downloaded',()=>{
 const sizes=[{file_id:'s',width:90,height:51,file_size:1e3},{file_id:'m',width:320,height:180,file_size:9e3},{file_id:'x',width:800,height:450,file_size:5e4},{file_id:'y',width:1280,height:720,file_size:1e5},{file_id:'w',width:2560,height:1440,file_size:4e5}];
 assert.equal(telegramImageRef({photo:sizes}).file_id,'y');
 assert.equal(telegramImageRef({photo:[...sizes].reverse()}).file_id,'y');
 assert.equal(telegramImageRef({photo:sizes.slice(0,3)}).file_id,'x','largest when none reaches 1280');
 assert.equal(telegramImageRef({photo:[{file_id:'tall',width:720,height:1280,file_size:1e5},{file_id:'x',width:450,height:800}]}).file_id,'tall');
});

test('EA reads pushed commands on every tick as well as on a 25 ms timer, never during a timed test',()=>{
 const mq=readFileSync('mt5/DrFX_SignalBridge_EA.mq5','utf8');
 assert.match(mq,/input int InpTimerMs=25;/);assert.match(mq,/if\(ms<20\)ms=20;if\(ms>1000\)ms=1000;/);
 assert.match(mq,/void OnTick\(\)\{RiskCheck\(\);ProcessPositionTargets\(\);CloseTimedTest\(\);if\(!TimedTestActive\(\)\)PumpCloud\(\);\}/);
 const tick=mq.slice(mq.indexOf('void OnTick()'),mq.indexOf('void OnTimer()'));assert.doesNotMatch(tick,/EnsureCloud/,'no blocking reconnect on ticks');
 // Safety checks before OrderSend are unchanged.
 const open=mq.slice(mq.indexOf('void HandleOpen('),mq.indexOf('void HandleManage('));
 for(const check of ['command expired','price already beyond SL before entry','price deviation too large','HistoryHasTag(tag,oldDeal)','RegisterPending(tag,id)','trade.Buy('])assert.ok(open.includes(check),check);
});

// ---- H2: a signal read only from a chart image never executes without the owner's Confirm ----
const IMAGE_ONLY='XAUUSD SELL\nEntry 3,650.50\nSL 3,662.00\nTP1 3,640.00\nTP2 3,630.00';

test('image-only signal: owner is asked to confirm the transcribed values, nothing is dispatched',async()=>{
 const f=fixture({ai:IMAGE_ONLY});
 try{
  await routeTelegramSignal(photoMsg(60),f.env);
  assert.equal(f.aiCalls.length,1);assert.equal(f.calls.length,0);
  const w=f.warnings();assert.equal(w.length,1);assert.equal(String(w[0].chat_id),String(OWNER));
  assert.match(w[0].text,/read only from the chart image/);assert.match(w[0].text,/values read from the chart are used/);
  assert.match(w[0].text,/Recognized: SELL XAUUSD/);assert.match(w[0].text,/Entry 3650\.5 · SL 3662/);assert.match(w[0].text,/TP 3640 \/ 3630/);
  const [row]=f.confirmations();
  assert.equal(row.reason,'IMAGE_SIGNAL_REQUIRES_CONFIRM');assert.equal(row.origin,'image');assert.equal(row.status,'pending');
  assert.equal(JSON.parse(row.detail_json).ocr_text,IMAGE_ONLY,'the model output is kept for audit');
  assert.deepEqual(f.reviews(),[]);
  // Redelivery of the same update neither re-asks nor dispatches.
  await routeTelegramSignal(photoMsg(60),f.env);assert.equal(f.warnings().length,1);assert.equal(f.calls.length,0);
 }finally{f.restore();}
});

test('image-only signal: Confirm dispatches once; Reject dispatches nothing',async()=>{
 const f=fixture({ai:IMAGE_ONLY});
 try{
  await routeTelegramSignal(photoMsg(61),f.env);
  assert.equal((await (await f.tap(0)).json()).status,'confirmed');
  assert.equal(f.calls.length,1);const c=f.calls[0];
  assert.equal(c.side,'SELL');assert.equal(c.order.reference_price,3650.5);assert.equal(c.order.stop_loss,3662);assert.deepEqual(c.order.take_profits,[3640,3630]);
  assert.equal(c.source.ref,'member-tg:'+OWNER+':61');
  await f.tap(0);await f.tap(1);assert.equal(f.calls.length,1,'a second tap never opens twice');
 }finally{f.restore();}
 const g=fixture({ai:IMAGE_ONLY});
 try{
  await routeTelegramSignal(photoMsg(62),g.env);
  assert.equal((await (await g.tap(1)).json()).status,'rejected');
  assert.equal(g.calls.length,0);assert.deepEqual(g.reviews(),['IMAGE_SIGNAL_REQUIRES_CONFIRM']);
  await g.tap(0);assert.equal(g.calls.length,0,'Confirm after Reject is ignored');
 }finally{g.restore();}
});

test('image-only signal still asks to confirm when the mismatch option is off',async()=>{
 const f=fixture({ai:IMAGE_ONLY,settings:{image_mismatch_confirm:0}});
 try{
  await routeTelegramSignal(photoMsg(63),f.env);
  assert.equal(f.calls.length,0);assert.equal(f.warnings().length,1);assert.equal(f.confirmations()[0].reason,'IMAGE_SIGNAL_REQUIRES_CONFIRM');
 }finally{f.restore();}
});

test('image-only signal with no private chat to ask in is rejected with IMAGE_SIGNAL_REQUIRES_CONFIRM',async()=>{
 // Channel route whose owner has no linked Telegram account: nobody can be asked.
 const f=fixture({ai:IMAGE_ONLY,chat:CHANNEL});
 f.db.prepare('UPDATE site_users SET telegram_id=NULL').run();
 try{
  await routeTelegramSignal({update_id:64,channel_post:{message_id:64,date:nowSec(),chat:{id:CHANNEL,type:'channel'},photo:PHOTO}},f.env);
  assert.equal(f.calls.length,0);assert.equal(f.warnings().length,0);assert.deepEqual(f.confirmations(),[]);
  assert.deepEqual(f.reviews(),['IMAGE_SIGNAL_REQUIRES_CONFIRM']);
  assert.equal(f.sent('sendWidget').length,0,'no reply is posted into the channel');
 }finally{f.restore();}
 // Telegram refuses the private warning (owner never started the bot): rejected, nothing pending.
 const g=fixture({ai:IMAGE_ONLY,chat:CHANNEL});
 const inner=globalThis.fetch;globalThis.fetch=async(url,init)=>/sendMessage$/.test(String(url))?Response.json({ok:false,error_code:403,description:'Forbidden: bot was blocked by the user'}):inner(url,init);
 try{
  await routeTelegramSignal({update_id:65,channel_post:{message_id:65,date:nowSec(),chat:{id:CHANNEL,type:'channel'},photo:PHOTO}},g.env);
  assert.equal(g.calls.length,0);assert.equal(g.confirmations()[0].status,'rejected');
  assert.deepEqual(g.reviews(),['IMAGE_SIGNAL_REQUIRES_CONFIRM']);
 }finally{globalThis.fetch=inner;g.restore();}
 // Private chat without a bot token: rejected, never dispatched.
 const h=fixture({ai:IMAGE_ONLY});delete h.env.TELEGRAM_BOT_TOKEN;
 try{
  await routeTelegramSignal(photoMsg(66),h.env);
  assert.equal(h.calls.length,0);assert.deepEqual(h.reviews(),['IMAGE_UNREADABLE'],'without a bot token the picture cannot even be read');
 }finally{h.restore();}
});

test('IMAGE_SIGNAL_REQUIRES_CONFIRM has en/fa member text and the warning is localized',async()=>{
 const {rejectionText}=await import('../site/src/signal-feedback.mjs');
 const {confirmationMessage}=await import('../site/src/signal-confirmation.mjs');
 assert.match(rejectionText('IMAGE_SIGNAL_REQUIRES_CONFIRM','en'),/^Signal not executed · IMAGE_SIGNAL_REQUIRES_CONFIRM\n.*tap Confirm in a private chat/);
 assert.match(rejectionText('IMAGE_SIGNAL_REQUIRES_CONFIRM','fa'),/چت خصوصی/);
 assert.match(confirmationMessage({kind:'image_only',lang:'fa',summary:'s',windowSeconds:300}),/فقط از روی تصویر چارت/);
});

test('captioned image signals are unchanged: an agreeing chart executes from the caption at once',async()=>{
 const f=fixture({ai:CASE_A_CAPTION});
 try{
  await routeTelegramSignal(photoMsg(67,CASE_A_CAPTION),f.env);
  assert.equal(f.warnings().length,0);assert.equal(f.calls.length,1);assert.equal(f.calls[0].order.reference_price,3731);
 }finally{f.restore();}
});
