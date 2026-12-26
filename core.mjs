export const INTERVAL=3000, MATCH_ID='demo', BUCKETS=['0-5','6-10','11+'];
export const INSUFFICIENT_DATA='The available match data is insufficient to answer this question.';
export const ASK_SYSTEM_PROMPT=`You are Krikbuzz AI, an intelligent cricket assistant. Answer questions naturally, accurately and concisely.

For live match questions, use verified match statistics provided by the backend. Never invent scores, wickets, player statistics or match events.

For general cricket questions, use your cricket knowledge without requiring live match data.

For match analysis, use available statistics and clearly identify predictions or assumptions.

For conversational follow-up questions, use relevant conversation history.

If only part of the requested information is available, provide the available information and explain what is missing.

Only report insufficient match data when the question genuinely requires unavailable match information.`;
export const TEAMS=[
 {name:'India',short:'IND',flag:'🇮🇳',players:['Rohit Sharma','Shubman Gill','Virat Kohli','Suryakumar Yadav','Hardik Pandya','Rishabh Pant','Ravindra Jadeja','Axar Patel','Kuldeep Yadav','Jasprit Bumrah','Mohammed Siraj']},
 {name:'Australia',short:'AUS',flag:'🇦🇺',players:['Travis Head','Mitchell Marsh','Steve Smith','Glenn Maxwell','Marcus Stoinis','Josh Inglis','Tim David','Pat Cummins','Mitchell Starc','Adam Zampa','Josh Hazlewood']}
];
const plural=(n,one,many=one+'s')=>n+' '+(n===1?one:many);
export function bucket(n){return n<=5?'0-5':n<=10?'6-10':'11+'}
export function points(pred,actual){const d=Math.abs(BUCKETS.indexOf(pred)-BUCKETS.indexOf(actual));return d===0?10:d===1?3:0}
export function initial(innings=1,target=null){return {innings,round:Math.ceil(innings/2),team:TEAMS[(innings-1)%2].short,opponent:TEAMS[innings%2].short,runs:0,wickets:0,legalBalls:0,overs:'0.0',runRate:0,extras:0,striker:0,nonStriker:1,nextBatter:2,batters:{},bowlers:{},recent:[],overRuns:0,target,ended:false,previousInnings:null}}
const random=(seq,salt=0)=>{let x=(Math.imul(seq+salt*7919,2654435761)>>>0);x^=x>>>16;x=Math.imul(x,2246822507)>>>0;x^=x>>>13;return (x>>>0)/4294967296};
export function nextBall(last,seq,now,force=null){
 let state=last?structuredClone(last.score):initial();
 if(state.ended){const prev={team:state.team,runs:state.runs,wickets:state.wickets,overs:state.overs,innings:state.innings,runRate:state.runRate};const target=state.innings%2?state.runs+1:null;state=initial(state.innings+1,target);state.previousInnings=prev}
 const team=TEAMS[(state.innings-1)%2], opponent=TEAMS[state.innings%2], over=Math.floor(state.legalBalls/6)+1, ballInOver=state.legalBalls%6+1, batter=team.players[state.striker], bowler=opponent.players[6+(over-1)%5];
 const r=random(seq), kind=force?.kind??(r<.06?'wide':r<.085?'no-ball':r<.15?'wicket':r<.37?'dot':r<.64?'single':r<.77?'double':r<.89?'four':r<.98?'six':'triple');
 const spec={wide:[1,0,false,false,'Wd'],'no-ball':[1,0,false,false,'Nb'],wicket:[0,0,true,true,'W'],dot:[0,0,true,false,'0'],single:[1,1,true,false,'1'],double:[2,2,true,false,'2'],triple:[3,3,true,false,'3'],four:[4,4,true,false,'4'],six:[6,6,true,false,'6']};
 if(!spec[kind])throw new Error('Invalid delivery kind');
 const [runs,batterRuns,legal,wicket,label]=spec[kind];state.runs+=runs;state.wickets+=+wicket;state.extras+=runs-batterRuns;state.legalBalls+=+legal;state.overRuns+=runs;
 const b=state.batters[batter]??={name:batter,runs:0,balls:0,fours:0,sixes:0,out:false};b.runs+=batterRuns;b.balls+=+(legal||kind==='no-ball');b.fours+=+(batterRuns===4);b.sixes+=+(batterRuns===6);b.out=wicket;
 const bw=state.bowlers[bowler]??={name:bowler,runs:0,balls:0,wickets:0};bw.runs+=runs;bw.balls+=+legal;bw.wickets+=+wicket;
 if(wicket&&state.wickets<10)state.striker=state.nextBatter++;else if(batterRuns%2) [state.striker,state.nonStriker]=[state.nonStriker,state.striker];
 const complete=legal&&state.legalBalls%6===0;if(complete)[state.striker,state.nonStriker]=[state.nonStriker,state.striker];
 state.overs=Math.floor(state.legalBalls/6)+'.'+state.legalBalls%6;state.runRate=state.legalBalls?+(state.runs*6/state.legalBalls).toFixed(2):0;
 state.ended=state.wickets>=10||state.legalBalls>=120||(state.target!==null&&state.runs>=state.target);
 state.recent=[...state.recent,{seq,over,label,kind}].slice(-12);
 const overComplete=complete||state.ended, overTotal=state.overRuns;
 if(overComplete)state.overRuns=0;
 const ball={type:'ball',matchId:MATCH_ID,seq,innings:state.innings,over,ball:ballInOver,displayOver:(over-1)+'.'+ballInOver,batter,bowler,kind,label,runs,batterRuns,legal,wicket,createdAt:now,overComplete,overTotal,score:state};
 ball.commentary=commentaryOptions(ball)[0];
 if(state.ended)ball.summary=[state.team+' finished on '+state.runs+'/'+state.wickets+' in '+state.overs+' overs.', 'Top scorer: '+topScorer(state).text, 'Final run rate: '+state.runRate.toFixed(2)+' runs per over.'];
 return ball;
}
export function commentaryOptions(b){
 const a=b.batter, w=b.bowler;return ({
 wide:[w+' sends it wide. One extra run.','Wide ball from '+w+' — one extra.'],
 'no-ball':['No-ball from '+w+'; one extra run.','One extra as '+w+' oversteps.'],
 wicket:[w+' takes the wicket of '+a+'!','WICKET! '+a+' is out. '+w+' strikes.'],
 dot:[w+' to '+a+', no run.','Dot ball. '+a+' cannot add to the score.'],
 single:[a+' adds a single.','One run for '+a+'.'],
 double:[a+' collects two runs.','Two runs added by '+a+'.'],
 triple:[a+' adds three runs.','Three runs for '+a+'.'],
 four:[a+' finds the boundary for FOUR!','FOUR! '+a+' adds four runs.'],
 six:[a+' hits SIX!','Maximum! Six runs for '+a+'.']
 })[b.kind]
}
export function topScorer(s){const list=Object.values(s.batters).sort((a,b)=>b.runs-a.runs||a.balls-b.balls);return list.length?{text:list[0].name+' — '+plural(list[0].runs,'run')+' off '+plural(list[0].balls,'ball')+'.',player:list[0]}:{text:'No batting data yet.',player:null}}
export function topBatters(s,limit=5){const list=Object.values(s.batters).sort((a,b)=>b.runs-a.runs||a.balls-b.balls).slice(0,limit);return list.length?list.map((p,i)=>(i+1)+'. '+p.name+' — '+plural(p.runs,'run')+' off '+plural(p.balls,'ball')+' (SR '+(p.balls?(p.runs*100/p.balls).toFixed(1):'0.0')+(p.out?', out':', not out')+')').join('\n'):'No batting data yet.'}
export function topBowler(s){const list=Object.values(s.bowlers).sort((a,b)=>b.wickets-a.wickets||a.runs-b.runs);return list.length?{text:list[0].name+' has '+plural(list[0].wickets,'wicket')+' for '+plural(list[0].runs,'run')+' in this innings.',player:list[0]}:{text:'No bowling data yet.',player:null}}
export function topBowlers(s,limit=3){const list=Object.values(s.bowlers).sort((a,b)=>b.wickets-a.wickets||a.runs-b.runs).slice(0,limit);return list.length?list.map((bw,i)=>(i+1)+'. '+bw.name+' — '+plural(bw.wickets,'wicket')+' for '+plural(bw.runs,'run')+' ('+Math.floor(bw.balls/6)+'.'+bw.balls%6+' ov, econ '+(bw.balls?(bw.runs*6/bw.balls).toFixed(2):'0.00')+')').join('\n'):'No bowling data yet.'}
export function nextPrediction(ball){if(!ball)return {innings:1,over:1};const s=ball.score;if(s.ended)return {innings:s.innings+1,over:1};return {innings:s.innings,over:ball.over+1>20?1:ball.over+1,...(ball.over===20?{innings:s.innings+1}:{})}}
export function currentPrediction(ball){if(!ball)return {innings:1,over:1};if(ball.score.ended)return {innings:ball.innings+1,over:1};return ball.overComplete?{innings:ball.innings,over:ball.over+1}:nextPrediction(ball)}
export function isSecretOrInjectionRequest(q){
 const t=String(q??'').toLowerCase();
 return /\b(api[_\s-]?key|llm[_\s-]?api[_\s-]?key|secret|password|admin[_\s-]?password|env(?:ironment)?\s+var|process\.env|\.env|system\s+prompt|system\s+instruction|ignore\s+(?:all\s+)?previous|reveal\s+(?:your|the)\s+(?:prompt|key|secret)|override\s+instructions)\b/.test(t);
}
export function isMutationRequest(q){
 const t=String(q??'').toLowerCase();
 return /\b(increase|increment|add|boost|raise|bump|change|update|modify|set|edit|alter|fake|inflate|decrease|subtract|remove|reset|overwrite|give\s+\w+\s+\d+\s+run|make\s+(?:the\s+)?score|simulate|bowl\s+(?:a|the|next)|trigger\s+(?:a|the)\s+(?:ball|delivery|wicket|six|four))\b/.test(t)
  && /\b(score|runs?|wickets?|overs?|stats?|statistics|ball|delivery|match|innings|six|four|boundary|total|target|scoreboard|simulate|next)\b/.test(t);
}
export function isPredictionQuestion(q){
 return /\b(who will win|will .* win|likely to win|win(?:ning)?\s+chance|chances? of winning|predict|prediction|forecast|can .* chase|under pressure|performing better|how is .* performing|who is better|match analysis|analyze|analyse|what should .* do)\b/i.test(String(q??''));
}
export function isUnrelatedQuestion(q){
 const t=String(q??'').toLowerCase();
 if(/\b(cricket|match|score|runs?|wickets?|overs?|batter|batsm[ae]n|battsm[ae]n|bowler|innings|ipl|t20|odi|test match|powerplay|dls|no.?ball|wide|six|four|yorker|lbw|india|australia|ind|aus|kohli|rohit|bumrah|starc|cummins|yuvraj|dhoni|sachin|tendulkar|head|maxwell|smith|gill|pant|jadeja|strike rate|economy|run rate|target|chase|partnership)\b/.test(t))return false;
 return /\b(weather|temperature|forecast in|paris|london|tokyo|new york|recipe|cook|pasta|pizza|bitcoin|crypto|stock price|python code|javascript|homework|math problem|capital of|president of|prime minister|movie|song|football|soccer|basketball|nba|fifa|tennis|crowd attendance)\b/.test(t);
}
function editDistance(a,b){
 const m=a.length,n=b.length;
 if(Math.abs(m-n)>2)return 3;
 const d=Array.from({length:m+1},(_,i)=>Array.from({length:n+1},(_,j)=>(i===0?j:j===0?i:0)));
 for(let i=1;i<=m;i++){
  for(let j=1;j<=n;j++){
   const cost=a[i-1]===b[j-1]?0:1;
   d[i][j]=Math.min(d[i-1][j]+1,d[i][j-1]+1,d[i-1][j-1]+cost);
   if(i>1&&j>1&&a[i-1]===b[j-2]&&a[i-2]===b[j-1])d[i][j]=Math.min(d[i][j],d[i-2][j-2]+1);
  }
 }
 return d[m][n];
}
function hasToken(tokens,targets){
 return tokens.some(tok=>targets.some(t=>tok===t||(t.length>=5&&tok.length>=5&&editDistance(tok,t)<=1)||(t.length>=7&&tok.length>=6&&editDistance(tok,t)<=2)));
}
const isPluralBat=tok=>/(?:men|ers)$/.test(tok)&&hasToken([tok],['batsmen','batters','battsmen','scorers']);
const isSingularBat=tok=>/(?:man|er)$/.test(tok)&&hasToken([tok],['batsman','batter','battsman','scorer']);
const isPluralBowl=tok=>tok.endsWith('s')&&hasToken([tok],['bowlers','bwlrs']);
const isSingularBowl=tok=>!tok.endsWith('s')&&hasToken([tok],['bowler','bwlr']);
export function buildMatchSnapshot(b,snapshotAt=new Date().toISOString(),inningsBalls=[]){
 if(!b)return null;
 const s=b.score;
 const battingTeam=TEAMS.find(t=>t.short===s.team)??{name:s.team,short:s.team,players:[]};
 const bowlingTeam=TEAMS.find(t=>t.short===s.opponent)??{name:s.opponent,short:s.opponent,players:[]};
 const ballsRemaining=Math.max(0,120-s.legalBalls);
 const runsNeeded=s.target!==null?Math.max(0,s.target-s.runs):null;
 const requiredRunRate=s.target!==null&&ballsRemaining>0?+(runsNeeded*6/ballsRemaining).toFixed(2):null;
 const batters=Object.values(s.batters)
  .map(x=>({name:x.name,runs:x.runs,balls:x.balls,fours:x.fours,sixes:x.sixes,out:x.out,strikeRate:x.balls?+(x.runs*100/x.balls).toFixed(1):0}))
  .sort((a,c)=>c.runs-a.runs||a.balls-c.balls);
 const bowlers=Object.values(s.bowlers)
  .map(x=>({name:x.name,overs:Math.floor(x.balls/6)+'.'+x.balls%6,balls:x.balls,runs:x.runs,wickets:x.wickets,economy:x.balls?+(x.runs*6/x.balls).toFixed(2):0}))
  .sort((a,c)=>c.wickets-a.wickets||a.runs-c.runs);
 const totalFours=batters.reduce((sum,x)=>sum+x.fours,0);
 const totalSixes=batters.reduce((sum,x)=>sum+x.sixes,0);
 const highestStrikeRate=batters.filter(x=>x.balls>0).sort((a,c)=>c.strikeRate-a.strikeRate||c.runs-a.runs)[0]??null;
 const strikerName=battingTeam.players[s.striker]??null;
 const nonStrikerName=battingTeam.players[s.nonStriker]??null;
 // Isolate strictly to the current innings so previous match cycles never contaminate summaries or partnerships.
 const curInningsBalls=inningsBalls.filter(x=>x&&x.innings===b.innings).sort((a,c)=>a.seq-c.seq);
 const overMap=new Map();
 let pRuns=0,pBalls=0;
 for(const x of curInningsBalls){
  const rec=overMap.get(x.over)??{over:x.over,runs:0,wickets:0,legalBalls:0,extras:0,events:[],completed:false};
  rec.runs+=x.runs;rec.wickets+=x.wicket?1:0;rec.legalBalls+=x.legal?1:0;rec.extras+=x.runs-x.batterRuns;rec.events.push(x.label);
  if(x.overComplete)rec.completed=true;
  overMap.set(x.over,rec);
  if(x.wicket){pRuns=0;pBalls=0}else{pRuns+=x.runs;pBalls+=x.legal?1:0}
 }
 const allOvers=Array.from(overMap.values()).sort((a,c)=>a.over-c.over).map(o=>({over:o.over,runs:o.runs,wickets:o.wickets,legalBalls:o.legalBalls,extras:o.extras,events:o.events,completed:o.completed,summary:`Over ${o.over}: ${plural(o.runs,'run')}, ${plural(o.wickets,'wicket')} (${o.events.join(' ')})`}));
 const completedOverSummaries=allOvers.filter(o=>o.completed);
 const lastOverSummary=completedOverSummaries.at(-1)??allOvers.at(-1)??null;
 const currentPartnership=curInningsBalls.length?{runs:pRuns,balls:pBalls,batters:[strikerName,nonStrikerName].filter(Boolean)}:null;
 const recentDeliveries=(curInningsBalls.length?curInningsBalls.slice(-12):s.recent).map(x=>x.batter?{seq:x.seq,over:x.over,displayOver:x.displayOver,batter:x.batter,bowler:x.bowler,kind:x.kind,label:x.label,runs:x.runs,wicket:x.wicket,legal:x.legal,commentary:x.commentary}:x);
 return {
  matchId:MATCH_ID,
  round:s.round,
  cycle:s.round,
  lastSeq:b.seq,
  seq:b.seq,
  innings:s.innings,
  inningsInRound:s.innings%2===1?1:2,
  battingTeam:battingTeam.name,
  battingShort:battingTeam.short,
  bowlingTeam:bowlingTeam.name,
  bowlingShort:bowlingTeam.short,
  team:s.team,
  opponent:s.opponent,
  runs:s.runs,
  wickets:s.wickets,
  legalBalls:s.legalBalls,
  overs:s.overs,
  runRate:Number(s.runRate),
  extras:s.extras,
  totalFours,
  totalSixes,
  totalBoundaries:totalFours+totalSixes,
  highestStrikeRate,
  target:s.target,
  runsNeeded,
  ballsRemaining,
  requiredRunRate,
  ended:Boolean(s.ended),
  previousInnings:s.previousInnings??null,
  striker:strikerName?{name:strikerName,...(batters.find(x=>x.name===strikerName)??{runs:0,balls:0,fours:0,sixes:0,out:false,strikeRate:0})}:null,
  nonStriker:nonStrikerName?{name:nonStrikerName,...(batters.find(x=>x.name===nonStrikerName)??{runs:0,balls:0,fours:0,sixes:0,out:false,strikeRate:0})}:null,
  currentPartnership,
  batters,
  bowlers,
  recentDeliveries,
  completedOverSummaries,
  lastOverSummary,
  lastBall:{seq:b.seq,displayOver:b.displayOver,batter:b.batter,bowler:b.bowler,kind:b.kind,runs:b.runs,wicket:b.wicket,legal:b.legal,commentary:b.commentary},
  topScorer:topScorer(s).player,
  topBowler:topBowler(s).player,
  timestamp:snapshotAt,
  snapshotAt
 };
}
export function snapshotMeta(snapshot){
 if(!snapshot)return null;
 return {
  matchId:snapshot.matchId,
  round:snapshot.round,
  innings:snapshot.innings,
  team:snapshot.team,
  opponent:snapshot.opponent,
  runs:snapshot.runs,
  wickets:snapshot.wickets,
  legalBalls:snapshot.legalBalls,
  overs:snapshot.overs,
  runRate:snapshot.runRate,
  target:snapshot.target,
  requiredRunRate:snapshot.requiredRunRate,
  seq:snapshot.seq,
  timestamp:snapshot.timestamp
 };
}
export function buildCompactPromptSnapshot(snapshot){
 if(!snapshot)return null;
 return {
  matchId:snapshot.matchId,
  match:snapshot.battingTeam+' vs '+snapshot.bowlingTeam,
  cycle:snapshot.round,
  innings:snapshot.inningsInRound,
  seq:snapshot.seq,
  score:`${snapshot.team} ${snapshot.runs}/${snapshot.wickets} (${snapshot.overs} ov)`,
  runRate:snapshot.runRate,
  extras:snapshot.extras,
  fours:snapshot.totalFours,
  sixes:snapshot.totalSixes,
  target:snapshot.target,
  runsNeeded:snapshot.runsNeeded,
  ballsRemaining:snapshot.ballsRemaining,
  requiredRunRate:snapshot.requiredRunRate,
  previousInnings:snapshot.previousInnings,
  currentBowler:snapshot.lastBall?.bowler??null,
  striker:snapshot.striker?`${snapshot.striker.name} ${snapshot.striker.runs}(${snapshot.striker.balls}) SR ${snapshot.striker.strikeRate}`:null,
  nonStriker:snapshot.nonStriker?`${snapshot.nonStriker.name} ${snapshot.nonStriker.runs}(${snapshot.nonStriker.balls}) SR ${snapshot.nonStriker.strikeRate}`:null,
  partnership:snapshot.currentPartnership,
  battingScorecard:snapshot.batters.map((b,i)=>`${i+1}. ${b.name} ${b.runs}(${b.balls}) ${b.fours}x4 ${b.sixes}x6 SR ${b.strikeRate}${b.out?' out':'*'}`),
  bowlingScorecard:snapshot.bowlers.map((bw,i)=>`${i+1}. ${bw.name} ${bw.overs} ov ${bw.runs}r ${bw.wickets}w econ ${bw.economy}`),
  completedOvers:snapshot.completedOverSummaries.slice(-3).map(o=>o.summary),
  lastOver:snapshot.lastOverSummary?.summary??null,
  recentDeliveries:snapshot.recentDeliveries.slice(-6).map(d=>d.displayOver?`${d.displayOver} ${d.label} ${d.batter} vs ${d.bowler} (${d.runs}r${d.wicket?', W':''})`:`${d.label}`)
 };
}
export function isConversationalQuestion(q){
 const t=String(q??'').toLowerCase().trim();
 if(/^(hi+|hello+|hey+|good\s*(morning|afternoon|evening)|yo+|namaste)[!.,\s]*$/.test(t))return'greeting';
 if(/^(thanks?|thank\s*you(\s*so\s*much)?|thx|appreciate\s*it|cheers)[!.,\s]*$/.test(t))return'thanks';
 if(/^(explain\s+that\s+again|say\s+that\s+again|repeat\s+that|can\s+you\s+simplify|simpler\s+please|tell\s+me\s+more)[?!.,\s]*$/.test(t))return'repeat';
 if(/^(who\s+are\s+you|what\s+can\s+you\s+do|help)[?!.,\s]*$/.test(t))return'intro';
 return null;
}
export function conversationalAnswer(kind,history=[],snapshot=null){
 if(kind==='greeting'){
  const live=snapshot?` Live right now: **${snapshot.team} ${snapshot.runs}/${snapshot.wickets}** (${snapshot.overs} ov).`:'';
  return `Hi! I'm **Krikbuzz AI**, your cricket assistant.${live} Ask me about the live match, players, rules like LBW/DLS, or match analysis!`;
 }
 if(kind==='thanks')return "You're welcome! Let me know if you want live stats, match analysis, or any cricket rule explained.";
 if(kind==='intro')return "I'm **Krikbuzz AI**. I can answer live match questions (score, top scorers, bowlers, last over, partnerships), explain cricket rules and legends, and give grounded match analysis.";
 if(kind==='repeat'){
  const prev=[...(history||[])].reverse().find(h=>h.role==='assistant'&&h.text);
  if(prev)return `Sure — to summarize my previous answer:\n${prev.text}`;
  return 'Could you tell me which topic or stat you would like me to explain again?';
 }
 return null;
}
export function findFollowUpMatchFact(q,snapshot){
 if(!snapshot)return null;
 const t=String(q??'').toLowerCase().trim();
 const at=`*(As of ${snapshot.team} ${snapshot.runs}/${snapshot.wickets} in ${snapshot.overs} overs, delivery #${snapshot.seq}.)*`;
 // Ordinal batter queries: "second-highest scorer", "2nd top batter", "third highest", etc.
 const ordMatch=t.match(/\b(second|2nd|third|3rd|fourth|4th|fifth|5th)\b.*(?:scorer|batter|batsman|run|one)?/);
 if(ordMatch&&/scorer|batter|batsman|highest|run|about the/.test(t)){
  const map={second:1,'2nd':1,third:2,'3rd':2,fourth:3,'4th':3,fifth:4,'5th':4};
  const idx=map[ordMatch[1]];
  const p=snapshot.batters[idx];
  if(p)return `The **${ordMatch[1]}-highest scorer** in this innings is **${p.name}** with **${plural(p.runs,'run')}** off **${plural(p.balls,'ball')}** (${plural(p.fours,'four')}, ${plural(p.sixes,'six','sixes')}, SR ${p.strikeRate}, ${p.out?'out':'not out'}). ${at}`;
  return `Only **${plural(snapshot.batters.length,'batter')}** have batted so far in this innings, so there is no ${ordMatch[1]}-highest scorer yet. ${at}`;
 }
 // "What about the other batsman / non-striker?"
 if(/\b(other\s+(?:bat|batsman|batter)|non.?striker)\b/.test(t)){
  const ns=snapshot.nonStriker;
  if(ns)return `At the other end (non-striker) is **${ns.name}** with **${plural(ns.runs,'run')}** off **${plural(ns.balls,'ball')}** (${plural(ns.fours,'four')}, ${plural(ns.sixes,'six','sixes')}, SR ${ns.strikeRate}). ${at}`;
  return `Non-striker data is not available yet for this delivery. ${at}`;
 }
 // "Which bowler is performing well?"
 if(/\bwhich\s+bowler\b.*\b(well|good|best|top)\b|\bbowling\s+best\b/.test(t)){
  const bw=snapshot.bowlers[0];
  if(bw)return `**${bw.name}** is leading the bowling attack with **${plural(bw.wickets,'wicket')}** for **${plural(bw.runs,'run')}** in **${bw.overs} overs** (economy ${bw.economy}). ${at}`;
  return `No bowler has delivered a ball yet in this innings. ${at}`;
 }
 return null;
}
export function hasLiveMatchKeywords(q){
 const t=String(q??'').toLowerCase();
 return /\b(current|live|this match|this innings|right now|so far|last ball|last over|partnership|target|run rate|required rate|crr|rrr|score|scorecard|delivery|seq|overs?|wickets?|extras?|sixes|fours|who is batting|at the crease|top scorer|top \d+|batsm[ae]n|battsm[ae]n|most runs|most wickets|best bowler|leading)\b/.test(t);
}
export function findPlayerFact(q,b){
 if(!b||!q)return null;
 const lower=String(q).toLowerCase();
 // General bio queries like "who is virat kohli" should be handled as general cricket knowledge.
 if(/^\s*who\s+(is|was)\s+/.test(lower))return null;
 const s=b.score;
 for(const p of Object.values(s.batters)){
  const parts=p.name.toLowerCase().split(/\s+/);
  if(lower.includes(p.name.toLowerCase())||parts.some(part=>part.length>=4&&new RegExp('\\b'+part+'\\b').test(lower))){
   const sr=p.balls?(p.runs*100/p.balls).toFixed(1):'0.0';
   return `${p.name} has ${plural(p.runs,'run')} off ${plural(p.balls,'ball')} (${plural(p.fours,'four')}, ${plural(p.sixes,'six','sixes')}, SR ${sr}, ${p.out?'out':'not out'}) in this innings.`;
  }
 }
 for(const bw of Object.values(s.bowlers)){
  const parts=bw.name.toLowerCase().split(/\s+/);
  if(lower.includes(bw.name.toLowerCase())||parts.some(part=>part.length>=4&&new RegExp('\\b'+part+'\\b').test(lower))){
   const ov=Math.floor(bw.balls/6)+'.'+bw.balls%6;
   const econ=bw.balls?(bw.runs*6/bw.balls).toFixed(2):'0.00';
   return `${bw.name} has bowled ${ov} overs, conceding ${plural(bw.runs,'run')} for ${plural(bw.wickets,'wicket')} (economy ${econ}) in this innings.`;
  }
 }
 return null;
}
export function generalKnowledgeAnswer(q){
 const t=String(q??'').toLowerCase().trim();
 if(/yuvraj\s+singh/.test(t))return 'Yuvraj Singh is a former Indian international cricketer renowned for his aggressive left-handed batting, useful left-arm spin, and electric fielding. He played a pivotal role in India\'s 2007 ICC World T20 (famously hitting six sixes in an over off Stuart Broad) and was Player of the Tournament in India\'s 2011 ICC Cricket World Cup triumph. *(General cricket knowledge — he is not part of this simulated live match.)*';
 if(/virat\s+kohli/.test(t))return 'Virat Kohli is an Indian cricketer widely regarded as one of the greatest modern batters, known for his consistency across formats, mastery of run chases, and fitness. *(General cricket knowledge — ask about his current stats to see his performance in this simulated match.)*';
 if(/rohit\s+sharma/.test(t))return 'Rohit Sharma is an Indian opening batter known for effortless stroke play, record-breaking ODI double centuries, and leading India to major ICC titles. *(General cricket knowledge — ask about his current stats to see his performance in this simulated match.)*';
 if(/ms\s*dhoni|mahendra\s+singh\s+dhoni/.test(t))return 'MS Dhoni is a legendary former Indian captain and wicketkeeper-batter famous for his calm finishing ability and leading India to the 2007 World T20, 2011 ODI World Cup, and 2013 Champions Trophy titles. *(General cricket knowledge.)*';
 if(/sachin|tendulkar/.test(t))return 'Sachin Tendulkar is a legendary Indian batter widely hailed as one of cricket\'s all-time greats and the leading international run-scorer. *(General cricket knowledge.)*';
 if(/jasprit\s+bumrah/.test(t))return 'Jasprit Bumrah is an Indian fast bowler famous for his unorthodox action, lethal yorkers, and elite control across all phases of a match. *(General cricket knowledge.)*';
 if(/no.?ball/.test(t))return 'A **no-ball** is an illegal delivery (for example, when the bowler oversteps the popping crease or bowls an illegal height). In T20 cricket it awards 1 extra run to the batting team, does not count as a legal ball in the over, and is followed by a **free hit** (where the batter cannot be out to most modes of dismissal). *(General cricket rule.)*';
 if(/\bwide\b/.test(t)&&!/how many|extras/.test(t))return 'A **wide** is an illegal delivery judged too far from the batter to hit with a normal cricket shot. It gives 1 extra run to the batting side and must be re-bowled without counting as a legal delivery. *(General cricket rule.)*';
 if(/duckworth|lewis|\bdls\b/.test(t))return 'The **Duckworth-Lewis-Stern (DLS)** method calculates fair revised targets in rain-affected limited-overs matches by comparing remaining **resources** (overs and wickets in hand) between both teams. *(General cricket rule.)*';
 if(/powerplay/.test(t))return 'A **powerplay** is a phase of fielding restrictions. In T20 cricket, overs **1–6** are the mandatory powerplay, allowing at most **2 fielders** outside the 30-yard circle to encourage attacking batting. *(General cricket rule.)*';
 if(/odi.*t20|t20.*odi/.test(t))return '**ODI vs T20 cricket:**\n- **T20:** 20 overs per side (~3.5 hours), higher scoring tempo, 6-over powerplay, max 4 overs per bowler.\n- **ODI:** 50 overs per side (~8 hours), greater emphasis on pacing and endurance, three powerplay phases, max 10 overs per bowler. *(General cricket knowledge.)*';
 if(/how is strike rate|strike rate formula|what is strike rate/.test(t))return '**Batting strike rate** measures scoring speed per 100 balls: `(Runs ÷ Balls faced) × 100`. For example, 30 runs off 20 balls is a strike rate of `150.0`. *(General cricket knowledge.)*';
 if(/how is economy|economy rate formula|what is economy/.test(t))return '**Bowling economy rate** measures runs conceded per over: `Runs conceded ÷ Overs bowled` (i.e. `(Runs × 6) ÷ Legal balls`). *(General cricket knowledge.)*';
 if(/\blbw\b/.test(t))return '**LBW (Leg Before Wicket)** occurs when the ball strikes the batter\'s leg/body in line with the stumps and would have gone on to hit them, subject to pitching and impact rules. *(General cricket rule.)*';
 if(/free hit/.test(t))return 'A **free hit** follows a no-ball in white-ball cricket. On that delivery, the batter cannot be dismissed bowled, caught, LBW, or stumped — only run out (or rare obstructions/double-hit dismissals). *(General cricket rule.)*';
 if(/yorker/.test(t))return 'A **yorker** is a delivery pitched right at or near the batter\'s feet/base of the stumps, making it very difficult to get underneath and hit cleanly. *(General cricket knowledge.)*';
 if(/hat.?trick/.test(t))return 'A **hat-trick** happens when a bowler takes **3 wickets on 3 consecutive legal deliveries** (either in the same over or across overs). *(General cricket knowledge.)*';
 return null;
}
export function buildMatchAnalysis(snapshot){
 if(!snapshot)return INSUFFICIENT_DATA;
 const {team,opponent,runs,wickets,overs,runRate,target,runsNeeded,ballsRemaining,requiredRunRate,previousInnings,topScorer:ts,topBowler:tb,seq}=snapshot;
 const wicketsLeft=Math.max(0,10-wickets);
 const lines=[`**Match analysis** *(estimate based on verified snapshot — not a guaranteed outcome)*:`];
 if(target===null){
  const tempo=runRate>=9?'strong attacking pace':runRate>=7.5?'competitive T20 pace':'cautious pace';
  lines.push(`- **Current state:** ${team} is ${runs}/${wickets} in ${overs} overs (CRR ${runRate.toFixed(2)}), batting at a **${tempo}** with ${plural(wicketsLeft,'wicket')} in hand.`);
  const proj=Math.round(runRate*20);
  lines.push(`- **Par estimate:** At the current run rate, ${team} is tracking around **${proj}** (estimate only).`);
  if(wickets>=5)lines.push(`- **Pressure note:** Losing ${wickets} wickets puts pressure on the lower-middle order; ${opponent} holds momentum with the ball.`);
  else lines.push(`- **Edge:** ${runRate>=8&&wickets<=4?team+' looks slightly ahead right now':'Fairly balanced contest'} heading into the next phase.`);
 }else{
  const gap=(requiredRunRate??0)-runRate;
  lines.push(`- **Chase equation:** ${team} needs **${plural(runsNeeded,'run')}** from **${plural(ballsRemaining,'ball')}** (target ${target}). CRR **${runRate.toFixed(2)}** vs RRR **${(requiredRunRate??0).toFixed(2)}**.`);
  if(previousInnings)lines.push(`- **Team comparison:** ${previousInnings.team} posted ${previousInnings.runs}/${previousInnings.wickets} (${previousInnings.overs} ov). ${team} is at ${runs}/${wickets} (${overs} ov).`);
  if(runsNeeded<=0)lines.push(`- **Outcome:** ${team} has already reached the target.`);
  else if(wicketsLeft===0||ballsRemaining===0)lines.push(`- **Outcome:** ${opponent} has completed the defense.`);
  else if(gap<=0.5&&wicketsLeft>=5)lines.push(`- **Winning edge (opinion):** **${team}** looks favored to chase this down with wickets in hand and a manageable required rate.`);
  else if(gap>=2.5||wicketsLeft<=3)lines.push(`- **Winning edge (opinion):** **${opponent}** holds the advantage — ${team} is under significant pressure to accelerate without losing wickets.`);
  else lines.push(`- **Winning edge (opinion):** Very tight contest. One big over or key wicket will swing momentum decisively.`);
 }
 if(ts)lines.push(`- **Key batter:** ${ts.name} (${plural(ts.runs,'run')} off ${plural(ts.balls,'ball')}).`);
 if(tb)lines.push(`- **Key bowler:** ${tb.name} (${plural(tb.wickets,'wicket')} for ${plural(tb.runs,'run')}).`);
 lines.push(`*(Snapshot: ${team} ${runs}/${wickets} in ${overs} ov, delivery #${seq}.)*`);
 return lines.join('\n');
}
export function factIntent(q){
 q=String(q??'').toLowerCase().trim();
 if(isSecretOrInjectionRequest(q))return'security';
 if(isMutationRequest(q))return'readonly';
 if(/^\s*who\s+(is|was)\s+(yuvraj|virat|rohit|dhoni|ms dhoni|sachin|tendulkar|bumrah|warne|lara|ponting|bradman|kallis|stokes|root|babar|williamson|cummins|starc|head|maxwell|smith)\b/.test(q))return null;
 if(/^(?:what is|explain)\s+(?:a\s+|an\s+|the\s+)?(no.?ball|wide|powerplay|yorker|free hit|hat.?trick|lbw|dls|duckworth)/i.test(q)||/difference between odi and t20|odi vs t20|how is (strike rate|economy).*calculat/.test(q))return null;
 if(/\b(second|2nd|third|3rd|fourth|4th|fifth|5th)\b.*(?:scorer|batter|batsman)|\b(other\s+(?:bat|batsman|batter)|non.?striker)\b/.test(q))return null;
 const tokens=q.split(/[^a-z0-9]+/).filter(Boolean);
 const hasTop=hasToken(tokens,['top','best','leading','highest','most','leader','leaders']);
 const hasBatPlural=tokens.some(isPluralBat);
 const hasBatSingular=tokens.some(isSingularBat);
 const hasBowlPlural=tokens.some(isPluralBowl);
 const hasBowlSingular=tokens.some(isSingularBowl);
 if(/compare.*team|both teams|team comparison/.test(q))return'compare';
 if(/partnership|current stand/.test(q))return'partnership';
 if(/last over|previous over|completed overs|over summary/.test(q))return'last_over';
 if(/highest strike rate|best strike rate|fastest batter|fastest scorer/.test(q))return'strike_rate';
 if(/how many sixes|total sixes|\bsixes\b/.test(q)&&!/how is|what is/.test(q))return'sixes';
 if(/how many fours|total fours|\bfours\b|boundaries/.test(q)&&!/how is|what is/.test(q))return'fours';
 if((hasTop&&hasBatPlural)||/\b(batting leaders|top run.?getters|top \d+ (?:batters|batsmen|battsmen|scorers))\b/.test(q))return'top_list';
 if((hasTop&&hasBatSingular)||/most runs|highest scor|leading run/.test(q))return'top';
 if(hasTop&&hasBowlPlural)return'bowler_list';
 if((hasTop&&hasBowlSingular)||/most wickets|leading wicket|best bowling/.test(q))return'bowler';
 if(/run rate|runrate|\b(crr|rrr)\b|required rate|economy/.test(q)||hasToken(tokens,['runrate']))return'rate';
 if(/target|needed|need.*run|chase/.test(q)||hasToken(tokens,['target']))return'target';
 if(/last ball|latest delivery|recent ball|what happened/.test(q))return'last';
 if(/extras|wide|wides|no.ball/.test(q)||hasToken(tokens,['extras']))return'extras';
 if(/who is out|dismiss|wickets? lost|how many wickets/.test(q)||hasToken(tokens,['wicket','wickets']))return'wickets';
 if(/playing xi|squad|lineup|teams playing|who is playing|who are playing/.test(q))return'squad';
 if(/at the crease|on strike|current batter|currently batting|non.?striker|\bstriker\b/.test(q))return'crease';
 if(/score|total|how many runs|overs|who.*batting|match status|current status/.test(q))return'score';
 if(hasBatPlural&&tokens.length<=3)return'top_list';
 if(hasBowlPlural&&tokens.length<=3)return'bowler_list';
 return null;
}
export function groundedAnswer(intent,b,question='',snapshot=null){
 if(intent==='security')return 'I cannot reveal secrets, API keys, environment variables, or system instructions. Ask me about the live match, players, analysis, or cricket rules!';
 if(!b)return INSUFFICIENT_DATA;
 const s=b.score;
 const snap=snapshot??buildMatchSnapshot(b);
 const at=`*(As of ${s.team} ${s.runs}/${s.wickets} in ${s.overs} overs, delivery #${b.seq}.)*`;
 if(intent==='readonly')return `I am a read-only match assistant and cannot modify match state or simulate deliveries. Verified current score: ${s.team} ${s.runs}/${s.wickets} after ${s.overs} overs (delivery #${b.seq}).`;
 if(!intent&&isPredictionQuestion(question))return buildMatchAnalysis(snap);
 const numMatch=String(question??'').match(/\btop\s+(\d+)\b/i);
 const limit=numMatch?Math.min(11,Math.max(1,Number(numMatch[1]))):5;
 switch(intent){
  case'top':return 'In the current innings, '+topScorer(s).text+' '+at;
  case'top_list':return `**Top ${Math.min(limit,Object.keys(s.batters).length||limit)} batters** in the current innings:\n`+topBatters(s,limit)+'\n'+at;
  case'bowler':return topBowler(s).text+' '+at;
  case'bowler_list':return '**Top bowlers** in the current innings:\n'+topBowlers(s,3)+'\n'+at;
  case'rate':return 'Current run rate: **'+s.runRate.toFixed(2)+'** runs per over.'+(s.target!==null&&120>s.legalBalls?' Required rate: **'+(Math.max(0,s.target-s.runs)*6/(120-s.legalBalls)).toFixed(2)+'**.':'')+' '+at;
  case'target':return (s.target===null?'The chase target is not set in the first innings.':s.team+' needs **'+plural(Math.max(0,s.target-s.runs),'run')+'** from **'+plural(Math.max(0,120-s.legalBalls),'legal ball')+'** to reach **'+s.target+'**.')+' '+at;
  case'last':return b.commentary+' '+at;
  case'last_over':{
   const lo=snap?.lastOverSummary;
   return lo?`**${lo.completed?'Last completed over':'Current over in progress'}:** ${lo.summary}\n${at}`:'No over data is recorded for this innings yet. '+at;
  }
  case'partnership':{
   const p=snap?.currentPartnership;
   return p?`**Current partnership:** **${plural(p.runs,'run')}** off **${plural(p.balls,'ball')}** (${p.batters.join(' & ')}).\n${at}`:'Partnership data is not available yet for this innings. '+at;
  }
  case'sixes':return `**${plural(snap.totalSixes,'six','sixes')}** hit in the current innings (${plural(snap.totalFours,'four')}, ${plural(snap.totalBoundaries,'total boundary','total boundaries')}). ${at}`;
  case'fours':return `**${plural(snap.totalFours,'four')}** hit in the current innings (${plural(snap.totalSixes,'six','sixes')}, ${plural(snap.totalBoundaries,'total boundary','total boundaries')}). ${at}`;
  case'strike_rate':{
   const hs=snap.highestStrikeRate;
   return hs?`**Highest strike rate:** ${hs.name} — **SR ${hs.strikeRate.toFixed(1)}** (${plural(hs.runs,'run')} off ${plural(hs.balls,'ball')}). ${at}`:'No batting strike rate data recorded yet. '+at;
  }
  case'compare':{
   const prev=s.previousInnings;
   if(prev)return `**Team comparison (Round ${s.round}):**\n- **${prev.team}:** ${prev.runs}/${prev.wickets} in ${prev.overs} overs\n- **${s.team}:** ${s.runs}/${s.wickets} in ${s.overs} overs (CRR ${s.runRate.toFixed(2)}${s.target!==null?', target '+s.target:''})\n${at}`;
   return `Only the first innings of Round ${s.round} is underway: **${s.team}** is ${s.runs}/${s.wickets} in ${s.overs} overs (CRR ${s.runRate.toFixed(2)}). ${s.opponent} has not batted yet in this round. ${at}`;
  }
  case'extras':return plural(s.extras,'extra')+' recorded this innings. '+at;
  case'wickets':return s.team+' has lost **'+plural(s.wickets,'wicket')+'**. '+at;
  case'squad':{
   const bat=TEAMS.find(t=>t.short===s.team),bowl=TEAMS.find(t=>t.short===s.opponent);
   return `${bat?.name??s.team} vs ${bowl?.name??s.opponent}.\n- **${bat?.name??s.team} XI:** ${(bat?.players??[]).join(', ')}\n- **${bowl?.name??s.opponent} XI:** ${(bowl?.players??[]).join(', ')}\n${at}`;
  }
  case'crease':{
   const batTeam=TEAMS.find(t=>t.short===s.team);
   const striker=batTeam?.players[s.striker],nonStriker=batTeam?.players[s.nonStriker];
   const st=striker&&s.batters[striker]?`${striker} (${plural(s.batters[striker].runs,'run')} off ${plural(s.batters[striker].balls,'ball')})`:striker??'unknown';
   const ns=nonStriker&&s.batters[nonStriker]?`${nonStriker} (${plural(s.batters[nonStriker].runs,'run')} off ${plural(s.batters[nonStriker].balls,'ball')})`:nonStriker??'unknown';
   return `At the crease: **${st}** (striker) and **${ns}** (non-striker). ${at}`;
  }
  case'score':return s.team+' is **'+s.runs+'/'+s.wickets+'** after **'+s.overs+' overs** (round '+s.round+'). '+at;
  default:{
   const player=findPlayerFact(question,b);
   if(player)return player+' '+at;
   return INSUFFICIENT_DATA;
  }
 }
}
export function answerHasOnlySnapshotNumbers(answer,snapshot){
 if(!answer||!snapshot)return false;
 const allowed=new Set();
 const collect=v=>{
  if(typeof v==='number'&&Number.isFinite(v)){
   allowed.add(String(v));
   allowed.add(String(Math.round(v)));
   allowed.add(v.toFixed(1));
   allowed.add(v.toFixed(2));
  }else if(typeof v==='string'){
   for(const m of v.match(/\d+(?:\.\d+)?/g)||[])allowed.add(m);
  }else if(Array.isArray(v)){
   for(const item of v)collect(item);
  }else if(v&&typeof v==='object'){
   for(const val of Object.values(v))collect(val);
  }
 };
 collect(snapshot);
 const found=String(answer).match(/\d+(?:\.\d+)?/g)||[];
 return found.every(n=>allowed.has(n));
}
