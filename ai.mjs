export function normalizeChatCompletionsUrl(rawBase){
 let base=String(rawBase||'https://api.groq.com/openai/v1').trim().replace(/\/+$/,'');
 base=base.replace(/(?:\/chat\/completions)+$/i,'');
 base=base.replace(/\/v1(?:\/v1)+$/i,'/v1').replace(/\/openai(?:\/openai)+$/i,'/openai').replace(/\/v1beta(?:\/v1beta)+$/i,'/v1beta');
 if(/^https:\/\/generativelanguage\.googleapis\.com$/i.test(base))base+='/v1beta/openai';
 else if(/^https:\/\/generativelanguage\.googleapis\.com\/v1(?:beta)?$/i.test(base))base+='/openai';
 else if(/^https:\/\/generativelanguage\.googleapis\.com\/v1beta\/openai\/v1$/i.test(base))base='https://generativelanguage.googleapis.com/v1beta/openai';
 else if(/^https:\/\/api\.groq\.com$/i.test(base))base+='/openai/v1';
 else if(/^https:\/\/api\.groq\.com\/openai$/i.test(base))base+='/v1';
 return base+'/chat/completions';
}
export function redactSecrets(text){
 return String(text||'').replace(/(AQ\.[A-Za-z0-9._-]+|AIza[A-Za-z0-9_-]{16,}|gsk_[A-Za-z0-9_-]{12,}|sk-[A-Za-z0-9_-]{16,})/g,'[redacted]');
}
export function extractProviderError(errBody){
 const entry=Array.isArray(errBody)?errBody[0]:errBody;
 const raw=entry?.error?.message??entry?.message??'';
 return redactSecrets(String(raw)).replace(/\s+/g,' ').trim().slice(0,220);
}
export function isDailyQuotaError(status,detail=''){
 if(status!==429)return false;
 return /exceeded your current quota|billing|per.?day|daily|\brpd\b|free_tier.*quota|insufficient_quota/i.test(String(detail));
}
export function parseRetryAfterMs(headerVal,detail=''){
 if(headerVal){
  const s=String(headerVal).trim();
  if(/^\d+(?:\.\d+)?$/.test(s))return Math.min(60000,Math.max(0,Math.round(Number(s)*1000)));
  const ts=Date.parse(s);
  if(Number.isFinite(ts))return Math.min(60000,Math.max(0,ts-Date.now()));
 }
 // Parse hints like "try again in 14m24s" or "try again in 12.5s" from provider JSON messages.
 const m=String(detail||'').match(/try again in\s+(?:(\d+)h)?(?:(\d+)m)?(?:(\d+(?:\.\d+)?)s)?/i);
 if(m&&(m[1]||m[2]||m[3])){
  const ms=((Number(m[1])||0)*3600+(Number(m[2])||0)*60+(Number(m[3])||0))*1000;
  if(ms>0)return Math.min(3600000,Math.round(ms));
 }
 return 0;
}
const cleanEnv=v=>{const s=String(v??'').trim();return (!s||/^your_/i.test(s))?'':s};
function inferDefaultBaseUrl(key,fallback){
 if(key.startsWith('gsk_'))return 'https://api.groq.com/openai/v1';
 if(key.startsWith('AIza')||key.startsWith('AQ.'))return 'https://generativelanguage.googleapis.com/v1beta/openai';
 return fallback;
}
function inferDefaultModel(url,fallback){
 if(/generativelanguage\.googleapis\.com/i.test(url))return 'gemini-3.5-flash-lite';
 if(/api\.groq\.com/i.test(url))return 'openai/gpt-oss-20b';
 return fallback;
}
export function classifyProviderHttpError(status,detail,url){
 const suffix=detail?' '+detail:'';
 switch(status){
  case 400:return {errorType:'bad_request',status:400,dailyQuota:false,retryable:false,fallbackEligible:false,message:'AI provider rejected the request (HTTP 400).'+suffix};
  case 401:return {errorType:'auth',status:502,dailyQuota:false,retryable:false,fallbackEligible:false,message:'AI provider authentication failed (HTTP 401). Please verify server AI credentials.'+suffix};
  case 403:return {errorType:'forbidden',status:502,dailyQuota:false,retryable:false,fallbackEligible:false,message:'AI provider denied access (HTTP 403). Check API key permissions and model access.'+suffix};
  case 404:return {errorType:'invalid_model',status:502,dailyQuota:false,retryable:false,fallbackEligible:false,message:'AI provider returned HTTP 404 (invalid endpoint or unavailable model for '+url+').'+suffix};
  case 429:{
   const daily=isDailyQuotaError(429,detail);
   return {errorType:daily?'daily_quota':'quota',status:429,dailyQuota:daily,retryable:!daily,fallbackEligible:true,message:(daily?'AI provider daily quota or billing limit exceeded (HTTP 429).':'AI provider rate limit exceeded (HTTP 429). Please try again shortly.')+suffix};
  }
  default:return {errorType:'provider',status:status>=500?503:502,dailyQuota:false,retryable:status>=500,fallbackEligible:status>=500,message:'AI provider returned HTTP '+status+'.'+suffix};
 }
}
const clampInt=(v,min,max,def)=>{const n=Number(v);return Number.isFinite(n)?Math.min(max,Math.max(min,Math.round(n))):def};
const sleepMs=ms=>new Promise(r=>setTimeout(r,ms));

export function createAiManager(env={},redis=null){
 const chatRpmLimit=clampInt(env.AI_CHAT_REQUESTS_PER_MINUTE,1,1000,30);
 const chatDailyLimit=clampInt(env.AI_CHAT_DAILY_LIMIT,1,50000,500);
 const maxRpm=clampInt(env.AI_MAX_RPM,1,1000,Math.max(chatRpmLimit,30));
 // Separate per-feature RPM budgets so background commentary never drains interactive quotas.
 const commentaryMaxRpm=clampInt(env.AI_COMMENTARY_MAX_RPM,1,200,Math.max(4,Math.floor(maxRpm*0.35)));
 const askMaxRpm=clampInt(env.AI_ASK_MAX_RPM,1,500,Math.max(10,Math.floor(maxRpm*0.5)));
 const moderationMaxRpm=clampInt(env.AI_MODERATION_MAX_RPM,1,500,Math.max(10,Math.floor(maxRpm*0.5)));
 const featureRpmLimits={commentary:commentaryMaxRpm,ask:askMaxRpm,moderation:moderationMaxRpm,summary:Math.max(2,Math.floor(maxRpm*0.2)),other:maxRpm};
 const featureTimestamps={commentary:[],ask:[],moderation:[],summary:[],other:[]};
 const maxConcurrency=clampInt(env.AI_MAX_CONCURRENCY,1,16,3);
 const maxQueueSize=clampInt(env.AI_MAX_QUEUE_SIZE,1,100,24);
 const circuitThreshold=clampInt(env.AI_CIRCUIT_THRESHOLD,1,20,3);
 const circuitCooldownMs=clampInt(env.AI_CIRCUIT_COOLDOWN_MS,5000,600000,60000);
 const quotaCooldownMs=clampInt(env.AI_QUOTA_COOLDOWN_MS,10000,3600000,300000);
 const maxRetries=clampInt(env.AI_MAX_RETRIES,0,3,1);
 const cacheTtlMs=clampInt(env.AI_CACHE_TTL_MS,5000,86400000,3600000);
 const cacheTtlSec=Math.max(5,Math.round(cacheTtlMs/1000));
 const cacheMaxEntries=150;

 const providers=[];
 const primaryKey=cleanEnv(env.LLM_API_KEY);
 if(primaryKey){
  const primaryBase=cleanEnv(env.LLM_BASE_URL)||inferDefaultBaseUrl(primaryKey,'https://api.groq.com/openai/v1');
  const primaryUrl=normalizeChatCompletionsUrl(primaryBase);
  const primaryModel=cleanEnv(env.LLM_MODEL)||inferDefaultModel(primaryUrl,'llama-3.3-70b-versatile');
  providers.push({
   name:'primary',
   key:primaryKey,
   url:primaryUrl,
   host:(()=>{try{return new URL(primaryUrl).hostname}catch{return 'invalid-url'}})(),
   model:primaryModel,
   failures:0,openUntil:0,quotaExhausted:false
  });
 }
 const fallbackKey=cleanEnv(env.FALLBACK_LLM_API_KEY);
 if(fallbackKey){
  const fallbackBase=cleanEnv(env.FALLBACK_LLM_BASE_URL)||inferDefaultBaseUrl(fallbackKey,'https://api.groq.com/openai/v1');
  const fallbackUrl=normalizeChatCompletionsUrl(fallbackBase);
  const fallbackModel=cleanEnv(env.FALLBACK_LLM_MODEL)||inferDefaultModel(fallbackUrl,'openai/gpt-oss-20b');
  providers.push({
   name:'secondary',
   key:fallbackKey,
   url:fallbackUrl,
   host:(()=>{try{return new URL(fallbackUrl).hostname}catch{return 'invalid-url'}})(),
   model:fallbackModel,
   failures:0,openUntil:0,quotaExhausted:false
  });
 }
 // Optional dedicated lightweight moderation provider/model (uses primary/secondary if unset).
 const modProviders=[];
 const modKey=cleanEnv(env.MODERATION_LLM_API_KEY);
 if(modKey){
  const modBase=cleanEnv(env.MODERATION_LLM_BASE_URL)||inferDefaultBaseUrl(modKey,'https://generativelanguage.googleapis.com/v1beta/openai');
  const modUrl=normalizeChatCompletionsUrl(modBase);
  const modModel=cleanEnv(env.MODERATION_LLM_MODEL)||inferDefaultModel(modUrl,'gemini-3.5-flash-lite');
  modProviders.push({
   name:'moderation',
   key:modKey,
   url:modUrl,
   host:(()=>{try{return new URL(modUrl).hostname}catch{return 'invalid-url'}})(),
   model:modModel,
   failures:0,openUntil:0,quotaExhausted:false
  });
 }

 let activeCount=0;
 // Separate priority queues so background commentary never blocks moderation or Ask the Match.
 const moderationQueue=[];
 const askQueue=[];
 const commentaryQueue=[];
 const inflight=new Map();
 const generalCache=new Map();
 const requestTimestamps=[];
 const reserveRatio=0.6; // Background commentary yields above 60% RPM budget.

 const stats={
  totalRequests:0,
  succeeded:0,
  failed:0,
  http429Count:0,
  dailyQuotaHits:0,
  fallbackProviderUses:0,
  cacheHits:0,
  cacheMisses:0,
  dedupHits:0,
  totalLatencyMs:0,
  completedTimed:0,
  promptTokens:0,
  completionTokens:0,
  totalTokens:0,
  requestsByFeature:{ask:0,commentary:0,moderation:0,summary:0,other:0},
  commentaryBatchesSent:0,
  commentaryBallsAiCompleted:0,
  commentaryBallsSkippedQuota:0,
  commentaryPendingCount:0
 };

 function pruneRpm(now=Date.now()){
  while(requestTimestamps.length&&now-requestTimestamps[0]>=60000)requestTimestamps.shift();
  for(const arr of Object.values(featureTimestamps)){
   while(arr.length&&now-arr[0]>=60000)arr.shift();
  }
 }
 function canAcceptFeatureRpm(feature){
  pruneRpm();
  const f=featureTimestamps[feature]?feature:'other';
  const lim=featureRpmLimits[f]??maxRpm;
  return requestTimestamps.length<maxRpm&&featureTimestamps[f].length<lim;
 }
 function providerOpen(p,now=Date.now()){
  if(p.openUntil>now)return true;
  if(p.openUntil&&p.openUntil<=now){p.openUntil=0;p.failures=0;p.quotaExhausted=false}
  return false;
 }
 function recordSuccess(p,latencyMs,usage){
  p.failures=0;p.openUntil=0;p.quotaExhausted=false;
  stats.succeeded++;
  stats.totalLatencyMs+=latencyMs;stats.completedTimed++;
  if(usage){
   stats.promptTokens+=Number(usage.prompt_tokens)||0;
   stats.completionTokens+=Number(usage.completion_tokens)||0;
   stats.totalTokens+=Number(usage.total_tokens)||0;
  }
 }
 function recordFailure(p,err,retryAfterMs=0){
  stats.failed++;
  if(err.errorType==='quota'||err.errorType==='daily_quota')stats.http429Count++;
  if(err.dailyQuota){
   stats.dailyQuotaHits++;
   p.quotaExhausted=true;
   p.openUntil=Date.now()+Math.max(quotaCooldownMs,retryAfterMs);
   return;
  }
  if(err.fallbackEligible){
   p.failures++;
   if(retryAfterMs>0)p.openUntil=Math.max(p.openUntil,Date.now()+retryAfterMs);
   if(p.failures>=circuitThreshold)p.openUntil=Math.max(p.openUntil,Date.now()+circuitCooldownMs);
  }
 }
 function canAcceptRpm(){
  pruneRpm();
  return requestTimestamps.length<maxRpm;
 }
 function totalQueueSize(){return moderationQueue.length+askQueue.length+commentaryQueue.length}
 function pump(){
  while(activeCount<maxConcurrency&&totalQueueSize()>0){
   const job=moderationQueue.shift()??askQueue.shift()??commentaryQueue.shift();
   if(!job)break;
   activeCount++;
   job.run().finally(()=>{activeCount--;pump()});
  }
 }
 function enqueue(feature,priority,run){
  const q=feature==='moderation'?moderationQueue:(priority==='high'?askQueue:commentaryQueue);
  if(totalQueueSize()>=maxQueueSize){
   if(priority==='low')return Promise.resolve({ok:false,content:null,errorType:'queue_full',status:429,fallbackEligible:false,retryable:false,dailyQuota:false,message:'AI queue is full; background task skipped.'});
   if(commentaryQueue.length)commentaryQueue.pop().resolve({ok:false,content:null,errorType:'preempted',status:429,fallbackEligible:false,retryable:false,dailyQuota:false,message:'Preempted by higher-priority request.'});
   else return Promise.resolve({ok:false,content:null,errorType:'queue_full',status:429,fallbackEligible:false,retryable:false,dailyQuota:false,message:'AI service is busy. Please retry shortly.'});
  }
  return new Promise(resolve=>{
   q.push({resolve,run:async()=>{resolve(await run())}});
   pump();
  });
 }

 async function executeOnProvider(p,bodyObj,timeoutMs,stream,onDelta,retriesAllowed){
  let attempt=0;
  while(true){
   if(!canAcceptRpm())return {ok:false,content:null,errorType:'rpm_limit',status:429,dailyQuota:false,retryable:false,fallbackEligible:false,message:'AI requests-per-minute limit reached ('+maxRpm+' RPM). Please try again shortly.'};
   const t0=performance.now();
   stats.totalRequests++;
   requestTimestamps.push(Date.now());
   try{
    const r=await fetch(p.url,{
     method:'POST',
     headers:{Authorization:'Bearer '+p.key,'Content-Type':'application/json',Connection:'keep-alive',...(stream?{Accept:'text/event-stream'}:{})},
     body:JSON.stringify({...bodyObj,model:p.model,...(stream?{stream:true}:{})}),
     signal:AbortSignal.timeout(timeoutMs)
    });
    if(!r.ok){
     let detail='';
     try{
      const txt=await r.text();
      try{detail=extractProviderError(JSON.parse(txt))}catch{detail=redactSecrets(txt).replace(/\s+/g,' ').trim().slice(0,220)}
     }catch{}
     const retryAfterMs=parseRetryAfterMs(r.headers.get('retry-after'),detail);
     const classified=classifyProviderHttpError(r.status,detail,p.url);
     recordFailure(p,classified,retryAfterMs);
     if(classified.retryable&&attempt<retriesAllowed&&!classified.dailyQuota){
      attempt++;
      const jitter=Math.floor(Math.random()*250);
      const waitMs=Math.min(4000,retryAfterMs||350*Math.pow(2,attempt-1)+jitter);
      await sleepMs(waitMs);
      continue;
     }
     return {ok:false,content:null,provider:p.name,...classified};
    }
    if(stream){
     const ct=r.headers.get('content-type')||'';
     if(!ct.includes('text/event-stream')||!r.body){
      const v=await r.json();
      const content=v?.choices?.[0]?.message?.content?.trim()??'';
      if(!content){const err={errorType:'empty',status:502,dailyQuota:false,retryable:false,fallbackEligible:false,message:'AI provider returned an empty response.'};recordFailure(p,err);return {ok:false,content:null,provider:p.name,...err}}
      if(onDelta)onDelta(content);
      recordSuccess(p,performance.now()-t0,v?.usage);
      return {ok:true,content,provider:p.name,errorType:null,status:200,message:null};
     }
     const reader=r.body.getReader();
     const decoder=new TextDecoder();
     let buf='',full='',usage=null;
     while(true){
      const {done,value}=await reader.read();
      if(done)break;
      buf+=decoder.decode(value,{stream:true});
      const lines=buf.split(/\r?\n/);
      buf=lines.pop()||'';
      for(const line of lines){
       const trimmed=line.trim();
       if(!trimmed.startsWith('data:'))continue;
       const payload=trimmed.slice(5).trim();
       if(!payload||payload==='[DONE]')continue;
       try{
        const parsed=JSON.parse(payload);
        if(parsed?.usage)usage=parsed.usage;
        const chunk=parsed?.choices?.[0]?.delta?.content??parsed?.choices?.[0]?.message?.content??'';
        if(chunk){full+=chunk;if(onDelta)onDelta(chunk)}
       }catch{}
      }
     }
     const content=full.trim();
     if(!content){const err={errorType:'empty',status:502,dailyQuota:false,retryable:false,fallbackEligible:false,message:'AI provider returned an empty response.'};recordFailure(p,err);return {ok:false,content:null,provider:p.name,...err}}
     recordSuccess(p,performance.now()-t0,usage);
     return {ok:true,content,provider:p.name,errorType:null,status:200,message:null};
    }
    const v=await r.json();
    const content=v?.choices?.[0]?.message?.content?.trim()??'';
    if(!content){const err={errorType:'empty',status:502,dailyQuota:false,retryable:false,fallbackEligible:false,message:'AI provider returned an empty response.'};recordFailure(p,err);return {ok:false,content:null,provider:p.name,...err}}
    recordSuccess(p,performance.now()-t0,v?.usage);
    return {ok:true,content,provider:p.name,errorType:null,status:200,message:null};
   }catch(e){
    const isTimeout=e?.name==='TimeoutError'||e?.name==='AbortError';
    const err={errorType:isTimeout?'timeout':'network',status:isTimeout?504:503,dailyQuota:false,retryable:!isTimeout,fallbackEligible:true,message:isTimeout?'AI provider timed out. Please retry.':'Unable to reach the AI provider. Please retry.'};
    recordFailure(p,err);
    if(err.retryable&&attempt<retriesAllowed){
     attempt++;
     await sleepMs(300+Math.floor(Math.random()*200));
     continue;
    }
    return {ok:false,content:null,provider:p.name,...err};
   }
  }
 }

 async function request({feature='other',priority='high',system,input,maxTokens=64,timeoutMs=4500,stream=false,onDelta=null,dedupeKey=null,retries=null}){
  const chain=feature==='moderation'&&modProviders.length?[...modProviders,...providers]:providers;
  if(!chain.length)return {ok:false,content:null,errorType:'missing_credentials',status:503,dailyQuota:false,retryable:false,fallbackEligible:false,message:'AI assistant is temporarily unavailable (provider credentials not configured on server).'};
  // Reserve interactive capacity: skip background commentary when RPM usage exceeds 60% budget.
  if(priority==='low'){
   pruneRpm();
   if(requestTimestamps.length>=Math.max(1,Math.floor(maxRpm*reserveRatio))){
    return {ok:false,content:null,errorType:'reserved_capacity',status:429,dailyQuota:false,retryable:false,fallbackEligible:false,message:'Reserved AI capacity for interactive moderation and chat.'};
   }
  }
  if(dedupeKey&&inflight.has(dedupeKey)){stats.dedupHits++;return inflight.get(dedupeKey)}
  const feat=stats.requestsByFeature[feature]!==undefined?feature:'other';
  if(!canAcceptFeatureRpm(feat)){
   return {ok:false,content:null,errorType:'feature_budget',status:429,dailyQuota:false,retryable:false,fallbackEligible:false,message:`AI ${feat} RPM budget reached (${featureRpmLimits[feat]} RPM).`};
  }
  stats.requestsByFeature[feat]++;
  const retryBudget=retries!==null?retries:(priority==='high'?maxRetries:0);
  const bodyObj={temperature:0,max_tokens:maxTokens,messages:[{role:'system',content:system},{role:'user',content:JSON.stringify(input)}]};
  const promise=enqueue(feature,priority,async()=>{
   let lastErr=null;
   for(let i=0;i<chain.length;i++){
    const p=chain[i];
    if(providerOpen(p)){
     lastErr={ok:false,content:null,provider:p.name,errorType:p.quotaExhausted?'daily_quota':'circuit_open',status:p.quotaExhausted?429:503,dailyQuota:p.quotaExhausted,retryable:false,fallbackEligible:true,message:p.quotaExhausted?'AI provider daily quota or billing limit exceeded (circuit open).':'AI provider temporarily paused after repeated failures (circuit open).'};
     continue;
    }
    featureTimestamps[feat].push(Date.now());
    const res=await executeOnProvider(p,bodyObj,timeoutMs,stream,onDelta,retryBudget);
    if(res.ok){if(i>0)stats.fallbackProviderUses++;return res}
    lastErr=res;
    // Never switch providers automatically for invalid credentials or configuration errors.
    if(!res.fallbackEligible)return res;
   }
   return lastErr??{ok:false,content:null,errorType:'unavailable',status:503,dailyQuota:false,retryable:false,fallbackEligible:false,message:'All configured AI providers are temporarily unavailable.'};
  });
  if(dedupeKey){
   inflight.set(dedupeKey,promise);
   promise.finally(()=>inflight.delete(dedupeKey));
  }
  return promise;
 }

 async function getCachedGeneral(question){
  const norm=String(question??'').trim().toLowerCase().replace(/\s+/g,' ');
  if(!norm)return null;
  const hit=generalCache.get(norm);
  if(hit&&Date.now()<=hit.expiresAt){stats.cacheHits++;return hit.value}
  if(hit)generalCache.delete(norm);
  if(redis){
   const rHit=await redis.getJson('kb:ai:gen:'+norm.slice(0,160));
   if(rHit?.answer){
    generalCache.set(norm,{value:rHit.answer,expiresAt:Date.now()+cacheTtlMs});
    stats.cacheHits++;
    return rHit.answer;
   }
  }
  return null;
 }
 async function setCachedGeneral(question,value){
  const norm=String(question??'').trim().toLowerCase().replace(/\s+/g,' ');
  if(!norm||!value)return;
  if(generalCache.size>=cacheMaxEntries){
   const oldest=generalCache.keys().next().value;
   if(oldest!==undefined)generalCache.delete(oldest);
  }
  generalCache.set(norm,{value,expiresAt:Date.now()+cacheTtlMs});
  stats.cacheMisses++;
  if(redis)await redis.setJson('kb:ai:gen:'+norm.slice(0,160),{answer:value},cacheTtlSec);
 }
 async function checkUserChatQuota(userKey){
  if(!redis)return {allowed:true,rpmCount:0,dailyCount:0,chatRpmLimit,chatDailyLimit};
  const minuteBucket=Math.floor(Date.now()/60000);
  const dayBucket=new Date().toISOString().slice(0,10);
  const safeUser=String(userKey||'anon').slice(0,64);
  const [rpmCount,dailyCount]=await Promise.all([
   redis.incrWithTtl(`kb:rl:ai:rpm:${safeUser}:${minuteBucket}`,65),
   redis.incrWithTtl(`kb:rl:ai:day:${safeUser}:${dayBucket}`,86400)
  ]);
  if(rpmCount>chatRpmLimit)return {allowed:false,reason:'rpm',message:`Chatbot rate limit reached (${chatRpmLimit} questions per minute). Please wait a moment.`,rpmCount,dailyCount,chatRpmLimit,chatDailyLimit};
  if(dailyCount>chatDailyLimit)return {allowed:false,reason:'daily',message:`Daily chatbot limit reached (${chatDailyLimit} questions per day).`,rpmCount,dailyCount,chatRpmLimit,chatDailyLimit};
  return {allowed:true,rpmCount,dailyCount,chatRpmLimit,chatDailyLimit};
 }
 function noteCommentaryBatch(ballCount){stats.commentaryBatchesSent++;stats.commentaryPendingCount=Math.max(0,stats.commentaryPendingCount)}
 function setCommentaryPending(n){stats.commentaryPendingCount=n}
 function noteCommentaryResult(completed,skippedQuota=0){stats.commentaryBallsAiCompleted+=completed;stats.commentaryBallsSkippedQuota+=skippedQuota}
 function isAvailable(){
  if(!providers.length)return false;
  return providers.some(p=>!providerOpen(p));
 }
 function hasConfiguredProvider(){return providers.length>0||modProviders.length>0}
 function hasModerationProvider(){return providers.length>0||modProviders.length>0}
 function getMetrics(){
  pruneRpm();
  const totalLookups=stats.cacheHits+stats.cacheMisses;
  return {
   totalRequests:stats.totalRequests,
   requestsPerMinute:requestTimestamps.length,
   maxRpm,
   featureRpmBudgets:{...featureRpmLimits},
   featureRpmUsed:Object.fromEntries(Object.entries(featureTimestamps).map(([k,v])=>[k,v.length])),
   chatLimits:{requestsPerMinute:chatRpmLimit,dailyLimit:chatDailyLimit},
   requestsByFeature:{...stats.requestsByFeature},
   succeeded:stats.succeeded,
   failed:stats.failed,
   http429Count:stats.http429Count,
   dailyQuotaHits:stats.dailyQuotaHits,
   averageLatencyMs:stats.completedTimed?+(stats.totalLatencyMs/stats.completedTimed).toFixed(2):0,
   tokens:{prompt:stats.promptTokens,completion:stats.completionTokens,total:stats.totalTokens},
   queueSize:totalQueueSize(),
   queues:{moderation:moderationQueue.length,ask:askQueue.length,commentary:commentaryQueue.length},
   highQueueSize:moderationQueue.length+askQueue.length,
   lowQueueSize:commentaryQueue.length,
   cacheHits:stats.cacheHits,
   cacheMisses:stats.cacheMisses,
   cacheHitRate:totalLookups?+(stats.cacheHits/totalLookups).toFixed(3):0,
   dedupHits:stats.dedupHits,
   fallbackProviderUses:stats.fallbackProviderUses,
   commentary:{
    batchesSent:stats.commentaryBatchesSent,
    ballsAiCompleted:stats.commentaryBallsAiCompleted,
    ballsPending:stats.commentaryPendingCount,
    ballsSkippedQuota:stats.commentaryBallsSkippedQuota
   },
   providers:providers.map(p=>({
    name:p.name,
    host:p.host,
    model:p.model,
    circuitOpen:providerOpen(p),
    quotaExhausted:p.quotaExhausted,
    cooldownRemainingMs:Math.max(0,p.openUntil-Date.now())
   }))
  };
 }
 return {request,getCachedGeneral,setCachedGeneral,checkUserChatQuota,noteCommentaryBatch,setCommentaryPending,noteCommentaryResult,isAvailable,hasConfiguredProvider,getMetrics};
}
