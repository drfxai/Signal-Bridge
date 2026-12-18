import {BOT_WORKSPACE_WIDGET_HTML,noticeView,widgetViewData} from './telegram-workspace.mjs';
import {signalWidgetHtml,signalHistoryWidgetData} from './telegram-signal-widget.mjs';
import {parseSignalMessage,telegramMessageFresh,parseManagementCommand,freshnessWindowSeconds} from '../../worker/src/signal-adapters.mjs';
import {telegramImageRef,readTelegramImageText,signalDifferences,crossCheckTimeoutMs,IMAGE_OCR_TIMEOUT_MS} from './telegram-image-signal.mjs';
import {confirmWindowSeconds,mismatchConfirmEnabled,parseConfirmCallback,statedRiskReward,captionSide,riskRewardCheck,signalFieldDifferences,confirmationMessage,confirmationKeyboard,confirmStrings} from './signal-confirmation.mjs';
import {describeSignal,rejectionText,sourceLine} from './signal-feedback.mjs';
import {createAndDispatch} from '../../worker/src/command.mjs';
import {executionSettingsFromRow} from '../../worker/src/member-policy.mjs';
import {pipSizesFromEnv,hasDistanceLevels} from '../../worker/src/pip-size.mjs';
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
// Ordinary execution remains DEMO-gated in MT5, with the existing dry-run switch respected.
// Never borrow execution settings from another agent belonging to the same member.
// A missing agent-matched route fails closed to dry_run, even when a different EA uses demo_execute.
// Rows read with ROUTE_MODE_SQL / m.* already carry the agent-matched route mode and the
// member's exit policy, so delivery needs no extra lookups. The same SQL decides the mode.
const ROUTE_MODE_SQL="(SELECT ic.delivery_mode FROM ingress_connections ic WHERE ic.tenant_id=m.user_id AND ic.agent_id=sl.agent_id AND ic.provider='tradingview' AND ic.status='active' ORDER BY ic.created_at DESC,ic.id DESC LIMIT 1) AS route_delivery_mode";
async function dispatchToMember(env,row,signal,sourceRef){
 let mode;
 if(Object.prototype.hasOwnProperty.call(row,'route_delivery_mode'))mode=row.route_delivery_mode||'dry_run';
 else{const route=await env.DB.prepare("SELECT delivery_mode FROM ingress_connections WHERE tenant_id=? AND agent_id=? AND provider='tradingview' AND status='active' ORDER BY created_at DESC,id DESC LIMIT 1").bind(row.user_id,row.agent_id).first();mode=route?.delivery_mode||'dry_run';}
 const settings=typeof row.policy_json==='string'?executionSettingsFromRow(row):null;
 return createAndDispatch(env,{tenantId:row.user_id,agentId:row.agent_id,sourceType:'telegram',sourceRef,signal,mode,settings});
}
async function telegramApi(env,method,body){
 try{const r=await fetch('https://api.telegram.org/bot'+env.TELEGRAM_BOT_TOKEN+'/'+method,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(8000)});return await r.json();}
 catch{return null;}
}
// Chart-only readings are checked against what the caption still says (side, R:R).
function imageConfidenceIssues(signal,captionText){
 const issues=[];if(!captionText)return issues;
 const side=captionSide(captionText);
 if(side&&side!==signal.side)issues.push({type:'side',caption:side,image:signal.side});
 const rr=riskRewardCheck(signal,statedRiskReward(captionText));
 if(rr&&!rr.ok)issues.push({type:'rr',stated:rr.stated,actual:rr.actual});
 return issues;
}
// Runs non-critical work (member feedback, review-queue rows) without holding the webhook
// response when the runtime offers ctx.waitUntil; otherwise it is awaited as before.
// Only ever called after any trade dispatch of the same row has completed.
function deferrer(ctx){
 return fn=>{const p=Promise.resolve().then(fn).catch(e=>console.warn('Signal follow-up failed: '+String(e?.message||e).slice(0,80)));if(ctx?.waitUntil){ctx.waitUntil(p);return Promise.resolve();}return p;};
}
export async function routeTelegramSignal(update,env,ctx){
 const later=deferrer(ctx);
 const edited=!!(update.edited_message||update.edited_channel_post);
 const original=update.message||update.channel_post||update.edited_message||update.edited_channel_post;
 const imageRef=original?telegramImageRef(original):null;
 const msg=original?{...original,text:original.text||original.caption||''}:null;
 if(!msg||(!msg.text&&!imageRef)||msg.text.startsWith('/')||msg.from?.is_bot||msg.text.startsWith('DrFX SignalBridge\n'))return null;
 const chatId=String(msg.chat?.id||'');if(!chatId)return null;
 let localeRow;const locale=async()=>{if(localeRow===undefined)localeRow=msg.chat?.type==='private'?env.DB.prepare('SELECT language_code FROM site_bot_preferences WHERE telegram_id=?').bind(chatId).first().catch(()=>null):null;return (await localeRow)?.language_code||msg.from?.language_code||'en';};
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
 // Private chats must belong to their authenticated Telegram sender. Channel and group routes
 // use the verified chat ID (group senders are checked per row below); separate queries allow
 // SQLite to use narrow indexes.
 const privateChat=msg.chat?.type==='private';
 if(privateChat&&String(msg.from?.id||'')!==chatId)return Response.json({ok:true,ignored:'PRIVATE_SENDER_MISMATCH'});
 const ownership=privateChat?'u.telegram_id=?':'m.telegram_chat_id=?';
 const rows=await env.DB.prepare('SELECT m.*,sl.agent_id,u.telegram_id AS owner_telegram_id,'+ROUTE_MODE_SQL+' FROM member_signal_settings m JOIN site_users u ON u.id=m.user_id JOIN site_licenses sl ON sl.user_id=u.id WHERE '+ownership+" AND m.telegram_verified=1 AND m.telegram_to_mt5=1 AND u.status='active'").bind(chatId).all();if(!rows.results?.length){if(msg.chat?.type==='private'&&(imageRef||/BUY|SELL|GOLD|XAU|خرید|فروش|طلا/i.test(msg.text))){await later(()=>feedback('Telegram → MT5 is not enabled for your account. Open Mini App → Setup → Account & advanced options → Signal routing; verify your Telegram channel and enable Telegram → MT5. Then forward a fresh signal here.'));return Response.json({ok:true,ignored:'ROUTE_NOT_CONFIGURED'});}return null;}

 // Groups and supergroups: only the route's owner, the chat itself (an anonymous admin) or a
 // channel post may open, manage, close or edit trades. Checked per row, since several members
 // can route one chat; anyone else is ignored silently (no group reply, no review row).
 const groupSenderOk=row=>privateChat||msg.chat?.type==='channel'||String(msg.sender_chat?.id??'')===chatId||(!!row.owner_telegram_id&&!msg.sender_chat&&String(msg.from?.id??'')===String(row.owner_telegram_id));
 const allowed=rows.results.filter(groupSenderOk);if(!allowed.length)return Response.json({ok:true,ignored:'GROUP_SENDER_NOT_AUTHORIZED'});

 // The picture is read at most once per update, and only for an authorized route.
 // A cross-check of a complete caption runs on a tighter budget than a chart-only reading;
 // on timeout the caption (authoritative) is used exactly as when vision is unavailable.
 let ocr;const imageText=(timeoutMs=IMAGE_OCR_TIMEOUT_MS)=>ocr||(ocr=readTelegramImageText(env,imageRef,{timeoutMs}));
 const now=Date.now();
 // Each member route is independent (own user, agent and command row), so a channel
 // signal reaches every subscribed EA in parallel instead of one member after another.
 const handleRow=async row=>{
  const windowSeconds=freshnessWindowSeconds(row.signal_max_age_seconds);
  const ref='member-tg:'+chatId+':'+msg.message_id;
  // Nothing below waits on the member's language before a dispatch: it is read only for messages.
  const reject=(reason,detail,reviewRef=ref)=>later(async()=>{await reviewRow(env,row.user_id,reviewRef,reason);await feedback(rejectionText(reason,await locale(),detail));});
  const dispatch=async(signal,sourceRef,origin)=>{
   const dispatched=await dispatchToMember(env,row,signal,sourceRef);
   // Acknowledge only after the command reached the hub (or was stored for replay).
   await later(async()=>{
    const lang=await locale(),status='Status: '+dispatched.status+(dispatched.reason?' · '+dispatched.reason:'');
    await feedback([describeSignal(signal,lang),sourceLine(origin,lang),status,dispatched.reason==='EA_UPDATE_REQUIRED'?'Your EA needs an update for this signal: download the latest SignalBridge EA from Setup.':'','Execution is confirmed only by an EA/broker receipt in your Daily view.'].filter(Boolean).join('\n'),signal);
   });
  };

  // Edited signal: only the same source may move SL/TP of the trade it opened.
  if(edited){
   const editRef=ref+':edit:'+(Number.isInteger(msg.edit_date)?msg.edit_date:'x');
   const prior=await priorOpenCommand(env,row.user_id,ref);
   if(!prior){await reject('EDITED_MESSAGE_REQUIRES_REVIEW',null,editRef);return;}
   if(!telegramMessageFresh({date:msg.edit_date},now,windowSeconds)){await reject('STALE_SIGNAL',null,editRef);return;}
   if(!OPEN_TRADE_STATES.has(prior.status)){await reject('EDIT_TRADE_NOT_OPEN',prior.status,editRef);return;}
   const before=JSON.parse(prior.payload_json);
   const next=msg.text?parseSignalMessage(msg.text,now,{defaultLots:row.default_lots,maxAgeMs:7*86400_000,pipSizes:pipSizesFromEnv(env)}):{ok:false,reason:'EDITED_MESSAGE_REQUIRES_REVIEW'};
   if(!next.ok){await reject(next.reason,next.detail,editRef);return;}
   // An edit moves an open trade to new prices; a pip distance has no fill to measure from here.
   if(hasDistanceLevels(next.signal.order)){await reject('EDIT_DISTANCE_REQUIRES_PRICE',null,editRef);return;}
   const canonicalSymbol=before.broker_symbol&&next.signal.symbol==='XAUUSD'?before.symbol:next.signal.symbol;
   if(next.signal.side!==before.side||canonicalSymbol!==before.symbol){await reject('EDIT_CHANGES_SIDE_OR_SYMBOL',null,editRef);return;}
   const o=next.signal.order,b=before.order||{};
   if(o.stop_loss===b.stop_loss&&JSON.stringify(o.take_profits)===JSON.stringify(b.take_profits)){await later(()=>reviewRow(env,row.user_id,editRef,'EDIT_NO_TRADE_CHANGE'));return;}
   await dispatch({action:'MANAGE',correlation_id:before.correlation_id,management_event:'MODIFY',order:{stop_loss:o.stop_loss,take_profits:[...o.take_profits]},occurred_at:new Date(now).toISOString()},editRef);
   return;
  }

  // Reply-based management of the trade the replied-to message opened.
  const event=parseManagementCommand(msg.text);
  if(event&&msg.reply_to_message?.message_id&&telegramMessageFresh(msg,now,windowSeconds)){
   const prior=await env.DB.prepare("SELECT payload_json FROM commands WHERE tenant_id=? AND source_type='telegram' AND source_ref=? LIMIT 1").bind(row.user_id,'member-tg:'+chatId+':'+msg.reply_to_message.message_id).first();
   if(prior){const source=JSON.parse(prior.payload_json);await dispatch({action:'MANAGE',correlation_id:source.correlation_id,management_event:event.event,...(event.value!=null?{management_value:event.value}:{}),occurred_at:new Date(now).toISOString()},ref);return;}
  }

  // Ask the owning member to Confirm or Reject. Returns false when no warning could be
  // placed (no private chat, bot unavailable), so the caller falls back to rejecting.
  // raw: the vision model's transcription, kept on the row for audit.
  const requestConfirmation=async({kind,reason,signal,origin,differences=[],issues=[],raw})=>{
   const owner=String(row.owner_telegram_id||'');
   if(!env.TELEGRAM_BOT_TOKEN||!/^[0-9]{1,20}$/.test(owner))return false;
   const warnChat=privateChat?chatId:owner;
   const seconds=confirmWindowSeconds(env),id=crypto.randomUUID(),lang=await locale();
   await env.DB.prepare("UPDATE telegram_signal_confirmations SET status='expired',resolved_at=CURRENT_TIMESTAMP,resolved_by='system' WHERE user_id=? AND status='pending' AND expires_at<?").bind(row.user_id,now).run();
   const inserted=await env.DB.prepare('INSERT INTO telegram_signal_confirmations(id,user_id,source_ref,reason,origin,signal_json,detail_json,owner_telegram_id,warn_chat_id,lang,expires_at) VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(user_id,source_ref) DO NOTHING')
    .bind(id,row.user_id,ref,reason,origin,JSON.stringify(signal),JSON.stringify({differences,issues,...(raw?{ocr_text:String(raw).slice(0,2000)}:{})}),owner,warnChat,lang,now+seconds*1000).run();
   if(inserted.meta?.changes!==1)return true; // Telegram redelivery: the first warning stands.
   const text=confirmationMessage({kind,lang,differences,issues,summary:describeSignal(signal,lang),windowSeconds:seconds});
   const sent=await telegramApi(env,'sendMessage',{chat_id:warnChat,text,protect_content:true,reply_markup:confirmationKeyboard(id,lang),...(privateChat?{reply_parameters:{message_id:msg.message_id,allow_sending_without_reply:true}}:{})});
   if(sent?.ok){await env.DB.prepare('UPDATE telegram_signal_confirmations SET message_id=? WHERE id=?').bind(String(sent.result?.message_id??''),id).run();return true;}
   // An explicit refusal means nobody can answer it; an unknown outcome stays pending (taps still verify chat and owner).
   if(sent&&sent.ok===false){await env.DB.prepare("UPDATE telegram_signal_confirmations SET status='rejected',resolved_at=CURRENT_TIMESTAMP,resolved_by='system' WHERE id=? AND status='pending'").bind(id).run();return false;}
   return true;
  };

  if(!telegramMessageFresh(msg,now,windowSeconds)){await reject('STALE_SIGNAL');return;}
  const confirmOn=mismatchConfirmEnabled(row),crossCheck=env.TELEGRAM_IMAGE_CROSSCHECK!=='off';
  const options={defaultLots:row.default_lots,maxAgeMs:windowSeconds*1000,pipSizes:pipSizesFromEnv(env)};
  const fromCaption=msg.text?parseSignalMessage(msg.text,now,options):null;
  let parsed,origin=null;
  if(imageRef&&fromCaption?.ok){
   // Caption is authoritative; a readable picture that disagrees never auto-executes:
   // the member confirms the caption values, or (option off) it is rejected.
   origin='caption';
   if(env.AI&&crossCheck){const seen=await imageText(crossCheckTimeoutMs(env));if(seen.ok){const fromImage=parseSignalMessage(seen.text,now,options);if(fromImage.ok){const diff=signalDifferences(fromCaption.signal,fromImage.signal);if(diff.length){
    if(confirmOn&&await requestConfirmation({kind:'mismatch',reason:'IMAGE_CAPTION_MISMATCH',signal:fromCaption.signal,origin:'caption',differences:signalFieldDifferences(fromCaption.signal,fromImage.signal),raw:seen.text}))return;
    parsed={ok:false,reason:'IMAGE_CAPTION_MISMATCH',detail:diff.join(', ')};
   }}}}
   parsed=parsed||fromCaption;
  }else if(imageRef){
   const seen=await imageText();
   if(!seen.ok)parsed={ok:false,reason:'IMAGE_UNREADABLE',detail:seen.detail};
   else{
    const fromImage=parseSignalMessage(seen.text,now,options);
    // A transcription must carry an explicit entry so the EA can check the live price against it.
    if(!fromImage.ok)parsed={ok:false,reason:'IMAGE_UNREADABLE',detail:fromImage.reason};
    else if(!fromImage.signal.order?.entry_range&&!fromImage.signal.order?.reference_price)parsed={ok:false,reason:'IMAGE_UNREADABLE',detail:'IMAGE_ENTRY_REQUIRED'};
    else{
     // A chart-only reading never executes by itself: the owner confirms the transcribed values
     // (whatever the mismatch option says); with no way to ask, it is rejected.
     // A reading that contradicts the caption's side or stated R:R is low confidence.
     const issues=crossCheck?imageConfidenceIssues(fromImage.signal,msg.text):[],raw=seen.text;
     if(!issues.length){
      if(await requestConfirmation({kind:'image_only',reason:'IMAGE_SIGNAL_REQUIRES_CONFIRM',signal:fromImage.signal,origin:'image',raw}))return;
      parsed={ok:false,reason:'IMAGE_SIGNAL_REQUIRES_CONFIRM'};
     }else{
      if(confirmOn&&await requestConfirmation({kind:'low_confidence',reason:'IMAGE_LOW_CONFIDENCE',signal:fromImage.signal,origin:'image',issues,raw}))return;
      parsed={ok:false,reason:'IMAGE_LOW_CONFIDENCE',detail:issues.map(i=>i.type==='rr'?'RR 1:'+(i.actual??'?')+' vs 1:'+i.stated:'side').join(', ')};
     }
    }
   }
  }else parsed=fromCaption;
  if(!parsed.ok){await reject(parsed.reason,parsed.detail);return;}
  await dispatch(parsed.signal,ref,origin);
 };
 const settled=await Promise.allSettled(allowed.map(handleRow));
 // Any failure still fails the webhook so Telegram redelivers; commands are idempotent per source.
 const failed=settled.find(r=>r.status==='rejected');if(failed)throw failed.reason;
 return Response.json({ok:true,routed:true});
}

// Confirm / Reject taps on a mismatch warning. Only the member's own Telegram account,
// in the chat the warning went to, can answer; a decision is taken exactly once.
export async function signalConfirmationCallback(cb,env,now=Date.now()){
 const tap=parseConfirmCallback(cb?.data);if(!tap)return null;
 const answer=(text,alert=false)=>env.TELEGRAM_BOT_TOKEN?telegramApi(env,'answerCallbackQuery',{callback_query_id:cb.id,...(text?{text:String(text).slice(0,190),show_alert:alert}:{})}):null;
 const load=()=>env.DB.prepare('SELECT * FROM telegram_signal_confirmations WHERE id=?').bind(tap.id).first();
 const row=await load();const t=confirmStrings(row?.lang||cb?.from?.language_code);
 if(!row){await answer(t.unknown,true);return Response.json({ok:true,ignored:'CONFIRMATION_NOT_FOUND'});}
 const owner=String(cb?.from?.id||'')===String(row.owner_telegram_id)&&String(cb?.message?.chat?.id||'')===String(row.warn_chat_id)&&(!row.message_id||String(cb?.message?.message_id||'')===String(row.message_id));
 if(!owner){await answer(t.notOwner,true);return Response.json({ok:true,ignored:'CONFIRMATION_NOT_OWNER'});}
 const label={confirmed:t.confirmed,rejected:t.rejected,expired:t.expired};
 const already=async()=>{const now=await load();await answer(t.already+' · '+(label[now?.status]||now?.status||''));return Response.json({ok:true,status:now?.status||null,duplicate:true});};
 if(row.status!=='pending')return already();
 const finish=async(status,line)=>{
  if(env.TELEGRAM_BOT_TOKEN&&cb.message?.message_id)await telegramApi(env,'editMessageText',{chat_id:row.warn_chat_id,message_id:cb.message.message_id,text:[String(cb.message.text||'').trim(),line].filter(Boolean).join('\n\n'),reply_markup:{inline_keyboard:[]}});
  await answer(line,status==='expired');
  return Response.json({ok:true,status});
 };
 const close=async(status,by)=>(await env.DB.prepare('UPDATE telegram_signal_confirmations SET status=?,resolved_at=CURRENT_TIMESTAMP,resolved_by=? WHERE id=? AND status=\'pending\'').bind(status,by,tap.id).run()).meta?.changes===1;
 const review=()=>reviewRow(env,row.user_id,row.source_ref,row.reason);
 if(tap.action==='reject'){if(!await close('rejected',String(cb.from.id)))return already();await review();return finish('rejected',t.rejected);}
 if(now>Number(row.expires_at)){if(!await close('expired','system'))return already();await review();return finish('expired',t.expired);}
 const member=await env.DB.prepare("SELECT m.user_id,m.policy_json,m.broker_gold_symbol,sl.agent_id,"+ROUTE_MODE_SQL+" FROM member_signal_settings m JOIN site_users u ON u.id=m.user_id JOIN site_licenses sl ON sl.user_id=u.id WHERE m.user_id=? AND m.telegram_verified=1 AND m.telegram_to_mt5=1 AND u.status='active' LIMIT 1").bind(row.user_id).first();
 if(!member){if(!await close('rejected','route_off'))return already();await review();return finish('rejected',t.routeOff);}
 const claim=await env.DB.prepare("UPDATE telegram_signal_confirmations SET status='confirmed',resolved_at=CURRENT_TIMESTAMP,resolved_by=? WHERE id=? AND status='pending' AND expires_at>=?").bind(String(cb.from.id),tap.id,now).run();
 if(claim.meta?.changes!==1)return already();
 // The decision is the new start of the signal's short validity; the EA re-checks the live price.
 const signal={...JSON.parse(row.signal_json),occurred_at:new Date(now).toISOString(),expires_at:new Date(now+60_000).toISOString()};
 const dispatched=await dispatchToMember(env,member,signal,row.source_ref);
 await env.DB.prepare('UPDATE telegram_signal_confirmations SET command_id=? WHERE id=?').bind(dispatched.command_id||null,tap.id).run();
 return finish('confirmed',t.confirmed+' · '+t.status+': '+dispatched.status+(dispatched.reason?' · '+dispatched.reason:''));
}
