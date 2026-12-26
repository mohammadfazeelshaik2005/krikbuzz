// Hosted edge adapter: D1 is shared across isolates. Socket replay queries the durable log.
function d1Adapter(binding){return {dialect:'d1',first:(sql,...args)=>binding.prepare(sql).bind(...args).first(),all:async(sql,...args)=>(await binding.prepare(sql).bind(...args).all()).results,run:async(sql,...args)=>{const r=await binding.prepare(sql).bind(...args).run();return {changes:r.meta.changes,lastRowId:r.meta.last_row_id}}}}
const READ_TICK_PATHS=new Set(['/api/matches','/api/matches/demo','/api/matches/demo/balls']);
const worker={async fetch(request,env,ctx){const url=new URL(request.url),path=url.pathname,method=request.method;
 const redis=createRedisStore(env);
 if(path==='/ws'){
  const since=Number(url.searchParams.get('since')??0);
  if(request.headers.get('Upgrade')?.toLowerCase()!=='websocket'||url.searchParams.get('matchId')!=='demo'||!Number.isSafeInteger(since)||since<0)return new Response('Invalid WebSocket request',{status:400});
  const pair=new WebSocketPair(),client=pair[0],server=pair[1];server.accept();
  let closed=false,seq=since,chatId=0,busy=false,timer;
  const service=createService(d1Adapter(env.DB),env,()=>{},p=>ctx.waitUntil(p.catch(()=>{})),redis);
  const send=o=>{if(!closed){try{server.send(JSON.stringify(o))}catch{closed=true}}};
  const pump=async()=>{if(busy||closed)return;busy=true;try{await service.advanceClock();const missed=await service.balls(seq);for(const b of missed){if(b.seq>seq){send(b);seq=b.seq}}const messages=await service.chats(chatId);for(const m of messages){send({type:'chat',message:m});chatId=m.id}if(missed.some(b=>b.overComplete))send({type:'leaderboard',leaderboard:await service.leaders()})}catch(e){console.error(e)}finally{busy=false;if(!closed)timer=setTimeout(pump,250)}};
  server.addEventListener('close',()=>{closed=true;clearTimeout(timer)});server.addEventListener('error',()=>{closed=true;clearTimeout(timer)});server.addEventListener('message',()=>{if(!busy){clearTimeout(timer);ctx.waitUntil(pump())}});
  ctx.waitUntil((async()=>{await service.initialize();await pump();send({type:'ready',lastSeq:seq})})());
  return new Response(null,{status:101,webSocket:client});
 }
 if(path.startsWith('/api/')){
  const svc=createService(d1Adapter(env.DB),env,()=>{},p=>ctx.waitUntil(p.catch(()=>{})),redis);
  // Only advance the edge clock on match feed GETs — never on /ask, /ask/stream, /ask/history, /ai/status, /chat, /predictions, /leaderboard, /auth, /health, or /simulate.
  if(method==='GET'&&READ_TICK_PATHS.has(path))await svc.advanceClock();
  return svc.api(request);
 }
 const name=path==='/'?'index.html':path.slice(1), asset=ASSETS[name];if(asset)return new Response(asset.content,{headers:{'Content-Type':asset.type,'Cache-Control':'no-cache','X-Content-Type-Options':'nosniff'}});return new Response('Not found',{status:404})
}};
export default worker;
