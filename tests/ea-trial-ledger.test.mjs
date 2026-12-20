import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,readdirSync} from 'node:fs';
import {AgentHub} from '../worker/src/agent-hub.mjs';
import {EA_LICENSE_PLANS,TRIAL_MONTHS,normalizeEaAccount} from '../worker/src/ea-license.mjs';

const MIGRATION='0017_ea_trial_claims.sql';

// Real SQLite with every migration applied; DB.batch is one transaction, like D1.
function fixture({skipLedger=false}={}){
 const db=new DatabaseSync(':memory:');
 for(const dir of ['worker/migrations','site/migrations'])for(const name of readdirSync(dir).sort()){
  if(skipLedger&&name===MIGRATION)continue;
  db.exec(readFileSync(dir+'/'+name,'utf8'));
 }
 function prepared(sql,args=[]){return {bind(...values){return prepared(sql,values)},
  async first(){return db.prepare(sql).get(...args)||null},
  async all(){return {results:db.prepare(sql).all(...args)}},
  _run(){const r=db.prepare(sql).run(...args);return {success:true,meta:{changes:Number(r.changes)}}},
  async run(){return this._run()}}}
 const DB={prepare:sql=>prepared(sql),async batch(stmts){
  await Promise.resolve();
  db.exec('BEGIN');try{const out=stmts.map(s=>s._run());db.exec('COMMIT');return out}catch(e){db.exec('ROLLBACK');throw e}}};
 let n=0;
 const licence=(plan='trial',duration=EA_LICENSE_PLANS[plan])=>{
  n++;const id='lic_'+n,agent='ea_'+n,user='usr_'+n,token=n.toString(16).padStart(64,'0');
  db.prepare('INSERT INTO site_users (id,email) VALUES (?,?)').run(user,user+'@example.test');
  db.prepare("INSERT INTO agent_connections (id,tenant_id,token_sha256) VALUES (?,?,?)").run(agent,user,n.toString(16).padStart(64,'a'));
  db.prepare("INSERT INTO ea_licenses (id,agent_id,token_sha256,plan,duration_modifier,status) VALUES (?,?,?,?,?,'active')").run(id,agent,token,plan,duration);
  return {role:'ea',licenseId:id,agentId:agent,licenseHash:token};
 };
 const hub=new AgentHub({getWebSockets:()=>[]},{DB});
 const bind=async(a,login='5012345',server='ICMarketsSC-Demo')=>{
  const ws={sent:[],closed:null,send(m){this.sent.push(m)},close(code,reason){this.closed={code,reason}}};
  const ok=await hub.bindEaLicense({...a},{login,server},ws);
  return {ok,ws,error:ws.sent.find(m=>m.startsWith('ERR|'))||null};
 };
 const row=id=>db.prepare('SELECT * FROM ea_licenses WHERE id=?').get(id);
 return {db,licence,bind,row};
}

test('trial length has one source of truth: 1 month in code, licence table, README and site copy',()=>{
 assert.equal(TRIAL_MONTHS,1);
 assert.equal(EA_LICENSE_PLANS.trial,'+'+TRIAL_MONTHS+' month');
 const site=readFileSync('site/src/worker.mjs','utf8');
 assert.match(site,/const DURATION=EA_LICENSE_PLANS;/);
 assert.match(site,/import \{ EA_LICENSE_PLANS \} from '\.\.\/\.\.\/worker\/src\/ea-license\.mjs'/);
 assert.doesNotMatch(site,/trial:'\+\d+ months?'/);
 const readme=readFileSync('README.md','utf8');
 assert.match(readme,new RegExp('Trial-'+TRIAL_MONTHS+'%20Month%20Free'));
 assert.match(readme,new RegExp('\\$0 for '+TRIAL_MONTHS+' month\\b'));
 assert.match(readme,/one full month free/);
 assert.match(readme,new RegExp('\\*\\*'+TRIAL_MONTHS+' month free'));
 assert.doesNotMatch(readme,/(?:3|three) months? free|Trial-3%20Month/i);
 const ui=readFileSync('site/src/ui.mjs','utf8'),i18n=readFileSync('site/src/i18n.mjs','utf8');
 assert.match(ui,/'p1f1':'یک ماه دسترسی سیگنال‌بریج'/);
 assert.match(ui,/'start':'شروع یک ماه رایگان'/);
 assert.match(i18n,/"oneMonth":"One Month Free"/);
 assert.match(i18n,/"oneMonth":"یک ماه رایگان"/);
 assert.match(readFileSync('site/src/admin-mini.mjs','utf8'),/Grant 1 month trial/);
});

test('ledger key normalization in JS matches the migration backfill SQL',()=>{
 const f=fixture({skipLedger:true});
 const samples=[['5012345','ICMarketsSC-Demo'],[' 0005012345 ','  icmarketssc-DEMO '],['0','Srv'],['000','Srv-2'],['42','Ünicode-Server']];
 const lic=[];
 for(const [i,[login,server]] of samples.entries()){
  const a=f.licence('quarterly');lic.push(a.licenseId);
  f.db.prepare("UPDATE ea_licenses SET account_login=?,account_server=?,activated_at=datetime('2026-01-01','+'||?||' days'),expires_at='2099-01-01 00:00:00' WHERE id=?").run(login,server,i,a.licenseId);
 }
 f.db.exec(readFileSync('worker/migrations/'+MIGRATION,'utf8'));
 const rows=f.db.prepare('SELECT account_login,account_server,license_id FROM ea_trial_claims ORDER BY claimed_at').all().map(r=>({...r}));
 // The first two samples are the same account; the earliest licence keeps the row.
 assert.equal(rows.length,samples.length-1);
 for(const r of rows){
  const i=lic.indexOf(r.license_id),k=normalizeEaAccount(...samples[i]);
  assert.deepEqual({login:r.account_login,server:r.account_server},k,'sample '+i);
 }
 assert.deepEqual(normalizeEaAccount(' 0005012345 ','  icmarketssc-DEMO '),normalizeEaAccount('5012345','ICMarketsSC-Demo'));
 assert.equal(rows.find(r=>r.license_id===lic[0]).account_login,'5012345');
});

test('backfill keeps every active licence untouched and blocks new trials on those accounts',async()=>{
 const f=fixture({skipLedger:true});
 const old=f.licence('trial','+3 months');
 f.db.prepare("UPDATE ea_licenses SET account_login='5012345',account_server='ICMarketsSC-Demo',activated_at='2026-12-01 00:00:00',expires_at='2027-03-01 00:00:00' WHERE id=?").run(old.licenseId);
 const before={...f.row(old.licenseId)};
 f.db.exec(readFileSync('worker/migrations/'+MIGRATION,'utf8'));
 const after={...f.row(old.licenseId)};delete after.bind_error;
 assert.deepEqual(after,before,'existing 3-month trial keeps its expiry and binding');
 assert.equal((await f.bind(old)).ok,true,'existing licence still re-binds to its own account');
 const fresh=f.licence('trial');
 const r=await f.bind(fresh,'5012345','icmarketssc-demo');
 assert.equal(r.ok,false);assert.equal(r.error,'ERR|TRIAL_ALREADY_USED');
});

test('a new email (new trial licence) on an already-trialed MT5 account is refused',async()=>{
 const f=fixture();
 const first=f.licence('trial');
 assert.equal((await f.bind(first)).ok,true);
 assert.match(f.row(first.licenseId).expires_at,/^\d{4}-\d\d-\d\d /);
 const second=f.licence('trial');
 const r=await f.bind(second,' 05012345','icmarketssc-demo ');
 assert.equal(r.ok,false);
 assert.equal(r.error,'ERR|TRIAL_ALREADY_USED');
 assert.equal(r.ws.closed.code,1008);
 const row=f.row(second.licenseId);
 assert.equal(row.account_login,null);assert.equal(row.activated_at,null);assert.equal(row.expires_at,null);
 assert.equal(row.bind_error,'TRIAL_ALREADY_USED');
 // The refused trial is still usable on an account that never had a licence.
 const elsewhere=await f.bind(second,'7700001','OtherBroker-Demo');
 assert.equal(elsewhere.ok,true);assert.equal(f.row(second.licenseId).bind_error,null);
});

test('re-binding the same licence to the same account keeps working',async()=>{
 const f=fixture();
 const a=f.licence('trial');
 assert.equal((await f.bind(a)).ok,true);
 const expires=f.row(a.licenseId).expires_at;
 for(let i=0;i<3;i++)assert.equal((await f.bind(a)).ok,true);
 assert.equal(f.row(a.licenseId).expires_at,expires,'reconnects never extend or restart the trial');
 assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM ea_trial_claims').get().n,1);
 const other=await f.bind(a,'9999999','ICMarketsSC-Demo');
 assert.equal(other.error,'ERR|ACCOUNT_MISMATCH','a bound licence still cannot move to another account');
});

test('a paid licence binds on an account that already used its trial; a trial after paid is refused',async()=>{
 const f=fixture();
 assert.equal((await f.bind(f.licence('trial'))).ok,true);
 for(const plan of ['quarterly','annual']){
  const paid=f.licence(plan);const r=await f.bind(paid);
  assert.equal(r.ok,true,plan);assert.equal(f.row(paid.licenseId).bind_error,null);
 }
 const paidFirst=f.licence('annual');
 assert.equal((await f.bind(paidFirst,'3300003','Broker-Live')).ok,true);
 const trial=f.licence('trial');
 assert.equal((await f.bind(trial,'3300003','broker-live')).error,'ERR|TRIAL_ALREADY_USED');
 // Upgrading the refused trial to a paid plan lets it bind there.
 f.db.prepare("UPDATE ea_licenses SET plan='quarterly',duration_modifier='+3 months' WHERE id=?").run(trial.licenseId);
 assert.equal((await f.bind(trial,'3300003','Broker-Live')).ok,true);
});

test('concurrent trial claims for one MT5 account: exactly one wins',async()=>{
 const f=fixture();
 const trials=Array.from({length:6},()=>f.licence('trial'));
 const results=await Promise.all(trials.map(t=>f.bind(t)));
 assert.equal(results.filter(r=>r.ok).length,1);
 assert.deepEqual(results.filter(r=>!r.ok).map(r=>r.error),Array(5).fill('ERR|TRIAL_ALREADY_USED'));
 const claim=f.db.prepare('SELECT license_id FROM ea_trial_claims').all();
 assert.equal(claim.length,1);
 assert.equal(claim[0].license_id,trials[results.findIndex(r=>r.ok)].licenseId);
 assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM ea_licenses WHERE account_login IS NOT NULL").get().n,1);
});

test('ledger enforces uniqueness at the database level',()=>{
 const f=fixture();
 f.db.prepare("INSERT INTO ea_trial_claims (account_login,account_server,license_id,plan) VALUES ('1','srv','lic_x','trial')").run();
 assert.throws(()=>f.db.prepare("INSERT INTO ea_trial_claims (account_login,account_server,license_id,plan) VALUES ('1','srv','lic_y','trial')").run(),/UNIQUE/);
});

test('a new trial is activated for exactly one month',async()=>{
 const f=fixture();
 const a=f.licence('trial');
 assert.equal(f.row(a.licenseId).duration_modifier,'+1 month');
 assert.equal((await f.bind(a)).ok,true);
 const r=f.db.prepare("SELECT expires_at=datetime(activated_at,'+1 month') AS one_month FROM ea_licenses WHERE id=?").get(a.licenseId);
 assert.equal(r.one_month,1);
});

test('refusal is surfaced to members in English and Persian',()=>{
 const i18n=readFileSync('site/src/i18n.mjs','utf8'),portal=readFileSync('site/src/premium-portal.mjs','utf8'),ui=readFileSync('site/src/ui.mjs','utf8');
 assert.match(i18n,/"TRIAL_ALREADY_USED": "This MT5 account has already used its free trial\./);
 assert.match(i18n,/\["This MT5 account has already used its free trial\. Choose a paid plan or connect another account\.","دورهٔ رایگان این حساب متاتریدر ۵ قبلاً استفاده شده است/);
 assert.match(portal,/license_error==='TRIAL_ALREADY_USED'\?t\('Free trial already used on this MT5 account','دورهٔ رایگان این حساب متاتریدر قبلاً استفاده شده است'\)/);
 assert.match(ui,/u\.license_error==='TRIAL_ALREADY_USED'/);
 // The EA prints the server's ERR code verbatim ("ACTIVATION: TRIAL_ALREADY_USED").
 assert.match(readFileSync('mt5/DrFX_SignalBridge_EA.mq5','utf8'),/if\(p\[0\]=="ERR"\)\{g_licenseActive=false;g_connStage="ACTIVATION REJECTED";g_lastExecution="ACTIVATION: "\+/);
});
