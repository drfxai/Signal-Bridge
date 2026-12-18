import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,readdirSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {routeTelegramSignal} from '../site/src/signal-routing.mjs';

// H1: in a group/supergroup only the route owner, the group itself (anonymous admin) or a
// channel post may open, manage, close or edit trades; other members are ignored silently.
const digest=s=>createHash('sha256').update(s).digest('hex');
const GROUP=-100555,OWNER=4242,MEMBER=9191,OTHER_OWNER=5353;
const SIGNAL='BUY GOLD\nSL: 2300\nTP1: 2350\nTP2: 2360';
const EDITED='BUY GOLD\nSL: 2310\nTP1: 2355\nTP2: 2360';

function fixture({chat=GROUP,members=[['usr_a',OWNER]]}={}){
 const db=new DatabaseSync(':memory:');
 for(const dir of ['worker/migrations','site/migrations'])for(const name of readdirSync(dir).sort())db.exec(readFileSync(dir+'/'+name,'utf8'));
 const exec=(sql,...args)=>db.prepare(sql).run(...args);
 for(const [id,tg] of members){
  exec('INSERT INTO site_users (id,email,telegram_id) VALUES (?,?,?)',id,id+'@example.test',String(tg));
  exec('INSERT INTO agent_connections (id,tenant_id,token_sha256) VALUES (?,?,?)','ea_'+id,id,digest('agent'+id));
  exec("INSERT INTO ea_licenses (id,agent_id,token_sha256,plan,duration_modifier,account_login,account_server,activated_at,expires_at) VALUES (?,?,?,'trial','+1 month',?,'Demo','2026-01-01','2099-01-01 00:00:00')",'lic_'+id,'ea_'+id,digest('license'+id),id);
  exec("INSERT INTO site_licenses (user_id,agent_id,license_id,encrypted_code,nonce) VALUES (?,?,?,'x','x')",id,'ea_'+id,'lic_'+id);
  exec('INSERT INTO member_signal_settings(user_id,telegram_chat_id,telegram_verified,telegram_to_mt5) VALUES (?,?,1,1)',id,String(chat));
 }
 const calls=[],telegram=[];
 const prepared=(sql,args=[])=>({bind(...v){return prepared(sql,v)},async first(){return db.prepare(sql).get(...args)||null},async all(){return {results:db.prepare(sql).all(...args)}},async run(){const r=exec(sql,...args);return {success:true,meta:{changes:Number(r.changes)}}}});
 const env={DB:{prepare:sql=>prepared(sql)},TELEGRAM_BOT_TOKEN:'test-bot-token',
  AGENT_HUB:{idFromName:id=>id,get(){return {async fetch(req){calls.push(JSON.parse(await req.text()));return Response.json({delivered:1})}}}}};
 const realFetch=globalThis.fetch;
 globalThis.fetch=async(url,init={})=>{telegram.push({method:String(url).split('/').pop(),body:init.body?JSON.parse(init.body):null});return Response.json({ok:true,result:{message_id:1}});};
 const reviews=()=>db.prepare('SELECT count(*) AS n FROM signal_review_queue').get().n;
 return {db,env,calls,telegram,reviews,restore(){globalThis.fetch=realFetch;db.close();}};
}
const nowSec=()=>Math.floor(Date.now()/1000);
const groupMsg=(id,text,from,extra={})=>({update_id:id,message:{message_id:id,date:nowSec(),chat:{id:GROUP,type:'supergroup'},...(from?{from:{id:from}}:{}),text,...extra}});
const ignored=async(p)=>{const r=await p;assert.equal(r.status,200);assert.deepEqual(await r.json(),{ok:true,ignored:'GROUP_SENDER_NOT_AUTHORIZED'});};

test('a group member who is not the owner cannot open a trade, and gets no reply or review row',async()=>{
 const f=fixture();
 try{
  await ignored(routeTelegramSignal(groupMsg(10,SIGNAL,MEMBER),f.env));
  // Posting "as" another chat (e.g. the member's own channel) is not the group itself.
  await ignored(routeTelegramSignal(groupMsg(11,SIGNAL,136817688,{sender_chat:{id:-100999,type:'channel'}}),f.env));
  // A message with no sender at all is not trusted in a group either.
  await ignored(routeTelegramSignal(groupMsg(12,SIGNAL,null),f.env));
  assert.equal(f.calls.length,0);assert.equal(f.reviews(),0);assert.equal(f.telegram.length,0);
 }finally{f.restore();}
});

test('a group member cannot close or manage the owner trade by replying to its signal',async()=>{
 const f=fixture();
 try{
  const r=await routeTelegramSignal(groupMsg(20,SIGNAL,OWNER),f.env);assert.deepEqual(await r.json(),{ok:true,routed:true});
  assert.equal(f.calls.length,1);assert.equal(f.calls[0].action,'OPEN');assert.equal(f.calls[0].tenant_id,'usr_a');
  for(const [id,text] of [[21,'CLOSE'],[22,'close 50%'],[23,'SL 2320'],[24,'TP1 HIT']])
   await ignored(routeTelegramSignal(groupMsg(id,text,MEMBER,{reply_to_message:{message_id:20}}),f.env));
  assert.equal(f.calls.length,1);assert.equal(f.reviews(),0);
  // The owner's own reply still manages the trade.
  await routeTelegramSignal(groupMsg(25,'CLOSE',OWNER,{reply_to_message:{message_id:20}}),f.env);
  assert.equal(f.calls.length,2);assert.equal(f.calls[1].action,'MANAGE');assert.equal(f.calls[1].correlation_id,f.calls[0].correlation_id);
 }finally{f.restore();}
});

test('an edited group message moves SL/TP only when the owner edited it',async()=>{
 const f=fixture();
 try{
  await routeTelegramSignal(groupMsg(30,SIGNAL,OWNER),f.env);assert.equal(f.calls.length,1);
  const edit=(from,date)=>({update_id:31,edited_message:{...groupMsg(30,EDITED,from).message,edit_date:date}});
  await ignored(routeTelegramSignal(edit(MEMBER,nowSec()),f.env));
  assert.equal(f.calls.length,1);assert.equal(f.reviews(),0);
  await routeTelegramSignal(edit(OWNER,nowSec()+1),f.env);
  assert.equal(f.calls.length,2);assert.equal(f.calls[1].action,'MANAGE');assert.equal(f.calls[1].management_event,'MODIFY');assert.equal(f.calls[1].order.stop_loss,2310);
 }finally{f.restore();}
});

test('the owner, an anonymous group admin and a channel post are dispatched',async()=>{
 const f=fixture();
 try{
  await routeTelegramSignal(groupMsg(40,SIGNAL,OWNER),f.env);
  assert.equal(f.calls.length,1);assert.equal(f.calls[0].tenant_id,'usr_a');
  // Anonymous admin: Telegram sets sender_chat to the group itself and from to @GroupAnonymousBot.
  const anon=await routeTelegramSignal(groupMsg(41,SIGNAL,1087968824,{sender_chat:{id:GROUP,type:'supergroup'}}),f.env);
  assert.deepEqual(await anon.json(),{ok:true,routed:true});assert.equal(f.calls.length,2);
  await routeTelegramSignal(groupMsg(42,'CLOSE',1087968824,{sender_chat:{id:GROUP,type:'supergroup'},reply_to_message:{message_id:41}}),f.env);
  assert.equal(f.calls.length,3);assert.equal(f.calls[2].action,'MANAGE');
 }finally{f.restore();}
 const c=fixture({chat:-100777});
 try{
  const r=await routeTelegramSignal({update_id:50,channel_post:{message_id:50,date:nowSec(),chat:{id:-100777,type:'channel'},sender_chat:{id:-100777,type:'channel'},text:SIGNAL}},c.env);
  assert.deepEqual(await r.json(),{ok:true,routed:true});assert.equal(c.calls.length,1);assert.equal(c.calls[0].action,'OPEN');
 }finally{c.restore();}
});

test('several members routing one group: each is checked against their own owner id',async()=>{
 const f=fixture({members:[['usr_a',OWNER],['usr_b',OTHER_OWNER]]});
 try{
  await routeTelegramSignal(groupMsg(60,SIGNAL,OWNER),f.env);
  assert.deepEqual(f.calls.map(c=>c.tenant_id),['usr_a']);
  await routeTelegramSignal(groupMsg(61,SIGNAL,OTHER_OWNER),f.env);
  assert.deepEqual(f.calls.map(c=>c.tenant_id),['usr_a','usr_b']);
  // usr_b cannot close usr_a's trade by replying to usr_a's signal, and vice versa.
  await routeTelegramSignal(groupMsg(62,'CLOSE',OTHER_OWNER,{reply_to_message:{message_id:60}}),f.env);
  assert.equal(f.calls.length,2);
  await ignored(routeTelegramSignal(groupMsg(63,SIGNAL,MEMBER),f.env));
  // A channel-style anonymous post reaches every subscribed member.
  await routeTelegramSignal(groupMsg(64,SIGNAL,1087968824,{sender_chat:{id:GROUP,type:'supergroup'}}),f.env);
  assert.deepEqual(f.calls.slice(2).map(c=>c.tenant_id).sort(),['usr_a','usr_b']);
 }finally{f.restore();}
});

test('private chats keep their existing sender rule',async()=>{
 const f=fixture({chat:OWNER});
 try{
  const msg=(from)=>({update_id:70,message:{message_id:70,date:nowSec(),chat:{id:OWNER,type:'private'},from:{id:from},text:SIGNAL}});
  assert.deepEqual(await (await routeTelegramSignal(msg(MEMBER),f.env)).json(),{ok:true,ignored:'PRIVATE_SENDER_MISMATCH'});
  await routeTelegramSignal(msg(OWNER),f.env);assert.equal(f.calls.length,1);
 }finally{f.restore();}
});
