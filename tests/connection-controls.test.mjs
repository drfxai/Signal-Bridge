import {UI_RELEASE} from '../site/src/ui-release.mjs';
import {handleRequest as ingressHandle} from '../worker/src/index.mjs';
import {routeTelegramSignal,relayTradingView} from '../site/src/signal-routing.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,readdirSync} from 'node:fs';
import {createHash} from 'node:crypto';
import handler from '../site/src/worker.mjs';
import {AgentHub} from '../worker/src/agent-hub.mjs';
import {demoReadiness,makeConnectionTest} from '../site/src/execution-control.mjs';
const digest=s=>createHash('sha256').update(s).digest('hex');
function fixture(){
 const db=new DatabaseSync(':memory:');
 for(const dir of ['worker/migrations','site/migrations'])for(const name of readdirSync(dir).sort())db.exec(readFileSync(dir+'/'+name,'utf8'));
 const exec=(sql,...args)=>db.prepare(sql).run(...args);
 const token='a'.repeat(43),other='b'.repeat(43);
 for(const [id,session] of [['usr_a',token],['usr_b',other]]){
  exec('INSERT INTO site_users (id,email) VALUES (?,?)',id,id+'@example.test');
  exec("INSERT INTO site_sessions (token_hash,user_id,expires_at) VALUES (?,?,'2099-01-01')",digest(session),id);
 }
 exec("INSERT INTO agent_connections (id,tenant_id,token_sha256) VALUES ('ea_a','usr_a',?)",digest('agent'));
 exec("INSERT INTO ea_licenses (id,agent_id,token_sha256,plan,duration_modifier,account_login,account_server,activated_at,expires_at) VALUES ('lic_a','ea_a',?,'trial','+1 month','123','Demo','2026-01-01','2099-01-01 00:00:00')",digest('license'));
 exec("INSERT INTO site_licenses (user_id,agent_id,license_id,encrypted_code,nonce) VALUES ('usr_a','ea_a','lic_a','placeholder','placeholder')");
 const calls=[];
 const snapshot={agent_id:'ea_a',client_type:'ea',terminal_online:true,account:{login:'123',server:'Demo',mode:'DEMO'},last_seen_at:new Date().toISOString(),capabilities:['timed-test-v1']};
 function prepared(sql,args=[]){return {bind(...values){return prepared(sql,values)},async first(){return db.prepare(sql).get(...args)||null},async all(){return {results:db.prepare(sql).all(...args)}},async run(){const r=exec(sql,...args);return {success:true,meta:{changes:Number(r.changes)}}}}}
 const env={DB:{prepare:sql=>prepared(sql),async batch(stmts){db.exec('BEGIN');try{const result=[];for(const s of stmts)result.push(await s.run());db.exec('COMMIT');return result}catch(e){db.exec('ROLLBACK');throw e}}},LICENSE_VAULT_KEY:Buffer.alloc(32,7).toString('base64'),AGENT_HUB:{idFromName:id=>id,get(id){assert.equal(id,'ea_a');return {async fetch(req){if(new URL(req.url).pathname==='/snapshot')return Response.json({clients:[snapshot]});calls.push(await req.json());return Response.json({delivered:1})}}}}};
 const request=(path,body,session=token)=>handler.fetch(new Request('https://drfx.company'+path,{method:body===undefined?'GET':'POST',headers:{cookie:'__Host-drfx_session='+session,origin:'https://drfx.company','content-type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})}),env);
 return {db,env,request,calls,snapshot,other};
}
test('demo readiness requires active unexpired license, fresh socket, demo and timed capability',()=>{
 const ready={license:'active',agent_status:'active',license_unexpired:true,fresh:true,live_socket_verified:true,terminal_online:true,mt5_mode:'DEMO',capabilities:['timed-test-v1']};
 assert.equal(demoReadiness(ready,{timedTest:true}),null);
 for(const patch of [{license:'revoked'},{license_unexpired:false},{fresh:false},{terminal_online:false},{mt5_mode:'LIVE'},{capabilities:[]}])assert.ok(demoReadiness({...ready,...patch},{timedTest:true}));
 const s=makeConnectionTest('t',0);assert.equal(s.action,'TEST');assert.equal(s.order.volume.value,0.01);assert.equal(Date.parse(s.expires_at),15000);
});
test('test confirmation and tenant ownership enforced before dispatch',async()=>{
 const f=fixture();assert.equal((await f.request('/api/connection/test-demo',{})).status,400);
 assert.equal((await f.request('/api/connection/test-demo',{confirm:true},f.other)).status,409);
 assert.equal(f.calls.length,0);f.db.close();
});
test('confirmed test persists exact command, blocks concurrent test and isolates status',async()=>{
 const f=fixture();const response=await f.request('/api/connection/test-demo',{confirm:true});assert.equal(response.status,202);
 const result=await response.json();assert.equal(f.calls.length,1);const cmd=f.calls[0];
 assert.equal(cmd.action,'TEST');assert.equal(cmd.side,'BUY');assert.equal(cmd.symbol,'XAUUSD');assert.equal(cmd.order.volume.value,0.01);assert.equal(cmd.command_id,result.command_id);
 assert.equal(f.db.prepare('SELECT status FROM connection_tests').get().status,'ARMED');
 assert.equal((await f.request('/api/connection/test-status?id='+result.test_id,undefined,f.other)).status,404);
 assert.equal((await f.request('/api/connection/test-status?id='+result.test_id)).status,200);
 assert.equal((await f.request('/api/connection/test-demo',{confirm:true})).status,429);
 f.db.exec('DELETE FROM site_rate_limits');assert.equal((await f.request('/api/connection/test-demo',{confirm:true})).status,409);assert.equal(f.calls.length,1);f.db.close();
});
test('offline, stale, live and old EA cannot create a trading command',async()=>{
 for(const patch of [{terminal_online:false},{last_seen_at:'2000-01-01T00:00:00Z'},{capabilities:[]},{account:{login:'123',server:'Demo',mode:'LIVE'}}]){
  const f=fixture();Object.assign(f.snapshot,patch);assert.equal((await f.request('/api/connection/test-demo',{confirm:true})).status,409);assert.equal(f.calls.length,0);f.db.close();
 }
});
test('webhook mode requires confirmation and demo account, permits safe disable offline',async()=>{
 const f=fixture();assert.equal((await f.request('/api/webhook/create',{})).status,201);
 assert.equal((await f.request('/api/webhook/mode',{mode:'live'})).status,400);
 assert.equal((await f.request('/api/webhook/mode',{mode:'demo_execute'})).status,400);
 assert.equal((await f.request('/api/webhook/mode',{mode:'demo_execute',confirm:true})).status,200);
 assert.equal(f.db.prepare('SELECT delivery_mode FROM ingress_connections').get().delivery_mode,'demo_execute');
 f.snapshot.terminal_online=false;
 assert.equal((await f.request('/api/webhook/mode',{mode:'demo_execute',confirm:true})).status,409);
 assert.equal((await f.request('/api/webhook/mode',{mode:'dry_run'})).status,200);
 assert.equal((await f.request('/api/webhook/mode',{mode:'dry_run'},f.other)).status,404);f.db.close();
});
test('durable test close is independent from entry receipt and cannot be overwritten by late OPEN',async()=>{
 const f=fixture();const response=await f.request('/api/connection/test-demo',{confirm:true});const {command_id}=await response.json();
 const sent=[];const hub=new AgentHub({},f.env);const ws={send:s=>sent.push(s)};const a={role:'ea',agentId:'ea_a'};
 await hub.handleEaMessage(ws,'TEST_STATUS|'+command_id+'|CLOSED||broker exit confirmed',a);
 await hub.handleEaMessage(ws,'TEST_STATUS|'+command_id+'|OPEN||late report',a);
 assert.equal(f.db.prepare('SELECT status FROM connection_tests').get().status,'CLOSED');
 assert.equal(f.db.prepare('SELECT status FROM commands').get().status,'DELIVERED');
 await hub.handleEaMessage(ws,'TEST_STATUS|'+command_id+'|REJECTED||wrong agent',{role:'ea',agentId:'someone_else'});
 assert.equal(f.db.prepare('SELECT status FROM connection_tests').get().status,'CLOSED');f.db.close();
});
test('EA timed recovery runs before blocking cloud reconnect and is persisted before broker submission',()=>{
 const mq=readFileSync('mt5/DrFX_SignalBridge_EA.mq5','utf8');
 const tick=mq.slice(mq.indexOf('void OnTimer()'));assert.ok(tick.indexOf('CloseTimedTest();')<tick.indexOf('EnsureCloud();'));
 const start=mq.slice(mq.indexOf('void HandleTimedTest('),mq.indexOf('void HandleCommand('));assert.ok(start.indexOf('SaveTimedTest()')<start.indexOf('trade.Buy('));
 assert.match(mq,/trade\.PositionClose\(ticket\)/);assert.match(mq,/HistorySelectByPosition/);assert.match(mq,/HELLO_ACK"\|\|p\[0\]=="HB_ACK/);assert.match(mq,/LicenseRemaining/);
 assert.match(mq,/if\(TimedTestActive\(\)\)g_testDeadlineTick=GetTickCount64\(\)/);
 assert.match(mq,/CloseTimedTest\(\);if\(!TimedTestActive\(\)\)EnsureCloud\(\)/);
});

test('license heartbeat refreshes expiry and rejects corrupted expiry dates',async()=>{
 const f=fixture(),hub=new AgentHub({},f.env);
 const a={role:'ea',agentId:'ea_a',licenseId:'lic_a',licenseHash:digest('license'),account:{login:'123',server:'Demo'}};
 assert.equal(await hub.licenseIsValid(a),true);assert.equal(a.licenseExpires,'2099-01-01 00:00:00');
 f.db.prepare("UPDATE ea_licenses SET expires_at='2099-02-01 00:00:00'").run();assert.equal(await hub.licenseIsValid(a),true);assert.equal(a.licenseExpires,'2099-02-01 00:00:00');
 f.db.prepare("UPDATE ea_licenses SET expires_at='invalid'").run();assert.equal(await hub.licenseIsValid(a),false);f.db.close();
});

test('failed preflight does not consume the test rate-limit budget',async()=>{
 const f=fixture();f.snapshot.capabilities=[];
 assert.equal((await f.request('/api/connection/test-demo',{confirm:true})).status,409);
 assert.equal(f.db.prepare('SELECT count(*) AS n FROM site_rate_limits').get().n,0);
 f.snapshot.capabilities=['timed-test-v1'];
 assert.equal((await f.request('/api/connection/test-demo',{confirm:true})).status,202);f.db.close();
});
test('missing site-to-ingress hub binding is reported explicitly without dispatch',async()=>{
 const f=fixture();delete f.env.AGENT_HUB;
 const response=await f.request('/api/connection/test-demo',{confirm:true});assert.equal(response.status,503);
 assert.equal((await response.json()).error,'EA_HUB_NOT_CONFIGURED');assert.equal(f.calls.length,0);
 const config=await (await f.request('/api/config')).json();assert.equal(config.ea_hub,false);assert.equal(config.release,UI_RELEASE);f.db.close();
});

test('v2 DEMO test is explicitly account-bound with dedicated execution mode',async()=>{
 const f=fixture();f.snapshot.capabilities=['timed-test-v2'];
 const body={confirm:true,account_mode:'DEMO',account_login:'123',account_server:'Demo'};
 assert.equal((await f.request('/api/connection/test',{...body,account_login:'wrong'})).status,409);
 const response=await f.request('/api/connection/test',body);assert.equal(response.status,202);
 assert.equal(f.calls[0].execution_mode,'test_execute');assert.deepEqual(f.calls[0].test_account,{mode:'DEMO',login:'123',server:'Demo'});
 assert.equal(f.db.prepare('SELECT account_mode FROM connection_tests').get().account_mode,'DEMO');f.db.close();
});
test('LIVE test requires live capability, exact account identity and explicit separate confirmation',async()=>{
 const f=fixture();f.snapshot.account.mode='LIVE';f.snapshot.capabilities=['live-test-v2'];
 const body={confirm:true,account_mode:'LIVE',account_login:'123',account_server:'Demo'};
 assert.equal((await f.request('/api/connection/test',body)).status,400);
 assert.equal(f.calls.length,0);assert.equal(f.db.prepare('SELECT count(*) AS n FROM site_rate_limits').get().n,0);
 assert.equal((await f.request('/api/connection/test',{...body,confirm_live:'CONFIRM LIVE TEST'})).status,202);
 assert.equal(f.calls[0].test_account.mode,'LIVE');assert.equal(f.calls[0].execution_mode,'test_execute');
 assert.equal((await f.request('/api/webhook/mode',{mode:'demo_execute',confirm:true})).status,409);f.db.close();
});
test('LIVE test capability cannot be substituted with demo or legacy support',async()=>{
 for(const caps of [['timed-test-v1'],['timed-test-v2'],[]]){
  const f=fixture();f.snapshot.account.mode='LIVE';f.snapshot.capabilities=caps;
  assert.equal((await f.request('/api/connection/test',{confirm:true,account_mode:'LIVE',account_login:'123',account_server:'Demo',confirm_live:'CONFIRM LIVE TEST'})).status,409);assert.equal(f.calls.length,0);f.db.close();
 }
});

test('new EA test configuration comes from authenticated telemetry, never request overrides',async()=>{
 const f=fixture();f.snapshot.capabilities=['timed-test-v2','test-config-v1'];Object.assign(f.snapshot.account,{test_symbol:'EURUSD.p',test_lots:0.02});
 const r=await f.request('/api/connection/test',{confirm:true,account_mode:'DEMO',account_login:'123',account_server:'Demo',test_symbol:'EURUSD.p',test_lots:0.02,symbol:'GBPUSD',lots:1});
 assert.equal(r.status,202);assert.equal(f.calls[0].symbol,'EURUSD.p');assert.equal(f.calls[0].order.volume.value,0.02);f.db.close();
});
test('drawdown HIT prevents test dispatch and invalid configured lots do not consume budget',async()=>{
 for(const patch of [{risk:{state:'HIT'}},{test_symbol:'EURUSD',test_lots:-1}]){
  const f=fixture();f.snapshot.capabilities=['timed-test-v2','test-config-v1'];Object.assign(f.snapshot.account,{test_symbol:'EURUSD',test_lots:0.01},patch);
  const r=await f.request('/api/connection/test',{confirm:true,account_mode:'DEMO',account_login:'123',account_server:'Demo'});assert.equal(r.status,409);assert.equal(f.calls.length,0);assert.equal(f.db.prepare('SELECT count(*) AS n FROM site_rate_limits').get().n,0);f.db.close();
 }
});
test('risk reset requires user consent, tenant account binding and exact HIT generation',async()=>{
 const f=fixture();f.snapshot.capabilities=['risk-v1'];f.snapshot.account.risk={state:'HIT',hit_id:'12345'};
 const b={confirm:true,hit_id:'12345',account_login:'123',account_server:'Demo'};
 assert.equal((await f.request('/api/risk/reset',{})).status,400);
 assert.equal((await f.request('/api/risk/reset',b,f.other)).status,409);
 for(const patch of [{hit_id:'old'},{account_login:'999'},{account_server:'Other'}])assert.equal((await f.request('/api/risk/reset',{...b,...patch})).status,409);
 assert.equal(f.calls.length,0);assert.equal((await f.request('/api/risk/reset',b)).status,200);assert.equal(f.calls.length,1);assert.equal(f.calls[0].agent_id,'ea_a');f.db.close();
});
test('hub reset sends a short-lived bound non-trading control and rejects stale HIT',async()=>{
 const f=fixture(),sent=[];let a={role:'ea',agentId:'ea_a',licenseId:'lic_a',licenseHash:digest('license'),lastSeenAt:new Date().toISOString(),capabilities:['risk-v1'],account:{login:'123',server:'Demo',risk:{state:'HIT',hit_id:'12345'}}};
 const ws={readyState:1,deserializeAttachment:()=>a,send:x=>sent.push(x)};globalThis.WebSocket??={OPEN:1};const hub=new AgentHub({getWebSockets:()=>[ws]},f.env);
 const req=b=>new Request('https://hub/risk-reset',{method:'POST',body:JSON.stringify(b)}),b={agent_id:'ea_a',account_login:'123',account_server:'Demo',hit_id:'12345'};
 assert.equal((await hub.fetch(req({...b,hit_id:'old'}))).status,409);assert.equal(sent.length,0);
 assert.equal((await hub.fetch(req(b))).status,202);assert.match(sent[0],/^RISK_RESET\|[^|]+\|123\|Demo\|CONFIRM\|12345\|\d+$/);assert.ok(Number(sent[0].split('|')[6])<=Date.now()+15000);a.account.risk.state='READY';assert.equal((await hub.fetch(req(b))).status,409);f.db.close();
});
test('EA configuration changes after browser confirmation require fresh consent',async()=>{
 const f=fixture();f.snapshot.capabilities=['timed-test-v2','test-config-v1'];Object.assign(f.snapshot.account,{test_symbol:'GBPUSD',test_lots:0.01});
 const r=await f.request('/api/connection/test',{confirm:true,account_mode:'DEMO',account_login:'123',account_server:'Demo',test_symbol:'EURUSD',test_lots:0.01});
 assert.equal(r.status,409);assert.equal((await r.json()).error,'TEST_SETTINGS_CHANGED');assert.equal(f.calls.length,0);f.db.close();
});

test('member policy settings are tenant scoped and route activation requires verification',async()=>{
 const f=fixture();const initial=await (await f.request('/api/member/settings')).json();assert.equal(initial.settings.policy.tp1,'BE');
 const body={policy:{tp1:'BE',tp2:'OFF',tp3:'CLOSE',partial_percent:50,be_buffer_points:5},default_lots:0.01,tv_to_telegram:false,telegram_to_mt5:false};
 assert.equal((await f.request('/api/member/settings',body)).status,200);assert.equal(f.db.prepare('SELECT count(*) AS n FROM member_signal_settings WHERE user_id=\'usr_b\'').get().n,0);
 assert.equal((await f.request('/api/member/settings',{...body,telegram_to_mt5:true,confirm:true})).status,409);
 const r=await f.request('/api/connection/test',{confirm:true,account_mode:'DEMO',account_login:'123',account_server:'Demo'});assert.equal(r.status,409);f.db.close();
});
test('report reset requires updated EA and confirmation, never modifies daily drawdown',async()=>{
 const f=fixture();assert.equal((await f.request('/api/member/report/reset',{})).status,400);assert.equal((await f.request('/api/member/report/reset',{confirm:true})).status,409);f.snapshot.capabilities.push('reports-v1');
 assert.equal((await f.request('/api/member/report/reset',{confirm:true},f.other)).status,409);assert.equal((await f.request('/api/member/report/reset',{confirm:true})).status,200);assert.equal(f.calls[0].agent_id,'ea_a');assert.equal(f.db.prepare('SELECT count(*) AS n FROM member_signal_settings').get().n,0);f.db.close();
});
test('target lifecycle events are account-scoped, deduplicated and acknowledged after durable storage',async()=>{
 const f=fixture(),sent=[];let attached;const ws={send:x=>sent.push(x),serializeAttachment:a=>{attached=a}};const a={role:'ea',agentId:'ea_a',tenantId:'usr_a',licenseId:'lic_a',licenseHash:digest('license'),account:{login:'123',server:'Demo'}};const hub=new AgentHub({},f.env);
 await hub.handleEaMessage(ws,'TARGET_EVENT|abcdef123456|0|2|1',a);await hub.handleEaMessage(ws,'TARGET_EVENT|abcdef123456|0|2|1',a);
 assert.equal(f.db.prepare('SELECT count(*) AS n FROM position_events').get().n,1);assert.equal(f.db.prepare('SELECT user_id FROM position_events').get().user_id,'usr_a');assert.equal(sent.at(-1),'EVENT_ACK|abcdef123456|0|2');
 await hub.handleEaMessage(ws,'TARGET_EVENT|bad|0|2|1',a);assert.equal(f.db.prepare('SELECT count(*) AS n FROM position_events').get().n,1);f.db.close();
});
test('authorized Telegram route preserves owner and deduplicates replies, unknown messages go to review',async()=>{
 const f=fixture();await f.request('/api/webhook/create',{});await f.request('/api/webhook/mode',{mode:'demo_execute',confirm:true});
 f.db.prepare("INSERT INTO member_signal_settings(user_id,telegram_chat_id,telegram_verified,telegram_to_mt5) VALUES ('usr_a','-100123',1,1)").run();f.db.prepare("UPDATE site_users SET telegram_id='9' WHERE id='usr_a'").run();
 const update={update_id:1,message:{message_id:20,date:Math.floor(Date.now()/1000),chat:{id:-100123},from:{id:9},text:'BUY GOLD\nSL: 2300\nTP1: 2350\nTP2: 2360'}};
 assert.equal((await routeTelegramSignal(update,f.env)).status,200);assert.equal(f.calls.length,1);assert.equal(f.calls[0].tenant_id,'usr_a');assert.equal(f.calls[0].execution_mode,'demo_execute');
 await routeTelegramSignal(update,f.env);assert.equal(f.calls.length,1);
 await routeTelegramSignal({...update,message:{...update.message,message_id:21,text:'TP1 HIT',reply_to_message:{message_id:20}}},f.env);assert.equal(f.calls.length,2);assert.equal(f.calls[1].action,'MANAGE');assert.equal(f.calls[1].correlation_id,f.calls[0].correlation_id);
 await routeTelegramSignal({...update,message:{...update.message,message_id:22,text:'maybe buy gold later'}},f.env);assert.equal(f.calls.length,2);assert.equal(f.db.prepare('SELECT count(*) AS n FROM signal_review_queue').get().n,1);
 assert.equal(await routeTelegramSignal({...update,message:{...update.message,chat:{id:-999}}},f.env),null);assert.equal(f.calls.length,2);f.db.close();
});
test('TradingView Telegram outbox sends only authorized persisted signals, deduplicates and never blindly retries uncertain delivery',async()=>{
 const f=fixture(),token='c'.repeat(43);f.db.prepare("INSERT INTO ingress_connections(id,tenant_id,provider,token_sha256,agent_id) VALUES ('relay_c','usr_a','tradingview',?,'ea_a')").run(digest(token));f.db.prepare("INSERT INTO member_signal_settings(user_id,telegram_chat_id,telegram_verified,tv_to_telegram) VALUES ('usr_a','123',1,1)").run();
 const signal={side:'BUY',symbol:'XAUUSD',order:{volume:{value:0.01},stop_loss:2300,take_profits:[2350,2360]}};
 for(const id of ['relay_s1','relay_s2'])f.db.prepare("INSERT INTO received_signals(id,tenant_id,connection_id,external_signal_id,payload_sha256,normalized_json,received_at,expires_at) VALUES (?,'usr_a','relay_c',?,?,?,CURRENT_TIMESTAMP,'2099-01-01')").run(id,id,digest(id),JSON.stringify(signal));
 f.env.TELEGRAM_BOT_TOKEN='fixture-not-a-secret';let sends=0,uncertain=false;const original=globalThis.fetch;globalThis.fetch=async(url,options)=>{sends++;assert.match(url,/api.telegram.org/);assert.equal(JSON.parse(options.body).chat_id,'123');if(uncertain)throw Error('simulated dropped reply');return Response.json({ok:true,result:{message_id:42}})};
 const request=(id,key=token)=>new Request('https://member/internal/signal-relay',{method:'POST',headers:{authorization:'Bearer '+key},body:JSON.stringify({signal_id:id})});
 try{await relayTradingView(request('relay_s1','d'.repeat(43)),f.env);assert.equal(sends,0);await relayTradingView(request('relay_s1'),f.env);await relayTradingView(request('relay_s1'),f.env);assert.equal(sends,1);assert.equal(f.db.prepare("SELECT status FROM telegram_signal_outbox WHERE signal_id='relay_s1'").get().status,'SENT');uncertain=true;await relayTradingView(request('relay_s2'),f.env);await relayTradingView(request('relay_s2'),f.env);assert.equal(sends,2);assert.equal(f.db.prepare("SELECT status FROM telegram_signal_outbox WHERE signal_id='relay_s2'").get().status,'UNKNOWN');assert.equal(f.calls.length,0);}finally{globalThis.fetch=original;f.db.close();}
});
test('TradingView labeled text and simple JSON require stable IDs and deduplicate actual command creation',async()=>{
 const f=fixture();const {webhook}=await (await f.request('/api/webhook/create',{})).json();
 const send=(body,type='text/plain')=>ingressHandle(new Request(webhook.webhook_url,{method:'POST',headers:{'content-type':type},body}),f.env);
 const text='ID: text-test-1\nBUY GOLD\nSL: 2300\nTP1: 2350\nTP2: 2360';assert.equal((await send(text)).status,202);assert.equal(f.calls.length,1);assert.equal((await send(text)).status,200);assert.equal(f.calls.length,1);
 assert.equal((await send(text.replace('ID: text-test-1\n',''))).status,422);assert.equal(f.calls.length,1);
 assert.equal((await send(JSON.stringify({id:'json-test-2',side:'BUY',symbol:'GOLD',sl:2300,tp:[2350,2360]}),'application/json')).status,202);assert.equal(f.calls.length,2);f.db.close();
});
test('failed durable writes never acknowledge policy synchronization or retire target events',async()=>{
 const f=fixture(),sent=[];const prepare=f.env.DB.prepare;f.env.DB.prepare=sql=>{const real=prepare(sql);if(!sql.startsWith('INSERT INTO position_events')&&!sql.startsWith('INSERT INTO member_signal_settings'))return real;return {bind(){return this},async run(){return {success:false}}}};
 const a={role:'ea',agentId:'ea_a',tenantId:'usr_a',licenseId:'lic_a',licenseHash:digest('license'),account:{login:'123',server:'Demo'}},ws={send:s=>sent.push(s),serializeAttachment(){}};const hub=new AgentHub({},f.env);
 await hub.handleEaMessage(ws,'TARGET_EVENT|abcdef123456|0|2|1',a);assert.equal(sent.length,0);
 await hub.handleEaMessage(ws,'POLICY_UPDATE|BE|CLOSE|OFF|50|0',a);assert.deepEqual(sent,['POLICY_REJECTED']);assert.equal(a.policySignature,undefined);f.db.close();
});


test('latest broker test is tenant-scoped, read-only and explains symbol rejection',async()=>{
 const f=fixture();
 f.db.prepare("INSERT INTO connection_tests (id,user_id,agent_id,status,detail) VALUES ('test_old','usr_a','ea_a','CLOSED','broker history confirms test exit')").run();
 f.db.prepare("INSERT INTO connection_tests (id,user_id,agent_id,status,detail) VALUES ('test_new','usr_a','ea_a','REJECTED','TEST_SYMBOL_NOT_FOUND: set InpTestSymbol to your broker gold symbol')").run();
 const count=f.calls.length;
 const response=await f.request('/api/connection/test-last');
 assert.equal(response.status,200);
 const result=await response.json();
 assert.equal(result.test.status,'REJECTED');
 assert.match(result.test.detail,/TEST_SYMBOL_NOT_FOUND/);
 assert.equal(f.calls.length,count,'status checks must not dispatch trading commands');
 const second=await f.request('/api/connection/test-last',undefined,f.other);
 assert.equal(second.status,200);
 assert.equal((await second.json()).test,null,'a separate user cannot inspect another user test');
 f.db.close();
});
test('EA gold-symbol resolver uses only broker verified XAUUSD contracts and fails ambiguous markets',()=>{
 const ea=readFileSync('mt5/DrFX_SignalBridge_EA.mq5','utf8');
 assert.match(ea,/string ResolveTestSymbol\(string &reason\)/);
 assert.match(ea,/string chart=Symbol\(\)/);
 assert.match(ea,/SymbolInfoString\(chart,SYMBOL_CURRENCY_BASE\)=="XAU"/);
 assert.match(ea,/SymbolInfoString\(chart,SYMBOL_CURRENCY_PROFIT\)=="USD"/);
 assert.match(ea,/SYMBOL_TRADE_MODE_FULL\|\|chartMode==SYMBOL_TRADE_MODE_LONGONLY/);
 assert.match(ea,/if\(matches==1&&SymbolSelect\(candidate,true\)\)return candidate/);
 assert.match(ea,/TEST_SYMBOL_AMBIGUOUS/);
 assert.match(ea,/InpTestSymbol to EXACT Market Watch symbol/);
 assert.match(ea,/if\(HasAnyPositionOnSymbol\(sym\)\)/);
 assert.match(ea,/g_testDeadlineTick=GetTickCount64\(\)\+5000/);
 assert.match(ea,/trade\.PositionClose\(ticket\)/);
});
test('portal offers persisted actionable symbol-fix guidance without submitting another order',async()=>{
 const {EXECUTION_JS} = await import('../site/src/portal-execution.mjs');
 assert.doesNotThrow(()=>new Function(EXECUTION_JS));
 assert.match(EXECUTION_JS,/function testSymbolGuidance\(result\)/);
 assert.match(EXECUTION_JS,/testSymbolFix/);
 assert.match(EXECUTION_JS,/latestTestForUser/);
 assert.match(EXECUTION_JS,/\/api\/connection\/test-last/);
 assert.match(EXECUTION_JS,/InpTestSymbol/);
 assert.match(EXECUTION_JS,/Market Watch/);
});

test('configured owner email and Telegram sessions share route switches and annual license without merging accounts',async()=>{
 const f=fixture();
 try{
  f.db.exec("UPDATE site_users SET email=NULL,telegram_id='123456789',telegram_name='Owner',role='admin',plan='annual' WHERE id='usr_a'; UPDATE site_users SET role='admin' WHERE id='usr_b'; UPDATE ea_licenses SET plan='annual' WHERE id='lic_a'");
  f.env.ADMIN_EMAIL='usr_b@example.test';f.env.ADMIN_TELEGRAM_ID='123456789';
  f.db.exec("INSERT INTO member_signal_settings(user_id,telegram_chat_id,telegram_verified,tv_to_telegram,telegram_to_mt5) VALUES ('usr_a','123456789',1,1,1); INSERT INTO member_signal_settings(user_id,tv_to_telegram,telegram_to_mt5) VALUES ('usr_b',0,0)");
  const web=await (await f.request('/api/account',undefined,f.other)).json(),mini=await (await f.request('/api/account')).json();
  assert.equal(web.account.id,mini.account.id);assert.equal(web.account.id,'usr_a');assert.equal(web.signalbridge.plan,'annual');assert.equal(web.account.email,'usr_b@example.test');
  const settings=await (await f.request('/api/member/settings',undefined,f.other)).json();assert.equal(settings.settings.telegram_verified,true);
  for(const enabled of [false,true]){
   const response=await f.request('/api/member/settings',{...settings.settings,tv_to_telegram:enabled,telegram_to_mt5:enabled,confirm:true},f.other);assert.equal(response.status,200);
   const same=await (await f.request('/api/member/settings')).json();assert.equal(same.settings.tv_to_telegram,enabled);assert.equal(same.settings.telegram_to_mt5,enabled);
  }
  assert.equal(f.db.prepare("SELECT tv_to_telegram FROM member_signal_settings WHERE user_id='usr_b'").get().tv_to_telegram,0);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM site_users').get().n,2);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM site_licenses').get().n,1);
  assert.equal((await f.request('/api/auth/logout',{},f.other)).status,200);assert.equal((await f.request('/api/member/settings',undefined,f.other)).status,401);assert.equal((await f.request('/api/member/settings')).status,200);
 }finally{f.db.close()}
});
test('matching owner email alone cannot give an ordinary account access to the Telegram owner',async()=>{
 const f=fixture();try{
  f.db.exec("UPDATE site_users SET telegram_id='123456789',role='admin' WHERE id='usr_a'");f.env.ADMIN_EMAIL='usr_b@example.test';f.env.ADMIN_TELEGRAM_ID='123456789';
  const r=await (await f.request('/api/account',undefined,f.other)).json();assert.equal(r.account.id,'usr_b');assert.equal(r.signalbridge,null);
 }finally{f.db.close()}
});

test('signal inspector exposes only the signed-in tenant trade fields, never raw payload credentials',async()=>{
 const f=fixture();try{
  const payload=JSON.stringify({symbol:'XAUUSD',side:'BUY',order:{entry:{price:2671.2},stop_loss:2667,take_profits:[2675,2679],volume:{value:.01}},webhook_secret:'MUST_NOT_APPEAR'});
  for(const [id,user] of [['inspect_a','usr_a'],['inspect_b','usr_b']])f.db.prepare("INSERT INTO commands(id,tenant_id,source_type,agent_id,execution_mode,payload_json) VALUES (?,?,'tradingview','ea_a','dry_run',?)").run(id,user,payload);
  const response=await f.request('/api/member/report'),data=await response.json();assert.equal(response.status,200);assert.equal(data.commands.length,1);assert.equal(data.commands[0].id,'inspect_a');assert.equal(data.commands[0].entry,2671.2);assert.equal(data.commands[0].sl,2667);assert.equal(data.commands[0].tp1,2675);assert.equal(data.commands[0].tp2,2679);assert.ok(data.commands[0].updated_at);assert.ok(!JSON.stringify(data).includes('MUST_NOT_APPEAR'));assert.ok(!JSON.stringify(data).includes('payload_json'));
 }finally{f.db.close()}
});

test('Telegram re-verification preserves explicitly enabled routes only for the same verified chat',async()=>{
 const f=fixture();
 try{
  f.db.exec("UPDATE site_users SET telegram_id='123456789' WHERE id='usr_a'");
  f.db.exec("INSERT INTO member_signal_settings(user_id,telegram_chat_id,telegram_verified,tv_to_telegram,telegram_to_mt5) VALUES ('usr_a','123456789',1,1,1)");
  const same=await f.request('/api/member/telegram/verify',{chat_id:'123456789'});
  assert.equal(same.status,200);
  assert.deepEqual([(await same.json()).settings.tv_to_telegram,f.db.prepare("SELECT telegram_to_mt5 FROM member_signal_settings WHERE user_id='usr_a'").get().telegram_to_mt5],[true,1]);
  f.db.exec("UPDATE member_signal_settings SET telegram_chat_id='-100987654321',telegram_verified=1,tv_to_telegram=1,telegram_to_mt5=1 WHERE user_id='usr_a'");
  const changed=await f.request('/api/member/telegram/verify',{chat_id:'123456789'});
  assert.equal(changed.status,200);
  const settings=(await changed.json()).settings;
  assert.equal(settings.telegram_verified,true);
  assert.equal(settings.tv_to_telegram,false);
  assert.equal(settings.telegram_to_mt5,false);
 }finally{f.db.close()}
});

test('Check Connection reports live Algo Trading and broker symbol checks without dispatch',async()=>{
 const f=fixture();
 try{
  const hub=new AgentHub({getWebSockets:()=>[]},f.env);
  const a={role:'ea',agentId:'ea_a',tenantId:'usr_a',licenseId:'lic_a',licenseHash:digest('license'),
   expectedLogin:'123',expectedServer:'Demo',terminalOnline:true,account:f.snapshot.account};
  const ws={send(){},serializeAttachment(current){
   Object.assign(f.snapshot,{account:current.account,last_seen_at:current.lastSeenAt});
  }};
  const fields=['HB','123','Demo','DEMO',1000,1000,0,10,'','OFF',0,0,0,0,0,0,'GOLD',0.01,0];
  while(fields.length<32)fields.push('');
  const check=async()=>(await (await f.request('/api/connection/check')).json()).diagnostic;
  await hub.handleEaMessage(ws,[...fields,'TERMINAL_DISABLED','XAUUSD.p','NOT_FOUND'].join('|'),a);
  let d=await check();
  assert.equal(d.terminal_online,true);
  assert.equal(d.telemetry.test_symbol,'GOLD');
  assert.deepEqual(d.telemetry.connection_checks,{trade_permission:'TERMINAL_DISABLED',broker_symbol:'XAUUSD.p',symbol_mode:'NOT_FOUND'});
  const anotherUser=await (await f.request('/api/connection/check',undefined,f.other)).json();
  assert.equal(anotherUser.diagnostic.telemetry,undefined);
  f.snapshot.last_seen_at=new Date(Date.now()-100000).toISOString();
  d=await check();
  assert.equal(d.terminal_online,false);
  assert.equal(d.telemetry,null);
  await hub.handleEaMessage(ws,fields.join('|'),a);
  d=await check();
  assert.equal(d.terminal_online,true);
  assert.equal(d.telemetry.connection_checks,undefined);
  assert.equal(f.calls.length,0);
 }finally{f.db.close();}
});

test('members save an exact, case-sensitive gold symbol and route only new gold entries through it',async()=>{
 const f=fixture();
 try{
  const read=async(session)=>await (await f.request('/api/member/broker-symbol',undefined,session)).json();
  assert.equal((await read()).symbol,null);
  assert.equal((await f.request('/api/member/broker-symbol',{symbol:'XAUUSD|EURUSD'})).status,400);
  assert.equal((await f.request('/api/member/broker-symbol',{symbol:' XAUUSD.p '})).status,200);
  assert.equal((await read()).symbol,'XAUUSD.p');
  assert.equal((await read(f.other)).symbol,null);
  await f.request('/api/webhook/create',{});
  await f.request('/api/webhook/mode',{mode:'demo_execute',confirm:true});
  f.db.prepare("UPDATE member_signal_settings SET telegram_chat_id='-100123',telegram_verified=1,telegram_to_mt5=1 WHERE user_id='usr_a'").run();f.db.prepare("UPDATE site_users SET telegram_id='9' WHERE id='usr_a'").run();
  const msg={chat:{id:-100123},from:{id:9},date:Math.floor(Date.now()/1000),text:'BUY GOLD\nSL: 2300\nTP1: 2350\nTF: 3\nEngines: Scalper, LIT, ICT'};
  await routeTelegramSignal({update_id:1,message:{...msg,message_id:20}},f.env);
  assert.equal(f.calls[0].symbol,'XAUUSD.p');
  assert.equal(f.calls[0].broker_symbol,'XAUUSD.p');
  assert.equal(f.calls[0].source.timeframe,'3m');
  assert.deepEqual(f.calls[0].source.engines,['Scalper','LIT','ICT']);
  const socket={deserializeAttachment:()=>({role:'ea',capabilities:['exit-policy-v1']}),send(){throw Error('Old EA must not receive an exact-symbol command')}};
  const hub=new AgentHub({},f.env);
  assert.equal(hub.sendCommand(socket,f.calls[0]),false);
  const sent=[];
  socket.deserializeAttachment=()=>({role:'ea',capabilities:['exit-policy-v1','broker-symbol-v1']});
  socket.send=wire=>sent.push(wire);
  assert.equal(hub.sendCommand(socket,f.calls[0]),true);
  assert.deepEqual(sent[0].split('|').slice(26,28),['EXACT_SYMBOL','G3m:Sc+LIT+ICT']);
  // Appended v2 fields: entry_range min/max and management value (0 when unused).
  assert.deepEqual(sent[0].split('|').slice(28,31),['0','0','0']);
  await routeTelegramSignal({update_id:2,message:{...msg,message_id:21,text:'TP1 HIT',reply_to_message:{message_id:20}}},f.env);
  assert.equal(f.calls[1].broker_symbol,undefined);
  await f.request('/api/member/broker-symbol',{symbol:''});
  assert.equal((await read()).symbol,null);
 }finally{f.db.close();}
});
