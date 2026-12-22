import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,readdirSync} from 'node:fs';
import {cleanupSignalHistory,PENDING_TTL_MINUTES,HISTORY_LIMIT} from '../worker/src/retention.mjs';
import {createAndDispatch} from '../worker/src/command.mjs';

// Minimal D1 adapter over node:sqlite.
function d1(db){
 return {prepare(sql){
  const stmt=db.prepare(sql);let args=[];
  return {
   bind(...a){args=a;return this;},
   async run(){const r=stmt.run(...args);return {success:true,meta:{changes:Number(r.changes)}};},
   async first(){return stmt.get(...args)??null;},
   async all(){return {results:stmt.all(...args)};},
  };
 }};
}
function freshDb(){
 const db=new DatabaseSync(':memory:');
 for(const p of readdirSync('worker/migrations').sort())db.exec(readFileSync('worker/migrations/'+p,'utf8'));
 return db;
}
const minsAgo=n=>new Date(Date.now()-n*60_000).toISOString().replace('T',' ').slice(0,19);
function insertCommand(db,id,status,ageMinutes,agent='agent-1'){
 db.prepare(`INSERT INTO commands (id,tenant_id,source_type,source_ref,agent_id,execution_mode,payload_json,status,created_at,updated_at)
  VALUES (?,?,?,?,?,?,?,?,?,?)`).run(id,'tenant-1','telegram','ref:'+id,agent,'demo_execute','{}',status,minsAgo(ageMinutes),minsAgo(ageMinutes));
}

test('PENDING older than 5 minutes is deleted; fresh PENDING and old FILLED survive',async()=>{
 const db=freshDb();
 insertCommand(db,'stale-pending','PENDING',PENDING_TTL_MINUTES+1);
 insertCommand(db,'fresh-pending','PENDING',1);
 insertCommand(db,'old-filled','FILLED',60*24);
 await cleanupSignalHistory({DB:d1(db)});
 const ids=db.prepare('SELECT id FROM commands ORDER BY id').all().map(r=>r.id);
 assert.deepEqual(ids,['fresh-pending','old-filled']);db.close();
});

test('history is trimmed to the latest 100 commands per agent',async()=>{
 const db=freshDb();
 for(let i=0;i<HISTORY_LIMIT+25;i++)insertCommand(db,'cmd-'+String(i).padStart(3,'0'),'FILLED',HISTORY_LIMIT+25-i);
 insertCommand(db,'other-agent','FILLED',9999,'agent-2');
 await cleanupSignalHistory({DB:d1(db)});
 assert.equal(db.prepare("SELECT count(*) AS n FROM commands WHERE agent_id='agent-1'").get().n,HISTORY_LIMIT);
 assert.equal(db.prepare("SELECT count(*) AS n FROM commands WHERE agent_id='agent-2'").get().n,1);
 // The oldest ones are gone, the newest remain.
 assert.equal(db.prepare("SELECT count(*) AS n FROM commands WHERE id='cmd-000'").get().n,0);
 assert.equal(db.prepare(`SELECT count(*) AS n FROM commands WHERE id='cmd-${HISTORY_LIMIT+24}'`).get().n,1);
 db.close();
});

test('telegram_updates and received_signals are trimmed to the latest 100 per connection',async()=>{
 const db=freshDb();
 db.prepare("INSERT INTO telegram_connections (id,tenant_id,agent_id,secret_sha256) VALUES ('tc','tenant-1','agent-1',?)").run('a'.repeat(64));
 db.prepare("INSERT INTO ingress_connections (id,tenant_id,provider,token_sha256) VALUES ('ic','tenant-1','tradingview',?)").run('b'.repeat(64));
 for(let i=0;i<HISTORY_LIMIT+10;i++){
  db.prepare('INSERT INTO telegram_updates (id,tenant_id,connection_id,update_id,chat_id,text_sha256,received_at) VALUES (?,?,?,?,?,?,?)')
   .run('tu-'+i,'tenant-1','tc',i,'chat','c'.repeat(64),minsAgo(HISTORY_LIMIT+10-i));
  db.prepare('INSERT INTO received_signals (id,tenant_id,connection_id,external_signal_id,payload_sha256,normalized_json,received_at,expires_at) VALUES (?,?,?,?,?,?,?,?)')
   .run('rs-'+i,'tenant-1','ic','ext-'+i,'d'.repeat(64),'{}',minsAgo(HISTORY_LIMIT+10-i),minsAgo(0));
 }
 await cleanupSignalHistory({DB:d1(db)});
 assert.equal(db.prepare('SELECT count(*) AS n FROM telegram_updates').get().n,HISTORY_LIMIT);
 assert.equal(db.prepare('SELECT count(*) AS n FROM received_signals').get().n,HISTORY_LIMIT);
 db.close();
});

test('a stale PENDING duplicate is deleted and never redelivered; a fresh one is',async()=>{
 const db=freshDb();
 insertCommand(db,'stale','PENDING',30);
 insertCommand(db,'fresh','PENDING',1);
 let dispatched=0;
 const env={DB:d1(db),AGENT_HUB:{idFromName:x=>x,get:()=>({fetch:async()=>{dispatched++;return new Response(JSON.stringify({delivered:1}));}})}};
 const signal={action:'OPEN',side:'SELL',symbol:'XAUUSD',order:{type:'MARKET'},occurred_at:new Date().toISOString(),expires_at:new Date(Date.now()+60_000).toISOString()};
 await cleanupSignalHistory({DB:d1(db)}); // the 5-minute cron pass
 const staleSignal={...signal,occurred_at:new Date(Date.now()-30*60_000).toISOString(),expires_at:new Date(Date.now()-29*60_000).toISOString()};
 const staleResult=await createAndDispatch(env,{tenantId:'tenant-1',agentId:'agent-1',sourceType:'telegram',sourceRef:'ref:stale',signal:staleSignal,mode:'demo_execute',settings:{policy:null,brokerSymbol:null}});
 assert.equal(staleResult.delivered,0);
 assert.equal(db.prepare("SELECT count(*) AS n FROM commands WHERE id='stale'").get().n,0);
 const freshResult=await createAndDispatch(env,{tenantId:'tenant-1',agentId:'agent-1',sourceType:'telegram',sourceRef:'ref:fresh',signal,mode:'demo_execute',settings:{policy:null,brokerSymbol:null}});
 assert.equal(freshResult.status,'DELIVERED');
 assert.equal(dispatched,1);
 db.close();
});
