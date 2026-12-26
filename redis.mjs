// Upstash Redis REST adapter (Node.js + Cloudflare Worker compatible) with graceful in-memory fallback.
export function createRedisStore(env={}){
 const rawUrl=String(env.UPSTASH_REDIS_REST_URL||'').trim().replace(/\/+$/,'');
 const rawToken=String(env.UPSTASH_REDIS_REST_TOKEN||'').trim();
 const url=(!rawUrl||/^your_/i.test(rawUrl))?'':rawUrl;
 const token=(!rawToken||/^your_/i.test(rawToken))?'':rawToken;
 const enabled=Boolean(url&&token);
 const mem=new Map();
 let hits=0,misses=0,errors=0;

 function pruneMem(key){
  const entry=mem.get(key);
  if(!entry)return null;
  if(entry.expiresAt&&Date.now()>entry.expiresAt){mem.delete(key);return null}
  return entry;
 }
 async function cmd(...args){
  if(!enabled)return null;
  try{
   const r=await fetch(url,{
    method:'POST',
    headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
    body:JSON.stringify(args),
    signal:AbortSignal.timeout(1800)
   });
   if(!r.ok){errors++;return null}
   const j=await r.json();
   if(j?.error){errors++;return null}
   return j?.result??null;
  }catch{errors++;return null}
 }
 async function pipeline(commands){
  if(!enabled)return null;
  try{
   const r=await fetch(url+'/pipeline',{
    method:'POST',
    headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
    body:JSON.stringify(commands),
    signal:AbortSignal.timeout(1800)
   });
   if(!r.ok){errors++;return null}
   return await r.json();
  }catch{errors++;return null}
 }

 async function getJson(key){
  if(enabled){
   const raw=await cmd('GET',key);
   if(raw!==null&&raw!==undefined){
    try{hits++;return JSON.parse(raw)}catch{}
   }
  }
  const entry=pruneMem(key);
  if(entry){hits++;return entry.value}
  misses++;
  return null;
 }
 async function setJson(key,value,ttlSec=60){
  const expiresAt=ttlSec>0?Date.now()+ttlSec*1000:0;
  if(mem.size>500){const first=mem.keys().next().value;if(first!==undefined)mem.delete(first)}
  mem.set(key,{value,expiresAt});
  if(enabled){
   const serialized=JSON.stringify(value);
   if(ttlSec>0)await cmd('SET',key,serialized,'EX',Math.max(1,Math.round(ttlSec)));
   else await cmd('SET',key,serialized);
  }
 }
 async function del(key){
  mem.delete(key);
  if(enabled)await cmd('DEL',key);
 }
 async function incrWithTtl(key,ttlSec=60){
  const sec=Math.max(1,Math.round(ttlSec));
  if(enabled){
   const res=await pipeline([['INCR',key],['EXPIRE',key,sec,'NX']]);
   const count=Number(res?.[0]?.result);
   if(Number.isFinite(count)&&count>0)return count;
  }
  const existing=pruneMem(key);
  if(!existing){
   mem.set(key,{value:1,expiresAt:Date.now()+sec*1000});
   return 1;
  }
  const next=(Number(existing.value)||0)+1;
  existing.value=next;
  return next;
 }
 function getStats(){
  const total=hits+misses;
  return {mode:enabled?'upstash':'memory',enabled,hits,misses,errors,hitRate:total?+(hits/total).toFixed(3):0};
 }
 return {mode:enabled?'upstash':'memory',isEnabled:()=>enabled,getJson,setJson,del,incrWithTtl,getStats};
}
