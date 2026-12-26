import http from 'node:http';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,mkdirSync} from 'node:fs';
import {resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {createService} from './service.mjs';
import {createRedisStore} from './redis.mjs';
import {createPostgresDb} from './db/adapter.mjs';
import {createLocalModerator} from './moderation-local.mjs';
import {INTERVAL} from './core.mjs';
const root=dirname(fileURLToPath(import.meta.url));
let db,closeDb;
if(process.env.DATABASE_URL&&process.env.DB_FILE!==':memory:'){
 db=await createPostgresDb(process.env.DATABASE_URL,{runMigration:true});
 closeDb=()=>db.close();
 console.log('Connected to Supabase PostgreSQL via Drizzle ORM.');
}else{
 const data=process.env.DB_FILE||resolve(root,'data/live.sqlite');
 if(data!==':memory:')mkdirSync(dirname(data),{recursive:true});
 const sqlite=new DatabaseSync(data);
 sqlite.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
 sqlite.exec(readFileSync(resolve(root,'drizzle/0000_init.sql'),'utf8'));
 db={dialect:'sqlite',first:async(sql,...args)=>sqlite.prepare(sql).get(...args)??null,all:async(sql,...args)=>sqlite.prepare(sql).all(...args),run:async(sql,...args)=>{const r=sqlite.prepare(sql).run(...args);return {changes:Number(r.changes),lastRowId:Number(r.lastInsertRowid)}}};
 closeDb=async()=>sqlite.close();
}
const redis=createRedisStore(process.env);
// Local Transformers.js toxicity moderation runs as the primary moderator on a dedicated worker thread.
const localModerator=createLocalModerator(process.env);
const clients=new Set();
let simulatorTimer=null;
function frame(data,opcode=1){const body=Buffer.isBuffer(data)?data:Buffer.from(data);let header;if(body.length<126)header=Buffer.from([0x80|opcode,body.length]);else if(body.length<65536){header=Buffer.alloc(4);header[0]=0x80|opcode;header[1]=126;header.writeUInt16BE(body.length,2)}else{header=Buffer.alloc(10);header[0]=0x80|opcode;header[1]=127;header.writeBigUInt64BE(BigInt(body.length),2)}return Buffer.concat([header,body])}
function send(c,event){if(c.socket.destroyed)return;if(c.socket.writableLength>1024*1024){c.socket.destroy();return}c.socket.write(frame(JSON.stringify(event)))}
function broadcast(event){for(const c of clients){if(c.replaying)c.pending.push(event);else if(event.type!=='ball'||event.seq>c.last){send(c,event);if(event.type==='ball')c.last=event.seq}}}
const service=createService(db,process.env,broadcast,p=>p.catch(()=>{}),redis,localModerator);
const mime={'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8','.json':'application/json','.webmanifest':'application/manifest+json','.svg':'image/svg+xml'};
const files=new Set(['index.html','app.js','styles.css','manifest.webmanifest','sw.js','icon.svg']);
const server=http.createServer(async(req,res)=>{try{const path=new URL(req.url,'http://localhost').pathname;if(path.startsWith('/api/')){let chunks=[],size=0;for await(const chunk of req){size+=chunk.length;if(size>16384){res.writeHead(413,{'Content-Type':'application/json'});return res.end(JSON.stringify({error:'Request too large'}))}chunks.push(chunk)}const request=new Request('http://localhost'+req.url,{method:req.method,headers:req.headers,body:['GET','HEAD'].includes(req.method)?undefined:Buffer.concat(chunks)});const response=await service.api(request);res.writeHead(response.status,Object.fromEntries(response.headers));return res.end(Buffer.from(await response.arrayBuffer()))}const filename=path==='/'?'index.html':path.slice(1);if(!files.has(filename)){res.writeHead(404);return res.end('Not found')}res.writeHead(200,{'Content-Type':mime[filename.slice(filename.lastIndexOf('.'))]||'application/octet-stream','Cache-Control':'no-cache','X-Content-Type-Options':'nosniff'});res.end(readFileSync(resolve(root,'public',filename)))}catch(e){console.error(e);res.writeHead(500);res.end('Server error')}});
server.on('upgrade',async(req,socket,head)=>{let url;try{url=new URL(req.url,'http://localhost');const since=Number(url.searchParams.get('since')??0);if(url.pathname!=='/ws'||url.searchParams.get('matchId')!=='demo'||!Number.isSafeInteger(since)||since<0||!req.headers['sec-websocket-key'])throw Error();const key=createHash('sha1').update(req.headers['sec-websocket-key']+'258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: '+key+'\r\n\r\n');socket.setNoDelay(true);const c={socket,last:since,replaying:true,pending:[],buffer:Buffer.alloc(0)};clients.add(c);const cleanup=()=>clients.delete(c);socket.on('close',cleanup);socket.on('error',()=>{cleanup();socket.destroy()});function read(buf){c.buffer=Buffer.concat([c.buffer,buf]);while(c.buffer.length>=2){let length=c.buffer[1]&127,h=2,opcode=c.buffer[0]&15;const mask=!!(c.buffer[1]&128);if(length===126){if(c.buffer.length<4)return;length=c.buffer.readUInt16BE(2);h=4}else if(length===127){if(c.buffer.length<10)return;const n=c.buffer.readBigUInt64BE(2);if(n>65536n){socket.destroy();return}length=Number(n);h=10}if(!mask||length>65536){socket.destroy();return}if(c.buffer.length<h+4+length)return;const k=c.buffer.subarray(h,h+4),payload=Buffer.from(c.buffer.subarray(h+4,h+4+length));for(let i=0;i<payload.length;i++)payload[i]^=k[i%4];c.buffer=c.buffer.subarray(h+4+length);if(opcode===8){socket.end(frame(payload,8));return}if(opcode===9)socket.write(frame(payload,10));}}socket.on('data',read);if(head.length)read(head);const replay=await service.balls(since);if(c.socket.destroyed)return;for(const b of replay){if(b.seq>c.last){send(c,b);c.last=b.seq}}for(const e of c.pending){if(e.type==='ball'){if(e.seq<=c.last)continue;c.last=e.seq}send(c,e)}c.pending=[];c.replaying=false;send(c,{type:'ready',lastSeq:c.last})}catch(e){if(!socket.destroyed)socket.end('HTTP/1.1 400 Bad Request\r\n\r\n')}});
function startSimulator(){if(simulatorTimer||process.env.DISABLE_SIMULATOR==='1')return;const interval=Number(process.env.BALL_INTERVAL_MS)||INTERVAL;simulatorTimer=setInterval(()=>service.tick().catch(console.error),interval)}
function logStartupDiagnostics(){
 const aiMetrics=service.getAiMetrics();
 const primary=aiMetrics.providers.find(p=>p.name==='primary');
 const secondary=aiMetrics.providers.find(p=>p.name==='secondary');
 const adminSet=Boolean(String(process.env.ADMIN_EMAIL||'').trim()&&String(process.env.ADMIN_PASSWORD||'').trim().length>=8);
 console.log(JSON.stringify({
  event:'startup_diagnostics',
  port:server.address()?.port??(Number(process.env.PORT)||3000),
  database:{dialect:db.dialect,configured:Boolean(process.env.DATABASE_URL&&process.env.DB_FILE!==':memory:'),pooler:Boolean(db.info?.pooler),ssl:Boolean(db.info?.ssl)},
  redis:{mode:redis.mode,configured:redis.isEnabled()},
  localModeration:{enabled:localModerator.enabled(),loaded:localModerator.getStats().loaded,model:localModerator.getStats().model,cacheDir:localModerator.getStats().cacheDir,useWorker:localModerator.getStats().useWorker},
  adminBootstrap:adminSet?'configured':'not_configured',
  ai:{
   mode:aiMetrics.providers.length?'llm':'grounded',
   primary:primary?{configured:true,host:primary.host,model:primary.model}:{configured:false},
   secondary:secondary?{configured:true,host:secondary.host,model:secondary.model}:{configured:false}
  }
 }));
}
await service.initialize();startSimulator();
server.listen(Number(process.env.PORT)||3000,'0.0.0.0',()=>{
 console.log('Krikbuzz Live listening on '+server.address().port+' (db:'+db.dialect+', redis:'+redis.mode+')');
 logStartupDiagnostics();
 if(localModerator.enabled()){
  localModerator.warmup().then(ok=>{
   const lm=localModerator.getStats();
   console.log(JSON.stringify({event:ok?'local_moderation_ready':'local_moderation_unavailable',model:lm.model,loaded:lm.loaded,loadMs:lm.loadMs,workerActive:lm.workerActive,lastError:lm.lastError,processMemoryMb:lm.processMemoryMb}));
  }).catch(()=>{});
 }
});
const heartbeat=setInterval(()=>{for(const c of clients)if(!c.socket.destroyed)c.socket.write(frame(Buffer.from('ping'),9))},30000);
function stop(){if(simulatorTimer){clearInterval(simulatorTimer);simulatorTimer=null}clearInterval(heartbeat);for(const c of clients)c.socket.destroy();server.close(async()=>{await localModerator.close?.().catch(()=>{});await closeDb().catch(()=>{});process.exit(0)})}process.on('SIGTERM',stop);process.on('SIGINT',stop);
