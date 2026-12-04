import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,readdirSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {parseSignalMessage} from '../worker/src/signal-adapters.mjs';
import {pipSize,pipSizesFromEnv,approximateLevels,levelDetail} from '../worker/src/pip-size.mjs';
import {AgentHub} from '../worker/src/agent-hub.mjs';
import {routeTelegramSignal} from '../site/src/signal-routing.mjs';
import {describeSignal,rejectionText} from '../site/src/signal-feedback.mjs';
import {signalDifferences} from '../site/src/telegram-image-signal.mjs';
import {riskRewardCheck} from '../site/src/signal-confirmation.mjs';
import {signalHistoryWidgetData} from '../site/src/telegram-signal-widget.mjs';

const NOW=Date.UTC(2026,11,4,9,0);
const LOTS={defaultLots:0.01};
const parse=(text,opts={})=>parseSignalMessage(text,NOW,{...LOTS,...opts});
const gold=v=>({value:v,unit:'pips',pip:0.1,price:+(v*0.1).toFixed(10)});

test('the three live Telegram messages: pips become distances, never prices',()=>{
 const a=parse('Gold buy now sl 30 pips tp 3761');
 assert.equal(a.ok,true,a.reason);
 assert.equal(a.signal.side,'BUY');assert.equal(a.signal.symbol,'XAUUSD');
 assert.equal(a.signal.order.stop_loss,null,'"30 pips" is never an absolute SL of 30');
 assert.deepEqual(a.signal.order.stop_loss_distance,gold(30));
 assert.deepEqual(a.signal.order.take_profits,[3761]);
 assert.equal(a.signal.order.take_profit_distances,undefined);

 const b=parse('Gold buy now sl 30 pips tp 30pips');
 assert.equal(b.ok,true,b.reason);
 assert.deepEqual(b.signal.order.stop_loss_distance,gold(30));
 assert.deepEqual(b.signal.order.take_profits,[null]);
 assert.deepEqual(b.signal.order.take_profit_distances,[gold(30)]);

 const c=parse('Gold long now Sl 40 pips Tp1 30pips');
 assert.equal(c.ok,true,c.reason);
 assert.equal(c.signal.side,'BUY');
 assert.deepEqual(c.signal.order.stop_loss_distance,gold(40));
 assert.deepEqual(c.signal.order.take_profit_distances,[gold(30)]);
});

test('short forms: sell/short, market/cmp, no spaces, colons, p/pip/pts/points, tp2/tp3, lists, Persian',()=>{
 const cases=[
  ['gold sell market sl30pips tp1 30p tp2 60p','SELL','XAUUSD',gold(30),[gold(30),gold(60)]],
  ['XAUUSD short cmp SL: 25 pip TP1: 20 pip TP2: 40 pip TP3: 80 pip','SELL','XAUUSD',gold(25),[gold(20),gold(40),gold(80)]],
  ['GOLD BUY @ market SL 30PIPS TP 50PIPS','BUY','XAUUSD',gold(30),[gold(50)]],
  ['xauusd buy now sl 300 points tp 500 pts','BUY','XAUUSD',{value:300,unit:'points'},[{value:500,unit:'points'}]],
  ['eurusd sell now sl 20 pips tp 30/60/90 pips','SELL','EURUSD',{value:20,unit:'pips',pip:0.0001,price:0.002},[30,60,90].map(v=>({value:v,unit:'pips',pip:0.0001,price:+(v*0.0001).toFixed(10)}))],
  ['USDJPY BUY NOW SL 15 pips TP 30 pips','BUY','USDJPY',{value:15,unit:'pips',pip:0.01,price:0.15},[{value:30,unit:'pips',pip:0.01,price:0.3}]],
  ['silver buy now sl 50 pips tp 100 pips','BUY','XAGUSD',{value:50,unit:'pips',pip:0.01,price:0.5},[{value:100,unit:'pips',pip:0.01,price:1}]],
  ['طلا خرید حد ضرر ۳۰ پیپ تارگت ۵۰ پیپ','BUY','XAUUSD',gold(30),[gold(50)]]
 ];
 for(const [text,side,symbol,sl,tps] of cases){
  const p=parse(text);
  assert.equal(p.ok,true,text+' -> '+p.reason);
  assert.equal(p.signal.side,side,text);assert.equal(p.signal.symbol,symbol,text);
  assert.equal(p.signal.order.stop_loss,null,text);
  assert.deepEqual(p.signal.order.stop_loss_distance,sl,text);
  assert.deepEqual(p.signal.order.take_profit_distances,tps,text);
  assert.ok(p.signal.order.take_profits.every(v=>v===null),text);
 }
});

test('mixed levels: SL in pips with TP prices, and TP pips with an SL price',()=>{
 const a=parse('gold sell now sl 40 pips tp1 3700 tp2 3690');
 assert.equal(a.ok,true,a.reason);
 assert.deepEqual(a.signal.order.take_profits,[3700,3690]);
 assert.deepEqual(a.signal.order.stop_loss_distance,gold(40));
 const b=parse('XAUUSD BUY 3750 SL 3740 TP1 30 pips TP2 3770');
 assert.equal(b.ok,true,b.reason);
 assert.equal(b.signal.order.stop_loss,3740);
 assert.deepEqual(b.signal.order.take_profits,[null,3770]);
 assert.deepEqual(b.signal.order.take_profit_distances,[gold(30),null]);
 assert.deepEqual(approximateLevels('BUY',b.signal.order),{entry:3750,stop_loss:3740,take_profits:[3753,3770]});
});

test('a bare number that cannot be a price is refused instead of delivered',()=>{
 const a=parse('Gold buy now sl 30 tp 3761');
 assert.deepEqual([a.ok,a.reason,a.detail],[false,'LEVEL_LOOKS_LIKE_PIPS','SL 30']);
 assert.match(rejectionText(a.reason,'en',a.detail),/LEVEL_LOOKS_LIKE_PIPS \(SL 30\)\nSL 30: This looks like pips, not a price\. Write it with a unit \(sl 30 pips/);
 assert.equal(parse('gold sell now sl 3800 tp 40').reason,'LEVEL_LOOKS_LIKE_PIPS');
 assert.equal(parse('gold buy sl 30 tp 60').reason,'LEVEL_LOOKS_LIKE_PIPS');
 assert.equal(parse('eurusd buy sl 30 tp 1.1050').detail,'SL 30');
 assert.equal(parse('XAUUSD BUY 3750 SL 30 TP 3770').detail,'SL 30');
 // Ordinary absolute signals are untouched.
 const ok=parse('XAUUSD SELL 3750 SL 3760 TP1 3740 TP2 3730');
 assert.equal(ok.ok,true);assert.equal(ok.signal.order.stop_loss,3760);assert.deepEqual(ok.signal.order.take_profits,[3740,3730]);
 assert.equal(ok.signal.order.stop_loss_distance,undefined);
});

test('existing safety rules still apply to distances',()=>{
 assert.equal(parse('gold buy now sl 30 pips sl 3700 tp 3761').reason,'DUPLICATE_STOP_LOSS');
 assert.equal(parse('gold buy now sl 30 pips tp1 60 pips tp2 30 pips').reason,'INVALID_TARGET_ORDER');
 assert.equal(parse('gold buy now sl 30 pips tp1 30 pips tp2 30 pips').reason,'DUPLICATE_TAKE_PROFIT_PRICE');
 assert.equal(parse('gold buy now sl 0 pips tp 30 pips').reason,'INVALID_STOP_LOSS');
 assert.equal(parse('gold buy now tp 30 pips').reason,'STOP_LOSS_REQUIRED');
 assert.equal(parse('gold buy now sl 30 pips').reason,'TP1_REQUIRED');
 assert.equal(parse('gold buy limit 3700 sl 30 pips tp 30 pips').reason,'PENDING_ORDER_REQUIRES_REVIEW');
 // With a stated entry the bridge checks geometry and order after conversion.
 assert.equal(parse('XAUUSD BUY 3750 SL 30 pips TP1 3752 TP2 10 pips').reason,'INVALID_TARGET_ORDER');
 assert.equal(parse('XAUUSD BUY 3750 SL 3755 TP 30 pips').reason,'INVALID_PRICE_GEOMETRY');
 assert.equal(parse('XAUUSD BUY 3750 SL 30000 pips TP 30 pips').reason,'DISTANCE_TOO_LARGE');
 // Against a zone, a pip offset is measured from the fill and must clear the zone.
 assert.equal(parse('BUY XAUUSD Entry 3740-3750 SL 50 pips TP 300 pips').reason,'INVALID_PRICE_GEOMETRY');
 const zone=parse('BUY XAUUSD Entry 3740-3750 SL 150 pips TP 300 pips');
 assert.equal(zone.ok,true,zone.reason);assert.deepEqual(zone.signal.order.entry_range,{min:3740,max:3750});
});

test('pip sizes: defaults per symbol class and deployment overrides',()=>{
 assert.equal(pipSize('XAUUSD'),0.1);assert.equal(pipSize('XAGUSD'),0.01);
 assert.equal(pipSize('EURUSD'),0.0001);assert.equal(pipSize('GBPJPY'),0.01);assert.equal(pipSize('USDJPY'),0.01);
 assert.equal(pipSize('US30'),1);assert.equal(pipSize('NAS100'),1);assert.equal(pipSize('BTCUSD'),1);assert.equal(pipSize('ETHUSD'),1);
 const overrides=pipSizesFromEnv({SIGNAL_PIP_SIZES:'{"xauusd":0.01,"bad":-1,"US30":"x"}'});
 assert.deepEqual(overrides,{XAUUSD:0.01});
 assert.equal(pipSizesFromEnv({SIGNAL_PIP_SIZES:'not json'}),null);
 const p=parse('Gold buy now sl 30 pips tp 3761',{pipSizes:overrides});
 assert.deepEqual(p.signal.order.stop_loss_distance,{value:30,unit:'pips',pip:0.01,price:0.3});
});

test('web/API simple JSON accepts pips as text or *_pips keys',()=>{
 const a=parseSignalMessage(JSON.stringify({symbol:'XAUUSD',side:'BUY',sl:'30 pips',tp1:3761}),NOW,LOTS);
 assert.equal(a.ok,true,a.reason);assert.deepEqual(a.signal.order.stop_loss_distance,gold(30));
 const b=parseSignalMessage(JSON.stringify({symbol:'XAUUSD',side:'SELL',sl_pips:30,tp1_pips:30,tp2_pips:60}),NOW,LOTS);
 assert.equal(b.ok,true,b.reason);assert.deepEqual(b.signal.order.take_profit_distances,[gold(30),gold(60)]);
 assert.equal(parseSignalMessage(JSON.stringify({symbol:'XAUUSD',side:'SELL',sl:3800,sl_pips:30,tp1:3700}),NOW,LOTS).reason,'DUPLICATE_STOP_LOSS');
 assert.equal(parseSignalMessage(JSON.stringify({symbol:'XAUUSD',side:'BUY',sl:30,tp1:3761}),NOW,LOTS).reason,'LEVEL_LOOKS_LIKE_PIPS');
});

test('bot reply shows the understood values',()=>{
 const a=parse('Gold buy now sl 30 pips tp 3761').signal;
 assert.equal(describeSignal(a,'en'),'Recognized: BUY XAUUSD\nEntry market · SL 30 pips (≈ entry − 3.00)\nTP 3761');
 const b=parse('gold sell market sl30pips tp1 30p tp2 60p').signal;
 assert.equal(describeSignal(b,'en'),'Recognized: SELL XAUUSD\nEntry market · SL 30 pips (≈ entry + 3.00)\nTP 30 pips (≈ entry − 3.00) / 60 pips (≈ entry − 6.00)');
 const c=parse('eurusd buy now sl 20 points tp 15 pips').signal;
 assert.equal(describeSignal(c,'en'),'Recognized: BUY EURUSD\nEntry market · SL 20 points (from fill)\nTP 15 pips (≈ entry + 0.00150)');
 const w=JSON.parse(signalHistoryWidgetData({normalized_json:JSON.stringify(b),received_at:'2026-12-04'}));
 assert.equal(w.empty,false);assert.equal(w.sl,'30 pips');assert.deepEqual(w.tps,['30 pips','60 pips']);
});

test('image cross-check and R:R checks understand distances',()=>{
 const caption=parse('Gold buy now sl 30 pips tp 3761').signal;
 assert.deepEqual(signalDifferences(caption,parse('Gold buy now sl 30 pips tp 3761').signal),[]);
 assert.deepEqual(signalDifferences(caption,parse('Gold buy now sl 40 pips tp 3761').signal),['SL']);
 assert.deepEqual(signalDifferences(parse('Gold buy now sl 30 pips tp 30 pips').signal,parse('Gold buy now sl 30 pips tp 60 pips').signal),['TP']);
 const rr=riskRewardCheck(parse('XAUUSD BUY 3750 SL 30 pips TP 90 pips').signal,3);
 assert.deepEqual([rr.ok,rr.actual],[true,3]);
});

test('hub sends distances only to EAs advertising pip-distance-v1, as price distance or broker points',()=>{
 const hub=new AgentHub({},{});
 const order={type:'MARKET',volume:{mode:'FIXED_LOTS',value:0.01},stop_loss:null,take_profits:[null,3790],stop_loss_distance:gold(30),take_profit_distances:[{value:250,unit:'points'},null]};
 const cmd={command_id:'c1',execution_mode:'dry_run',action:'OPEN',side:'BUY',symbol:'XAUUSD',correlation_tag:'abcdef123456',order,expires_at:null,source:{type:'telegram'}};
 const sent=[];const socket=caps=>({deserializeAttachment:()=>({role:'ea',capabilities:caps}),send:w=>sent.push(w)});
 assert.equal(hub.sendCommand(socket(['exit-policy-v1','entry-range-v1','manage-v2']),cmd),false,'EA 0.32.0 would read SL 0: never sent');
 assert.equal(hub.sendCommand({deserializeAttachment:()=>({role:'agent',capabilities:['pip-distance-v1']}),send(){}},cmd),false);
 assert.equal(hub.sendCommand(socket(['pip-distance-v1']),cmd),true);
 const wire=sent[0].split('|');
 assert.equal(wire[11],'0');assert.deepEqual(wire.slice(12,15),['0','3790','0']);
 assert.deepEqual(wire.slice(31),['3','250pt','0','0']);
 // Absolute signals keep working on older EAs and carry empty offsets.
 const abs={...cmd,order:{type:'MARKET',volume:{mode:'FIXED_LOTS',value:0.01},stop_loss:3740,take_profits:[3760]}};
 assert.equal(hub.sendCommand(socket([]),abs),true);
 assert.deepEqual(sent[1].split('|').slice(31),['0','0','0','0']);
});

test('EA converts offsets from the live fill before every existing check',()=>{
 const ea=readFileSync('mt5/DrFX_SignalBridge_EA.mq5','utf8');
 assert.match(ea,/#property version   "0\.320"/,'version bump to 0.33.0 happens at deploy time');
 assert.match(ea,/entry-range-v1,manage-v2,pip-distance-v1/);
 assert.match(ea,/string ApplySignalOffsets\(/);
 assert.match(ea,/double base=\(plan==1\)\?zoneLimit:current/);
 assert.match(ea,/if\(StringFind|int k=StringFind\(raw,"pt"\)/);
 const open=ea.slice(ea.indexOf('void HandleOpen('),ea.indexOf('void HandleManage('));
 const at=s=>{const i=open.indexOf(s);assert.ok(i>=0,s);return i;};
 assert.ok(at('SymbolInfoTick(sym,tick)')<at('ApplySignalOffsets('),'offsets use the live quote');
 for(const later of ['price already beyond SL before entry','target order invalid','price deviation too large','entry zone geometry invalid','LotsForRisk','StopsValid(','trade.Buy('])
  assert.ok(at('ApplySignalOffsets(')<at(later),later+' runs on converted prices');
 assert.ok(at('stop loss missing')<at('trade.Buy('));
 assert.ok(at('LevelPlausible(sl,current)')<at('trade.Buy('));
 assert.match(ea,/parts\[31\]/);assert.match(ea,/parts\[34\]/);
});

// ---- Routed end-to-end through the Telegram webhook ----
const digest=s=>createHash('sha256').update(s).digest('hex');
const CHAT=777;
function fixture(){
 const db=new DatabaseSync(':memory:');
 for(const dir of ['worker/migrations','site/migrations'])for(const name of readdirSync(dir).sort())db.exec(readFileSync(dir+'/'+name,'utf8'));
 const exec=(sql,...args)=>db.prepare(sql).run(...args);
 exec("INSERT INTO site_users (id,email,telegram_id) VALUES ('usr_a','a@example.test',?)",String(CHAT));
 exec("INSERT INTO agent_connections (id,tenant_id,token_sha256) VALUES ('ea_a','usr_a',?)",digest('agent'));
 exec("INSERT INTO ea_licenses (id,agent_id,token_sha256,plan,duration_modifier,account_login,account_server,activated_at,expires_at) VALUES ('lic_a','ea_a',?,'trial','+1 month','123','Demo','2026-01-01','2099-01-01 00:00:00')",digest('license'));
 exec("INSERT INTO site_licenses (user_id,agent_id,license_id,encrypted_code,nonce) VALUES ('usr_a','ea_a','lic_a','x','x')");
 exec("INSERT INTO member_signal_settings(user_id,telegram_chat_id,telegram_verified,telegram_to_mt5) VALUES ('usr_a',?,1,1)",String(CHAT));
 const calls=[],telegram=[];
 const prepared=(sql,args=[])=>({bind(...v){return prepared(sql,v)},async first(){return db.prepare(sql).get(...args)||null},async all(){return {results:db.prepare(sql).all(...args)}},async run(){const r=exec(sql,...args);return {success:true,meta:{changes:Number(r.changes)}}}});
 const env={DB:{prepare:sql=>prepared(sql)},TELEGRAM_BOT_TOKEN:'test-bot-token',
  AGENT_HUB:{idFromName:id=>id,get(){return {async fetch(req){calls.push(JSON.parse(await req.text()));return Response.json({delivered:1})}}}}};
 const realFetch=globalThis.fetch;
 globalThis.fetch=async(url,init={})=>{telegram.push({method:String(url).split('/').pop(),body:init.body?JSON.parse(init.body):null});return Response.json({ok:true,result:{message_id:1}});};
 const restore=()=>{globalThis.fetch=realFetch;db.close();};
 const feedback=()=>telegram.filter(t=>t.method==='sendWidget').map(t=>t.body.caption==='DrFXAi · Signal routing update'?JSON.stringify(t.body.chat_data):t.body.caption).join('\n');
 const reviews=()=>db.prepare('SELECT reason FROM signal_review_queue').all().map(r=>r.reason);
 return {env,calls,feedback,reviews,restore};
}
const msg=(id,text)=>({update_id:id,message:{message_id:id,date:Math.floor(Date.now()/1000),chat:{id:CHAT,type:'private'},from:{id:CHAT},text}});

test('Telegram: "Gold buy now sl 30 pips tp 3761" dispatches a 30-pip SL distance and replies with it',async()=>{
 const f=fixture();
 try{
  await routeTelegramSignal(msg(41,'Gold buy now sl 30 pips tp 3761'),f.env);
  assert.equal(f.calls.length,1);
  const o=f.calls[0].order;
  assert.equal(o.stop_loss,null);assert.deepEqual(o.stop_loss_distance,gold(30));assert.deepEqual(o.take_profits,[3761]);
  assert.match(f.feedback(),/Recognized: BUY XAUUSD\nEntry market · SL 30 pips \(≈ entry − 3\.00\)\nTP 3761/);
 }finally{f.restore();}
});

test('Telegram: bare "sl 30" with a real TP is refused, never dispatched',async()=>{
 const f=fixture();
 try{
  await routeTelegramSignal(msg(42,'Gold buy now sl 30 tp 3761'),f.env);
  assert.equal(f.calls.length,0);
  assert.deepEqual(f.reviews(),['LEVEL_LOOKS_LIKE_PIPS']);
  assert.match(f.feedback(),/LEVEL_LOOKS_LIKE_PIPS \(SL 30\)/);
 }finally{f.restore();}
});

test('Telegram: an EA without pip support is told to update instead of silently waiting',async()=>{
 const f=fixture();
 f.env.AGENT_HUB={idFromName:id=>id,get(){return {async fetch(){return Response.json({delivered:0,reason:'EA_UPDATE_REQUIRED'})}}}};
 try{
  await routeTelegramSignal(msg(43,'Gold long now Sl 40 pips Tp1 30pips'),f.env);
  assert.match(f.feedback(),/Status: PENDING · EA_UPDATE_REQUIRED/);
  assert.match(f.feedback(),/download the latest SignalBridge EA/);
 }finally{f.restore();}
});
