import {BOT_WORKSPACE_WIDGET_HTML,noticeView,widgetViewData} from './telegram-workspace.mjs';
import {signalWidgetHtml,signalHistoryWidgetData} from './telegram-signal-widget.mjs';
import {parseSignalMessage,telegramMessageFresh,parseManagementCommand,freshnessWindowSeconds} from '../../worker/src/signal-adapters.mjs';
import {telegramImageRef,readTelegramImageText,signalDifferences} from './telegram-image-signal.mjs';
import {describeSignal,rejectionText,sourceLine} from './signal-feedback.mjs';
import {createAndDispatch} from '../../worker/src/command.mjs';
export function telegramSignalText(signal,id){const o=signal.order||{};return ['DrFX SignalBridge',signal.side+' '+signal.symbol,'LOT: '+(o.volume?.value??''),...(o.reference_price?['ENTRY: '+o.reference_price]:[]),'SL: '+o.stop_loss,...(o.take_profits||[]).map((v,i)=>'TP'+(i+1)+': '+v),'Signal ID: '+id,'Source: TradingView'].join('\n');}
export async function relayTradingView(req,env){
 const token=(req.headers.get('authorization')||'').replace(/^Bearer /,'');if(!/^[A-Za-z0-9_-]{43}$/.test(token))return Response.json({error:'UNAUTHORIZED'},{status:401});
 const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(token))),x=>x.toString(16).padStart(2,'0')).join('');const b=await req.json();
 const row=await env.DB.prepare("SELECT s.id,s.normalized_json,s.tenant_id,s.received_at,m.telegram_chat_id,u.telegram_id,p.language_code FROM received_signals s JOIN ingress_connections c ON c.id=s.connection_id JOIN member_signal_settings m ON m.user_id=s.tenant_id JOIN site_users u ON u.id=s.tenant_id LEFT JOIN site_bot_preferences p ON p.telegram_id=u.telegram_id WHERE s.id=? AND c.token_sha256=? AND c.status='active' AND u.status='active' AND m.tv_to_telegram=1 AND m.telegram_verified=1").bind(b.signal_id,hash).first();
 if(!row||!env.TELEGRAM_BOT_TOKEN)return Response.json({ok:true,ignored:'ROUTE_DISABLED'});
 const id=crypto.randomUUID();await env.DB.prepare("INSERT INTO telegram_signal_outbox(id,user_id,signal_id,chat_id) VALUES (?,?,?,?) ON CONFLICT(user_id,signal_id) DO NOTHING").bind(id,row.tenant_id,row.id,row.telegram_chat_id).run();
 const claim=await env.DB.prepare("UPDATE telegram_signal_outbox SET status='SENDING' WHERE user_id=? AND signal_id=? AND status='PENDING'").bind(row.tenant_id,row.id).run();if(claim.meta?.changes!==1)return Response.json({ok:true,duplicate:true});
 try{
 const text=telegramSignalText(JSON.parse(row.normalized_json),row.id);
 const privateWidget=String(row.telegram_chat_id)===String(row.telegram_id)&&Number(row.telegram_chat_id)>0;
 const send=async(method,body)=>{
  const r=await fetch('https://api.telegram.org/bot'+env.TELEGRAM_BOT_TOKEN+'/'+method,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(8000)});
  return r.json();
 };
 let j;
 if(privateWidget){
  j=await send('sendWidget',{chat_id:row.telegram_chat_id,html:signalWidgetHtml(row.language_code),chat_data:signalHistoryWidgetData(row),caption:text,allow_queries:true,protect_content:true});
  // Fall back only after an explicit API rejection; timeouts remain UNKNOWN to avoid duplicate signals.
  if(j.ok===false&&j.error_code===400)j=await send('sendMessage',{chat_id:row.telegram_chat_id,text,protect_content:true});
 }else j=await send('sendMessage',{chat_id:row.telegram_chat_id,text,protect_content:true});
await env.DB.prepare('UPDATE telegram_signal_outbox SET status=?,message_id=?,detail=? WHERE user_id=? AND signal_id=?').bind(j.ok?'SENT':'FAILED',j.ok?String(j.result.message_id):null,j.ok?null:'Telegram rejected delivery',row.tenant_id,row.id).run();return Response.json({ok:!!j.ok});}catch{await env.DB.prepare("UPDATE telegram_signal_outbox SET status='UNKNOWN',detail='Delivery uncertain; no automatic duplicate retry' WHERE user_id=? AND signal_id=?").bind(row.tenant_id,row.id).run();return Response.json({ok:false,status:'UNKNOWN'});}
}
const OPEN_TRADE_STATES=new Set(['SUBMITTED','FILLED','PREVIEWED','DELIVERED']);
async function reviewRow(env,userId,ref,reason){await env.DB.prepare('INSERT INTO signal_review_queue(id,user_id,source_ref,reason) VALUES (?,?,?,?) ON CONFLICT(user_id,source_ref) DO NOTHING').bind(crypto.randomUUID(),userId,ref,reason).run();}
async function priorOpenCommand(env,userId,ref){return env.DB.prepare("SELECT payload_json,status FROM commands WHERE tenant_id=? AND source_type='telegram' AND source_ref=? AND json_extract(payload_json,'$.action')='OPEN' LIMIT 1").bind(userId,ref).first();}
export async function routeTelegramSignal(update,env){
 const edited=!!(update.edited_message||update.edited_channel_post);
 const original=update.message||update.channel_post||update.edited_message||update.edited_channel_post;
 const imageRef=original?telegramImageRef(original):null;
 const msg=original?{...original,text:original.text||original.caption||''}:null;
 if(!msg||(!msg.text&&!imageRef)||msg.text.startsWith('/')||msg.from?.is_bot||msg.text.startsWith('DrFX SignalBridge\n'))return null;
 const chatId=String(msg.chat?.id||'');if(!chatId)return null;
 let localeRow;const locale=async()=>{if(localeRow===undefined)localeRow=msg.chat?.type==='private'?await env.DB.prepare('SELECT language_code FROM site_bot_preferences WHERE telegram_id=?').bind(chatId).first().catch(()=>null):null;return localeRow?.language_code||msg.from?.language_code||'en';};
 async function feedback(text,signal=null){
  if(msg.chat?.type!=='private'||!env.TELEGRAM_BOT_TOKEN)return;
  try{
   const card=signal?.action==='OPEN';
   const lang=await locale();
   const body={chat_id:chatId,html:card?signalWidgetHtml(lang):BOT_WORKSPACE_WIDGET_HTML,chat_data:card?signalHistoryWidgetData({normalized_json:JSON.stringify(signal),received_at:new Date().toISOString()}):widgetViewData(noticeView(text)),caption:card?text:'DrFXAi · Signal routing update',allow_queries:true,protect_content:true,reply_parameters:{message_id:msg.message_id}};
   const r=await fetch('https://api.telegram.org/bot'+env.TELEGRAM_BOT_TOKEN+'/sendWidget',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(8000)});
   const result=await r.json();
   if(result.ok===false&&result.error_code===400)await fetch('https://api.telegram.org/bot'+env.TELEGRAM_BOT_TOKEN+'/sendMessage',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({chat_id:chatId,text,protect_content:true,reply_parameters:{message_id:msg.message_id}}),signal:AbortSignal.timeout(8000)});
  }catch{/* Delivery uncertainty must never repeat trade dispatch. */}
 }
 // Private chats must belong to their authenticated Telegram sender. Channel routes
 // use the verified chat ID; separate queries allow SQLite to use narrow indexes.
 const privateChat=msg.chat?.type==='private';
 if(privateChat&&String(msg.from?.id||'')!==chatId)return Response.json({ok:true,ignored:'PRIVATE_SENDER_MISMATCH'});
 const ownership=privateChat?'u.telegram_id=?':'m.telegram_chat_id=?';
 const rows=await env.DB.prepare('SELECT m.*,sl.agent_id FROM member_signal_settings m JOIN site_users u ON u.id=m.user_id JOIN site_licenses sl ON sl.user_id=u.id WHERE '+ownership+" AND m.telegram_verified=1 AND m.telegram_to_mt5=1 AND u.status='active'").bind(chatId).all();if(!rows.results?.length){if(msg.chat?.type==='private'&&(imageRef||/BUY|SELL|GOLD|XAU|خرید|فروش|طلا/i.test(msg.text))){await feedback('Telegram → MT5 is not enabled for your account. Open Mini App → Setup → Account & advanced options → Signal routing; verify your Telegram channel and enable Telegram → MT5. Then forward a fresh signal here.');return Response.json({ok:true,ignored:'ROUTE_NOT_CONFIGURED'});}return null;}

 // The picture is read at most once per update, and only for an authorized route.
 let ocr;const imageText=()=>ocr||(ocr=readTelegramImageText(env,imageRef));
 const now=Date.now();
 for(const row of rows.results){
  const windowSeconds=freshnessWindowSeconds(row.signal_max_age_seconds);
  const ref='member-tg:'+chatId+':'+msg.message_id;
  const lang=await locale();
  const reject=async(reason,detail,reviewRef=ref)=>{await reviewRow(env,row.user_id,reviewRef,reason);await feedback(rejectionText(reason,lang,detail));};
  const dispatch=async(signal,sourceRef,origin)=>{
   // Ordinary execution remains DEMO-gated in MT5, with the existing dry-run switch respected.
   // Never borrow execution settings from another agent belonging to the same member.
   // A missing agent-matched route fails closed to dry_run, even when a different EA uses demo_execute.
   const route=await env.DB.prepare("SELECT delivery_mode FROM ingress_connections WHERE tenant_id=? AND agent_id=? AND provider='tradingview' AND status='active' ORDER BY created_at DESC,id DESC LIMIT 1").bind(row.user_id,row.agent_id).first();
   const dispatched=await createAndDispatch(env,{tenantId:row.user_id,agentId:row.agent_id,sourceType:'telegram',sourceRef,signal,mode:route?.delivery_mode||'dry_run'});
   const status='Status: '+dispatched.status+(dispatched.reason?' · '+dispatched.reason:'');
   await feedback([describeSignal(signal,lang),sourceLine(origin,lang),status,'Execution is confirmed only by an EA/broker receipt in your Daily view.'].filter(Boolean).join('\n'),signal);
  };

  // Edited signal: only the same source may move SL/TP of the trade it opened.
  if(edited){
   const editRef=ref+':edit:'+(Number.isInteger(msg.edit_date)?msg.edit_date:'x');
   const prior=await priorOpenCommand(env,row.user_id,ref);
   if(!prior){await reject('EDITED_MESSAGE_REQUIRES_REVIEW',null,editRef);continue;}
   if(!telegramMessageFresh({date:msg.edit_date},now,windowSeconds)){await reject('STALE_SIGNAL',null,editRef);continue;}
   if(!OPEN_TRADE_STATES.has(prior.status)){await reject('EDIT_TRADE_NOT_OPEN',prior.status,editRef);continue;}
   const before=JSON.parse(prior.payload_json);
   const next=msg.text?parseSignalMessage(msg.text,now,{defaultLots:row.default_lots,maxAgeMs:7*86400_000}):{ok:false,reason:'EDITED_MESSAGE_REQUIRES_REVIEW'};
   if(!next.ok){await reject(next.reason,null,editRef);continue;}
   const canonicalSymbol=before.broker_symbol&&next.signal.symbol==='XAUUSD'?before.symbol:next.signal.symbol;
   if(next.signal.side!==before.side||canonicalSymbol!==before.symbol){await reject('EDIT_CHANGES_SIDE_OR_SYMBOL',null,editRef);continue;}
   const o=next.signal.order,b=before.order||{};
   if(o.stop_loss===b.stop_loss&&JSON.stringify(o.take_profits)===JSON.stringify(b.take_profits)){await reviewRow(env,row.user_id,editRef,'EDIT_NO_TRADE_CHANGE');continue;}
   await dispatch({action:'MANAGE',correlation_id:before.correlation_id,management_event:'MODIFY',order:{stop_loss:o.stop_loss,take_profits:[...o.take_profits]},occurred_at:new Date(now).toISOString()},editRef);
   continue;
  }

  // Reply-based management of the trade the replied-to message opened.
  const event=parseManagementCommand(msg.text);
  if(event&&msg.reply_to_message?.message_id&&telegramMessageFresh(msg,now,windowSeconds)){
   const prior=await env.DB.prepare("SELECT payload_json FROM commands WHERE tenant_id=? AND source_type='telegram' AND source_ref=? LIMIT 1").bind(row.user_id,'member-tg:'+chatId+':'+msg.reply_to_message.message_id).first();
   if(prior){const source=JSON.parse(prior.payload_json);await dispatch({action:'MANAGE',correlation_id:source.correlation_id,management_event:event.event,...(event.value!=null?{management_value:event.value}:{}),occurred_at:new Date(now).toISOString()},ref);continue;}
  }

  if(!telegramMessageFresh(msg,now,windowSeconds)){await reject('STALE_SIGNAL');continue;}
  const options={defaultLots:row.default_lots,maxAgeMs:windowSeconds*1000};
  const fromCaption=msg.text?parseSignalMessage(msg.text,now,options):null;
  let parsed,origin=null;
  if(imageRef&&fromCaption?.ok){
   // Caption is authoritative; a readable picture that disagrees blocks execution.
   origin='caption';
   if(env.AI&&env.TELEGRAM_IMAGE_CROSSCHECK!=='off'){const seen=await imageText();if(seen.ok){const fromImage=parseSignalMessage(seen.text,now,options);if(fromImage.ok){const diff=signalDifferences(fromCaption.signal,fromImage.signal);if(diff.length)parsed={ok:false,reason:'IMAGE_CAPTION_MISMATCH',detail:diff.join(', ')};}}}
   parsed=parsed||fromCaption;
  }else if(imageRef){
   const seen=await imageText();
   if(!seen.ok)parsed={ok:false,reason:'IMAGE_UNREADABLE',detail:seen.detail};
   else{
    const fromImage=parseSignalMessage(seen.text,now,options);
    // A transcription must carry an explicit entry so the EA can check the live price against it.
    if(!fromImage.ok)parsed={ok:false,reason:'IMAGE_UNREADABLE',detail:fromImage.reason};
    else if(!fromImage.signal.order?.entry_range&&!fromImage.signal.order?.reference_price)parsed={ok:false,reason:'IMAGE_UNREADABLE',detail:'IMAGE_ENTRY_REQUIRED'};
    else{parsed=fromImage;origin='image';}
   }
  }else parsed=fromCaption;
  if(!parsed.ok){await reject(parsed.reason,parsed.detail);continue;}
  await dispatch(parsed.signal,ref,origin);
 }
 return Response.json({ok:true,routed:true});
}
