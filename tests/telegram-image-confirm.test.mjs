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
  assert.match(w.text,/CAPTION values are used/);assert.match(w.text,/Entry 3731 · SL 3720/);assert.match(w.text,/within 10 min/);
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
 assert.equal(confirmWindowSeconds({}),600);assert.equal(confirmWindowSeconds({TELEGRAM_SIGNAL_CONFIRM_SECONDS:'5'}),60);assert.equal(confirmWindowSeconds({TELEGRAM_SIGNAL_CONFIRM_SECONDS:'99999'}),1800);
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
  assert.equal(g.calls.length,1,'chart-only reading is used as before when cross-checks are off');assert.equal(g.warnings().length,0);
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

test('Case B: exact box-edge reading consistent with 1:3 is delivered automatically',async()=>{
 const f=fixture({ai:CASE_B_EXACT});
 try{
  await routeTelegramSignal(photoMsg(20,CASE_B_CAPTION),f.env);
  assert.equal(f.warnings().length,0);assert.equal(f.calls.length,1);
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
