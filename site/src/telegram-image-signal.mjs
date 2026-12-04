// Image signals (chart photos with or without caption).
// The vision model only TRANSCRIBES visible text; the same deterministic parser
// and validators decide whether anything is a trade. Any doubt -> review queue.
export const IMAGE_MAX_BYTES=4*1024*1024;
// Whole-read budgets (getFile + download + vision), not per step.
export const IMAGE_OCR_TIMEOUT_MS=12000;
// A complete caption only waits this long for its cross-check (TELEGRAM_CROSSCHECK_TIMEOUT_MS, 2000–12000).
export const IMAGE_CROSSCHECK_TIMEOUT_MS=6000;
// Price labels stay legible at this long side; larger sizes only add download and vision time.
export const IMAGE_TARGET_LONG_SIDE=1280;
export function crossCheckTimeoutMs(env){
 const n=Number(env?.TELEGRAM_CROSSCHECK_TIMEOUT_MS);
 if(!Number.isInteger(n)||n<=0)return IMAGE_CROSSCHECK_TIMEOUT_MS;
 return Math.min(IMAGE_OCR_TIMEOUT_MS,Math.max(2000,n));
}
export const DEFAULT_OCR_MODEL='@cf/meta/llama-4-scout-17b-16e-instruct';
const IMAGE_TYPES=new Set(['image/jpeg','image/png','image/webp']);
const OCR_PROMPT=[
 'You transcribe trading signals from chart screenshots. Never guess, round, estimate or compute a number.',
 '1. If the image has printed signal text (symbol, BUY or SELL, entry price or entry zone, SL / stop, TP / target lines), copy each item on its own line exactly as written, digit by digit.',
 '2. If there is no such text but the chart shows a long/short position tool (a box split into a profit zone and a stop zone) or labelled horizontal lines (Entry, SL, TP), read each level from its own price label: the coloured tag on the right price axis at that box edge or line, or the number printed on the box or line. Copy that label in full with all its decimals (for example 3735.42), never a nearby round grid number from the axis (such as 3740).',
 '   Then write: the symbol from the chart title; BUY for a long box (profit zone above the entry) or SELL for a short box (profit zone below); "Entry <price>"; "SL <price>"; "TP <price>" (TP1, TP2, TP3 when there are several targets).',
 '3. Leave out any level whose price has no printed label; do not read it off the grid. Ignore candles, watermarks, indicator values and unlabelled axis numbers.',
 '4. If there is neither readable signal text nor labelled levels, reply with exactly: UNREADABLE'
].join('\n');

// Picks the image to read without downloading anything. Photos come in several
// sizes; take the smallest one whose long side reaches IMAGE_TARGET_LONG_SIDE, or the
// largest one within the byte cap and a sane width when none is that big.
export function telegramImageRef(msg){
 if(Array.isArray(msg?.photo)&&msg.photo.length){
  const sizes=msg.photo.filter(p=>typeof p?.file_id==='string'&&(!p.file_size||p.file_size<=IMAGE_MAX_BYTES)&&(!p.width||p.width<=2560));
  sizes.sort((a,b)=>(a.width||0)*(a.height||0)-(b.width||0)*(b.height||0));
  const best=sizes.find(p=>Math.max(p.width||0,p.height||0)>=IMAGE_TARGET_LONG_SIDE)||sizes.at(-1);
  return best?{file_id:best.file_id,file_size:best.file_size||null,kind:'photo'}:{oversize:true,kind:'photo'};
 }
 const d=msg?.document;
 if(d&&typeof d.file_id==='string'&&IMAGE_TYPES.has(String(d.mime_type||'').toLowerCase())){
  if(d.file_size&&d.file_size>IMAGE_MAX_BYTES)return {oversize:true,kind:'document'};
  return {file_id:d.file_id,file_size:d.file_size||null,kind:'document',mime:String(d.mime_type).toLowerCase()};
 }
 return null;
}

function toBase64(bytes){let out='';for(let i=0;i<bytes.length;i+=0x8000)out+=String.fromCharCode.apply(null,bytes.subarray(i,i+0x8000));return btoa(out);}
function mimeOf(path,header,fallback){
 const h=String(header||'').split(';')[0].trim().toLowerCase();if(IMAGE_TYPES.has(h))return h;
 if(/\.jpe?g$/i.test(path))return 'image/jpeg';if(/\.png$/i.test(path))return 'image/png';if(/\.webp$/i.test(path))return 'image/webp';
 return IMAGE_TYPES.has(fallback)?fallback:null;
}
function withTimeout(promise,ms){let timer;return Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('OCR_TIMEOUT')),Math.max(0,ms))})]).finally(()=>clearTimeout(timer));}

// Returns {ok:true,text} or {ok:false,reason:'IMAGE_UNREADABLE',detail}.
// The bot token is used only inside request URLs and never appears in results.
export async function readTelegramImageText(env,ref,{fetchImpl=fetch,timeoutMs=IMAGE_OCR_TIMEOUT_MS}={}){
 const fail=detail=>({ok:false,reason:'IMAGE_UNREADABLE',detail});
 if(!ref)return fail('NO_IMAGE');
 if(ref.oversize)return fail('IMAGE_TOO_LARGE');
 if(!env?.AI||typeof env.AI.run!=='function')return fail('VISION_NOT_CONFIGURED');
 if(!env.TELEGRAM_BOT_TOKEN)return fail('BOT_NOT_CONFIGURED');
 // One deadline for the whole read: a slow getFile or download eats into the vision time.
 const deadline=Date.now()+timeoutMs,left=()=>Math.max(1,deadline-Date.now());
 try{
  const info=await withTimeout(fetchImpl('https://api.telegram.org/bot'+env.TELEGRAM_BOT_TOKEN+'/getFile',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({file_id:ref.file_id}),signal:AbortSignal.timeout(Math.min(8000,left()))}).then(r=>r.json()),left());
  const path=info?.result?.file_path;
  if(!info?.ok||typeof path!=='string'||!/^[A-Za-z0-9_./-]{1,256}$/.test(path)||path.includes('..'))return fail('FILE_UNAVAILABLE');
  if(info.result.file_size&&info.result.file_size>IMAGE_MAX_BYTES)return fail('IMAGE_TOO_LARGE');
  const res=await withTimeout(fetchImpl('https://api.telegram.org/file/bot'+env.TELEGRAM_BOT_TOKEN+'/'+path,{signal:AbortSignal.timeout(Math.min(8000,left()))}),left());
  if(!res.ok)return fail('FILE_UNAVAILABLE');
  const declared=Number(res.headers.get('content-length')||0);if(declared>IMAGE_MAX_BYTES)return fail('IMAGE_TOO_LARGE');
  const bytes=new Uint8Array(await withTimeout(res.arrayBuffer(),left()));if(!bytes.length||bytes.length>IMAGE_MAX_BYTES)return fail(bytes.length?'IMAGE_TOO_LARGE':'FILE_UNAVAILABLE');
  const mime=mimeOf(path,res.headers.get('content-type'),ref.mime||'image/jpeg');if(!mime)return fail('UNSUPPORTED_IMAGE');
  const model=typeof env.TELEGRAM_OCR_MODEL==='string'&&/^@cf\/[A-Za-z0-9._\/-]{3,120}$/.test(env.TELEGRAM_OCR_MODEL)?env.TELEGRAM_OCR_MODEL:DEFAULT_OCR_MODEL;
  const out=await withTimeout(env.AI.run(model,{messages:[{role:'user',content:[{type:'text',text:OCR_PROMPT},{type:'image_url',image_url:{url:'data:'+mime+';base64,'+toBase64(bytes)}}]}],max_tokens:300,temperature:0}),left());
  const text=typeof out==='string'?out:typeof out?.response==='string'?out.response:'';
  const clean=text.replace(/```[a-z]*|```/gi,'').trim().slice(0,2000);
  if(clean.length<8||/\bUNREADABLE\b/i.test(clean))return fail('NO_SIGNAL_TEXT');
  return {ok:true,text:clean};
 }catch(e){return fail(e?.message==='OCR_TIMEOUT'||e?.name==='TimeoutError'?'OCR_TIMEOUT':'OCR_FAILED');}
}

// Fields that must agree when both the caption and the picture carry a signal.
// Entry is compared only when both name one (a market caption may omit it).
const entryKey=o=>o?.entry_range?o.entry_range.min+'-'+o.entry_range.max:Number.isFinite(o?.reference_price)?String(o.reference_price):null;
const offsetKey=o=>o?o.value+' '+o.unit:'';
const sameOffsets=(a,b)=>{const x=a?.take_profit_distances||[],y=b?.take_profit_distances||[];return Math.max(x.length,y.length)===0||[0,1,2].every(i=>offsetKey(x[i])===offsetKey(y[i]));};
export function signalDifferences(a,b){
 const diff=[];const oa=a?.order||{},ob=b?.order||{};
 if(a?.side!==b?.side)diff.push('side');
 if(a?.symbol!==b?.symbol)diff.push('symbol');
 const ea=entryKey(oa),eb=entryKey(ob);if(ea&&eb&&ea!==eb)diff.push('entry');
 if(oa.stop_loss!==ob.stop_loss||offsetKey(oa.stop_loss_distance)!==offsetKey(ob.stop_loss_distance))diff.push('SL');
 const ta=oa.take_profits||[],tb=ob.take_profits||[];
 if(ta.length!==tb.length||ta.some((v,i)=>v!==tb[i])||!sameOffsets(oa,ob))diff.push('TP');
 return diff;
}
