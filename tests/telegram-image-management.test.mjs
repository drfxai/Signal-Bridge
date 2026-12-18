import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,readdirSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {routeTelegramSignal,signalConfirmationCallback} from '../site/src/signal-routing.mjs';
import {AgentHub} from '../worker/src/agent-hub.mjs';
import {telegramImageRef,IMAGE_MAX_BYTES} from '../site/src/telegram-image-signal.mjs';

const digest=s=>createHash('sha256').update(s).digest('hex');
const CHAT=777;
const PNG=new Uint8Array([137,80,78,71,13,10,26,10,1,2,3,4]);

// Dubai is a fixed UTC+4 offset; build the provider's own timestamp line for "now".
function dubaiStamp(ms){const d=new Date(ms+4*3600_000);const mon=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][d.getUTCMonth()];return String(d.getUTCDate()).padStart(2,'0')+' '+mon+' '+d.getUTCFullYear()+', '+String(d.getUTCHours()).padStart(2,'0')+':'+String(d.getUTCMinutes()).padStart(2,'0')+' Dubai';}
const SELL=()=>'🤖 DrFXAi Signal\n🥇 XAUUSD — SELL\n📍 Entry: 3639 – 3649\n🎯 TP1: 3635 | TP2: 3629 | TP3: 3609\n🛑 SL: 3654\n🕐 '+dubaiStamp(Date.now());
const BUY_CAPTION=()=>'🤖 DrFXAi Signal\n🥇 XAUUSD — BUY\n📍 Entry: 3635 – 3645\n🎯 TP1: 3649 | TP2: 3655 | TP3: 3675\n🛑 SL: 3630\n🕐 '+dubaiStamp(Date.now());
const CHART_TEXT=()=>'XAUUSD • BUY • M3 • '+dubaiStamp(Date.now()).replace(/(.*) Dubai$/,'Dubai $1')+'\nEntry 3,635.00 – 3,645.00\nTP1 3,649.00\nTP2 3,655.00\nTP3 3,675.00\nSL 3,630.00';

function fixture({ai,settings={}}={}){
 const db=new DatabaseSync(':memory:');
 for(const dir of ['worker/migrations','site/migrations'])for(const name of readdirSync(dir).sort())db.exec(readFileSync(dir+'/'+name,'utf8'));
 const exec=(sql,...args)=>db.prepare(sql).run(...args);
 exec("INSERT INTO site_users (id,email,telegram_id) VALUES ('usr_a','a@example.test',?)",String(CHAT));
 exec("INSERT INTO agent_connections (id,tenant_id,token_sha256) VALUES ('ea_a','usr_a',?)",digest('agent'));
 exec("INSERT INTO ea_licenses (id,agent_id,token_sha256,plan,duration_modifier,account_login,account_server,activated_at,expires_at) VALUES ('lic_a','ea_a',?,'trial','+1 month','123','Demo','2026-01-01','2099-01-01 00:00:00')",digest('license'));
 exec("INSERT INTO site_licenses (user_id,agent_id,license_id,encrypted_code,nonce) VALUES ('usr_a','ea_a','lic_a','x','x')");
 exec("INSERT INTO member_signal_settings(user_id,telegram_chat_id,telegram_verified,telegram_to_mt5,signal_max_age_seconds) VALUES ('usr_a',?,1,1,?)",String(CHAT),settings.signal_max_age_seconds??null);
 if(settings.image_mismatch_confirm!==undefined)exec('UPDATE member_signal_settings SET image_mismatch_confirm=?',settings.image_mismatch_confirm);
 const calls=[],telegram=[],aiCalls=[];
 const prepared=(sql,args=[])=>({bind(...v){return prepared(sql,v)},async first(){return db.prepare(sql).get(...args)||null},async all(){return {results:db.prepare(sql).all(...args)}},async run(){const r=exec(sql,...args);return {success:true,meta:{changes:Number(r.changes)}}}});
 const env={DB:{prepare:sql=>prepared(sql)},TELEGRAM_BOT_TOKEN:'test-bot-token',
  AGENT_HUB:{idFromName:id=>id,get(){return {async fetch(req){calls.push(JSON.parse(await req.text()));return Response.json({delivered:1})}}}}};
 if(ai)env.AI={async run(model,input){aiCalls.push({model,input});return {response:typeof ai==='function'?ai():ai}}};
 const realFetch=globalThis.fetch;
 globalThis.fetch=async(url,init={})=>{
  const u=String(url);
  if(u.endsWith('/getFile')){telegram.push({method:'getFile',body:JSON.parse(init.body)});return Response.json({ok:true,result:{file_path:'photos/file_1.png',file_size:PNG.length}})}
  if(u.includes('/file/bot')){telegram.push({method:'download'});return new Response(PNG,{headers:{'content-type':'image/png','content-length':String(PNG.length)}})}
  const method=u.split('/').pop();telegram.push({method,body:init.body?JSON.parse(init.body):null});return Response.json({ok:true,result:{message_id:1}});
 };
 const restore=()=>{globalThis.fetch=realFetch;db.close();};
 const reviews=()=>db.prepare('SELECT reason,source_ref FROM signal_review_queue ORDER BY created_at,rowid').all().map(r=>({...r}));
 const feedbackText=()=>telegram.filter(t=>t.method==='sendWidget').map(t=>t.body.caption==='DrFXAi · Signal routing update'?JSON.stringify(t.body.chat_data):t.body.caption).join('\n');
 return {db,env,calls,telegram,aiCalls,reviews,feedbackText,restore};
}
const nowSec=()=>Math.floor(Date.now()/1000);
const privateMsg=(extra)=>({message_id:20,date:nowSec(),chat:{id:CHAT,type:'private'},from:{id:CHAT},...extra});

test('user pasted DrFX SELL zone signal now routes to MT5 with entry_range and readable feedback',async()=>{
 const f=fixture();
 try{
  await routeTelegramSignal({update_id:1,message:privateMsg({text:SELL()})},f.env);
  assert.equal(f.calls.length,1);
  const c=f.calls[0];
  assert.equal(c.action,'OPEN');assert.equal(c.side,'SELL');assert.equal(c.symbol,'XAUUSD');assert.equal(c.execution_mode,'dry_run');
  assert.deepEqual(c.order.entry_range,{min:3639,max:3649});assert.deepEqual(c.order.take_profits,[3635,3629,3609]);assert.equal(c.order.stop_loss,3654);
  const fb=f.feedbackText();
  assert.match(fb,/Recognized: SELL XAUUSD/);assert.match(fb,/Entry 3639–3649 · SL 3654/);assert.match(fb,/TP 3635 \/ 3629 \/ 3609/);
  assert.deepEqual(f.reviews(),[]);
 }finally{f.restore();}
});

test('forwarded copy inside the freshness window executes; beyond it stays STALE_SIGNAL',async()=>{
 const f=fixture();
 try{
  await routeTelegramSignal({update_id:1,message:privateMsg({message_id:30,text:SELL().replace(/🕐.*$/,''),forward_origin:{type:'channel',date:nowSec()-180}})},f.env);
  assert.equal(f.calls.length,1,'a 3-minute-old forward is fresh under the 10-minute default');
  await routeTelegramSignal({update_id:2,message:privateMsg({message_id:31,text:SELL().replace(/🕐.*$/,''),forward_origin:{type:'channel',date:nowSec()-900}})},f.env);
  assert.equal(f.calls.length,1);
  assert.deepEqual(f.reviews().map(r=>r.reason),['STALE_SIGNAL']);
  assert.match(f.feedbackText(),/STALE_SIGNAL/);
 }finally{f.restore();}
});

test('per-member freshness window is honoured and clamped',async()=>{
 const f=fixture({settings:{signal_max_age_seconds:60}});
 try{
  await routeTelegramSignal({update_id:1,message:privateMsg({message_id:40,text:SELL().replace(/🕐.*$/,''),forward_origin:{type:'channel',date:nowSec()-180}})},f.env);
  assert.equal(f.calls.length,0);assert.deepEqual(f.reviews().map(r=>r.reason),['STALE_SIGNAL']);
 }finally{f.restore();}
 const g=fixture();
 try{assert.throws(()=>g.db.prepare("UPDATE member_signal_settings SET signal_max_age_seconds=99999").run(),/CHECK/);}finally{g.restore();}
});

test('chart photo without caption is transcribed once, parsed by the same parser and opens only on Confirm',async()=>{
 const f=fixture({ai:CHART_TEXT});
 try{
  await routeTelegramSignal({update_id:1,message:privateMsg({message_id:50,photo:[{file_id:'small',width:90,height:60,file_size:900},{file_id:'big',width:1280,height:720,file_size:90000}]})},f.env);
  assert.equal(f.aiCalls.length,1);
  const part=f.aiCalls[0].input.messages[0].content.find(p=>p.type==='image_url');
  assert.match(part.image_url.url,/^data:image\/png;base64,/);
  assert.equal(f.telegram.find(t=>t.method==='getFile').body.file_id,'big');
  assert.equal(f.calls.length,0,'a chart-only reading never executes by itself');
  const w=f.telegram.filter(t=>t.method==='sendMessage'&&t.body.reply_markup).at(-1).body;
  assert.match(w.text,/read only from the chart image/);assert.match(w.text,/BUY XAUUSD/);assert.match(w.text,/Entry 3635–3645 · SL 3630/);
  await signalConfirmationCallback({id:'cb',from:{id:CHAT},data:w.reply_markup.inline_keyboard[0][0].callback_data,message:{message_id:1,chat:{id:CHAT},text:w.text}},f.env);
  assert.equal(f.calls.length,1);
  assert.equal(f.calls[0].side,'BUY');assert.deepEqual(f.calls[0].order.entry_range,{min:3635,max:3645});assert.deepEqual(f.calls[0].order.take_profits,[3649,3655,3675]);assert.equal(f.calls[0].order.stop_loss,3630);
  assert.doesNotMatch(JSON.stringify(f.calls)+JSON.stringify(f.telegram),/test-bot-token/);
 }finally{f.restore();}
});

test('caption and picture that disagree go to review, never to MT5 (mismatch confirm off)',async()=>{
 const f=fixture({settings:{image_mismatch_confirm:0},ai:()=>CHART_TEXT().replace('BUY','SELL').replace('SL 3,630.00','SL 3,690.00').replace(/TP\d [\d,.]+\n?/g,'')+'\nTP1 3,600.00'});
 try{
  await routeTelegramSignal({update_id:1,message:privateMsg({message_id:60,caption:BUY_CAPTION(),photo:[{file_id:'p',width:800,height:600,file_size:5000}]})},f.env);
  assert.equal(f.calls.length,0);
  assert.deepEqual(f.reviews().map(r=>r.reason),['IMAGE_CAPTION_MISMATCH']);
  assert.match(f.feedbackText(),/IMAGE_CAPTION_MISMATCH \(side, SL, TP\)/);
 }finally{f.restore();}
});

test('caption that agrees with the picture executes from the caption',async()=>{
 const f=fixture({ai:CHART_TEXT});
 try{
  await routeTelegramSignal({update_id:1,message:privateMsg({message_id:61,caption:BUY_CAPTION(),photo:[{file_id:'p',width:800,height:600,file_size:5000}]})},f.env);
  assert.equal(f.calls.length,1);assert.equal(f.calls[0].side,'BUY');assert.match(f.feedbackText(),/Read from: caption/);
 }finally{f.restore();}
});

test('no vision binding, unreadable or oversized pictures are IMAGE_UNREADABLE',async()=>{
 const none=fixture();
 try{
  await routeTelegramSignal({update_id:1,message:privateMsg({message_id:70,photo:[{file_id:'p',width:800,height:600,file_size:5000}]})},none.env);
  assert.equal(none.calls.length,0);assert.deepEqual(none.reviews().map(r=>r.reason),['IMAGE_UNREADABLE']);
 }finally{none.restore();}
 const blank=fixture({ai:'UNREADABLE'});
 try{
  await routeTelegramSignal({update_id:1,message:privateMsg({message_id:71,photo:[{file_id:'p',width:800,height:600,file_size:5000}]})},blank.env);
  assert.equal(blank.calls.length,0);assert.deepEqual(blank.reviews().map(r=>r.reason),['IMAGE_UNREADABLE']);
 }finally{blank.restore();}
 const noEntry=fixture({ai:'XAUUSD BUY\nTP1 3,649.00\nSL 3,630.00'});
 try{
  await routeTelegramSignal({update_id:1,message:privateMsg({message_id:72,photo:[{file_id:'p',width:800,height:600,file_size:5000}]})},noEntry.env);
  assert.equal(noEntry.calls.length,0,'image-only signals need an explicit entry for the EA price check');
  assert.match(noEntry.feedbackText(),/IMAGE_UNREADABLE \(IMAGE_ENTRY_REQUIRED\)/);
 }finally{noEntry.restore();}
 const big=fixture({ai:CHART_TEXT});
 try{
  await routeTelegramSignal({update_id:1,message:privateMsg({message_id:73,document:{file_id:'d',mime_type:'image/png',file_size:IMAGE_MAX_BYTES+1}})},big.env);
  assert.equal(big.calls.length,0);assert.equal(big.aiCalls.length,0);assert.equal(big.telegram.filter(t=>t.method==='getFile'||t.method==='download').length,0);
  assert.deepEqual(big.reviews().map(r=>r.reason),['IMAGE_UNREADABLE']);
 }finally{big.restore();}
 assert.equal(telegramImageRef({document:{file_id:'x',mime_type:'application/pdf'}}),null);
});

test('edited signal by the same source modifies SL/TP of its open trade; other edits go to review',async()=>{
 const f=fixture();
 try{
  await routeTelegramSignal({update_id:1,message:privateMsg({message_id:80,text:SELL()})},f.env);
  assert.equal(f.calls.length,1);
  const edited=SELL().replace('SL: 3654','SL: 3652').replace('TP3: 3609','TP3: 3605');
  await routeTelegramSignal({update_id:2,edited_message:privateMsg({message_id:80,edit_date:nowSec(),text:edited})},f.env);
  assert.equal(f.calls.length,2);
  const m=f.calls[1];
  assert.equal(m.action,'MANAGE');assert.equal(m.management_event,'MODIFY');assert.equal(m.correlation_id,f.calls[0].correlation_id);
  assert.equal(m.order.stop_loss,3652);assert.deepEqual(m.order.take_profits,[3635,3629,3605]);
  await routeTelegramSignal({update_id:3,edited_message:privateMsg({message_id:80,edit_date:nowSec()+1,text:'XAUUSD BUY Entry 3639-3649 SL 3630 TP1 3655'})},f.env);
  await routeTelegramSignal({update_id:4,edited_message:privateMsg({message_id:999,edit_date:nowSec(),text:edited})},f.env);
  await routeTelegramSignal({update_id:5,edited_message:privateMsg({message_id:80,edit_date:nowSec()+3,text:'maybe sell gold later'})},f.env);
  assert.equal(f.calls.length,2);
  // Side change, unknown message, unparseable edit (reviewed with its parser reason).
  assert.deepEqual(f.reviews().map(r=>r.reason),['EDIT_CHANGES_SIDE_OR_SYMBOL','EDITED_MESSAGE_REQUIRES_REVIEW','STOP_LOSS_REQUIRED']);
  assert.ok(f.reviews().every(r=>/:edit:/.test(r.source_ref)));
  f.db.prepare("UPDATE commands SET status='BROKER_REJECTED' WHERE json_extract(payload_json,'$.action')='OPEN'").run();
  await routeTelegramSignal({update_id:6,edited_message:privateMsg({message_id:80,edit_date:nowSec()+2,text:edited.replace('SL: 3652','SL: 3651')})},f.env);
  assert.equal(f.calls.length,2);assert.ok(f.reviews().some(r=>r.reason==='EDIT_TRADE_NOT_OPEN'));
 }finally{f.restore();}
});

test('reply commands manage the replied trade: BE, partial close, new SL, close',async()=>{
 const f=fixture();
 try{
  await routeTelegramSignal({update_id:1,message:privateMsg({message_id:90,text:SELL()})},f.env);
  const reply=(id,text)=>routeTelegramSignal({update_id:id,message:privateMsg({message_id:id,text,reply_to_message:{message_id:90}})},f.env);
  await reply(91,'move SL to BE');await reply(92,'close half');await reply(93,'SL to 3650');await reply(94,'ریسک فری');await reply(95,'close all');await reply(96,'TP1 hit');
  const events=f.calls.slice(1).map(c=>[c.management_event,c.management_value??null]);
  assert.deepEqual(events,[['BE',null],['CLOSE_PCT',50],['SL_MOVE',3650],['BE',null],['CLOSE',null],['TP1',null]]);
  assert.ok(f.calls.slice(1).every(c=>c.action==='MANAGE'&&c.correlation_id===f.calls[0].correlation_id));
  assert.match(f.feedbackText(),/Management: CLOSE_PCT 50%/);
 }finally{f.restore();}
});

test('hub sends entry zones and manage-v2 events only to EAs that advertise them',()=>{
 const hub=new AgentHub({},{});
 const open={command_id:'c1',execution_mode:'dry_run',action:'OPEN',side:'SELL',symbol:'XAUUSD',correlation_tag:'abcdef123456',order:{type:'MARKET',volume:{mode:'FIXED_LOTS',value:0.01},stop_loss:3654,take_profits:[3635,3629],entry_range:{min:3639,max:3649}},expires_at:null,source:{type:'telegram'}};
 const be={command_id:'c2',execution_mode:'dry_run',action:'MANAGE',management_event:'CLOSE_PCT',management_value:50,correlation_tag:'abcdef123456',source:{type:'telegram'}};
 const sent=[];const socket=caps=>({deserializeAttachment:()=>({role:'ea',capabilities:caps}),send:w=>sent.push(w)});
 assert.equal(hub.sendCommand(socket(['exit-policy-v1']),open),false);
 assert.equal(hub.sendCommand(socket(['exit-policy-v1']),be),false);
 assert.equal(hub.sendCommand(socket(['exit-policy-v1','entry-range-v1']),open),true);
 const wire=sent[0].split('|');
 assert.deepEqual(wire.slice(28,31),['3639','3649','0']);
 assert.equal(wire[14],'0','an empty TP3 slot is no longer filled with the last target');
 assert.equal(hub.sendCommand(socket(['manage-v2']),be),true);
 assert.deepEqual(sent[1].split('|').slice(28,31),['0','0','50']);
 assert.equal(hub.sendCommand({deserializeAttachment:()=>({role:'agent',capabilities:['entry-range-v1']}),send(){}},open),false);
});

test('EA implements zone LIMIT entries, expiry and manage-v2 handlers with receipts',()=>{
 const ea=readFileSync('mt5/DrFX_SignalBridge_EA.mq5','utf8');
 assert.match(ea,/input int InpLimitExpiryMinutes=30;/);
 assert.match(ea,/entry-range-v1,manage-v2/);
 assert.match(ea,/int EntryZonePlan\(/);assert.match(ea,/ENTRY_ZONE_PASSED/);
 assert.match(ea,/trade\.BuyLimit\(lots,price,sym,sl,tp,timeType/);assert.match(ea,/trade\.SellLimit\(lots,price,sym,sl,tp,timeType/);
 assert.match(ea,/SYMBOL_EXPIRATION_SPECIFIED/);assert.match(ea,/void SweepExpiredLimits\(\)/);assert.match(ea,/ORDER_STATE_EXPIRED/);
 for(const fn of ['void ManageBreakEven(','void ManageStops(','void ManageClosePercent(','void HandlePendingManage('])assert.ok(ea.includes(fn),fn);
 const manage=ea.slice(ea.indexOf('void HandleManage('),ea.indexOf('// UTC from the authenticated server'));
 assert.ok(manage.indexOf('DemoGate(id)')<manage.indexOf('ManageBreakEven('),'management stays DEMO-gated');
 assert.ok(manage.indexOf('mode=="dry_run"')<manage.indexOf('ManageBreakEven('),'dry_run previews before any change');
 const open=ea.slice(ea.indexOf('void HandleOpen('),ea.indexOf('void HandleManage('));
 assert.ok(open.indexOf('SavePositionPolicy(')<open.indexOf('PlaceZoneLimit('));
 assert.ok(open.indexOf('DemoGate(id)')<open.indexOf('PlaceZoneLimit('));
 assert.match(open,/price already beyond SL before entry/);
 assert.match(ea,/status=="EXPIRED";\}/);
});
