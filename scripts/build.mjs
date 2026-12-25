import {mkdirSync,readFileSync,writeFileSync,cpSync} from 'node:fs';
mkdirSync('dist/server',{recursive:true});mkdirSync('dist/.openai',{recursive:true});
const types={'index.html':'text/html; charset=utf-8','app.js':'text/javascript; charset=utf-8','styles.css':'text/css; charset=utf-8','manifest.webmanifest':'application/manifest+json','sw.js':'text/javascript; charset=utf-8','icon.svg':'image/svg+xml'};
const assets=Object.fromEntries(Object.entries(types).map(([name,type])=>[name,{type,content:readFileSync('public/'+name,'utf8')}]));
const core=readFileSync('core.mjs','utf8').replace(/^export /gm,'');
const ai=readFileSync('ai.mjs','utf8').replace(/^export /gm,'');
const service=readFileSync('service.mjs','utf8').replace(/^import .*?\n/gm,'').replace(/^export \{[^}]*\};\n?/gm,'').replace(/^export /gm,'');
writeFileSync('dist/server/index.js','const ASSETS='+JSON.stringify(assets)+';\n'+core+'\n'+ai+'\n'+service+'\n'+readFileSync('worker/entry.mjs','utf8'));
cpSync('.openai/hosting.json','dist/.openai/hosting.json');cpSync('drizzle','dist/drizzle',{recursive:true});console.log('Worker bundle built.');
