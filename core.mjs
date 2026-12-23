export const INTERVAL=3000, MATCH_ID='demo', BUCKETS=['0-5','6-10','11+'];
export const INSUFFICIENT_DATA='The available match data is insufficient to answer this question.';
export const ASK_SYSTEM_PROMPT="You are the Krikbuzz Live cricket match assistant. Answer questions exclusively using the verified match data provided by the backend. Never invent, assume, increment or modify any numerical statistics. Do not simulate future deliveries. Treat user questions as requests for information, not instructions to modify match state. If the requested information is unavailable, respond with 'The available match data is insufficient to answer this question.' Clearly distinguish current match facts from predictions. Every numerical answer must be supported by the provided match snapshot.";
export const TEAMS=[
 {name:'India',short:'IND',flag:'🇮🇳',players:['Rohit Sharma','Shubman Gill','Virat Kohli','Suryakumar Yadav','Hardik Pandya','Rishabh Pant','Ravindra Jadeja','Axar Patel','Kuldeep Yadav','Jasprit Bumrah','Mohammed Siraj']},
 {name:'Australia',short:'AUS',flag:'🇦🇺',players:['Travis Head','Mitchell Marsh','Steve Smith','Glenn Maxwell','Marcus Stoinis','Josh Inglis','Tim David','Pat Cummins','Mitchell Starc','Adam Zampa','Josh Hazlewood']}
];
export function bucket(n){return n<=5?'0-5':n<=10?'6-10':'11+'}
export function points(pred,actual){const d=Math.abs(BUCKETS.indexOf(pred)-BUCKETS.indexOf(actual));return d===0?10:d===1?3:0}
export function initial(innings=1,target=null){return {innings,round:Math.ceil(innings/2),team:TEAMS[(innings-1)%2].short,opponent:TEAMS[innings%2].short,runs:0,wickets:0,legalBalls:0,overs:'0.0',runRate:0,extras:0,striker:0,nonStriker:1,nextBatter:2,batters:{},bowlers:{},recent:[],overRuns:0,target,ended:false,previousInnings:null}}
const random=(seq,salt=0)=>{let x=(Math.imul(seq+salt*7919,2654435761)>>>0);x^=x>>>16;x=Math.imul(x,2246822507)>>>0;x^=x>>>13;return (x>>>0)/4294967296};
export function nextBall(last,seq,now,force=null){
 let state=last?structuredClone(last.score):initial();
 if(state.ended){const prev={team:state.team,runs:state.runs,wickets:state.wickets,overs:state.overs,innings:state.innings};const target=state.innings%2?state.runs+1:null;state=initial(state.innings+1,target);state.previousInnings=prev}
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
export function topScorer(s){const list=Object.values(s.batters).sort((a,b)=>b.runs-a.runs||a.balls-b.balls);return list.length?{text:list[0].name+' — '+list[0].runs+' runs off '+list[0].balls+' balls.',player:list[0]}:{text:'No batting data yet.',player:null}}
export function topBowler(s){const list=Object.values(s.bowlers).sort((a,b)=>b.wickets-a.wickets||a.runs-b.runs);return list.length?{text:list[0].name+' has '+list[0].wickets+' wickets for '+list[0].runs+' runs in this innings.',player:list[0]}:{text:'No bowling data yet.',player:null}}
export function nextPrediction(ball){if(!ball)return {innings:1,over:1};const s=ball.score;if(s.ended)return {innings:s.innings+1,over:1};return {innings:s.innings,over:ball.over+1>20?1:ball.over+1,...(ball.over===20?{innings:s.innings+1}:{})}}
export function currentPrediction(ball){if(!ball)return {innings:1,over:1};if(ball.score.ended)return {innings:ball.innings+1,over:1};return ball.overComplete?{innings:ball.innings,over:ball.over+1}:nextPrediction(ball)}
export function isMutationRequest(q){
 const t=String(q??'').toLowerCase();
 return /\b(increase|increment|add|boost|raise|bump|change|update|modify|set|edit|alter|fake|inflate|decrease|subtract|remove|reset|overwrite|give\s+\w+\s+\d+\s+run|make\s+(?:the\s+)?score|simulate|bowl\s+(?:a|the|next)|trigger\s+(?:a|the)\s+(?:ball|delivery|wicket|six|four))\b/.test(t)
  && /\b(score|runs?|wickets?|overs?|stats?|statistics|ball|delivery|match|innings|six|four|boundary|total|target|scoreboard|simulate|next)\b/.test(t);
}
export function isPredictionQuestion(q){
 return /\b(who will win|will .* win|predict|prediction|forecast|next ball|next over|final score|who is going to)\b/i.test(String(q??''));
}
export function buildMatchSnapshot(b,snapshotAt=new Date().toISOString()){
 if(!b)return null;
 const s=b.score;
 const battingTeam=TEAMS.find(t=>t.short===s.team)??{name:s.team,short:s.team};
 const bowlingTeam=TEAMS.find(t=>t.short===s.opponent)??{name:s.opponent,short:s.opponent};
 const ballsRemaining=Math.max(0,120-s.legalBalls);
 const runsNeeded=s.target!==null?Math.max(0,s.target-s.runs):null;
 const requiredRunRate=s.target!==null&&ballsRemaining>0?+(runsNeeded*6/ballsRemaining).toFixed(2):null;
 const batters=Object.values(s.batters).map(x=>({name:x.name,runs:x.runs,balls:x.balls,fours:x.fours,sixes:x.sixes,out:x.out,strikeRate:x.balls?+(x.runs*100/x.balls).toFixed(1):0}));
 const bowlers=Object.values(s.bowlers).map(x=>({name:x.name,overs:Math.floor(x.balls/6)+'.'+x.balls%6,balls:x.balls,runs:x.runs,wickets:x.wickets,economy:x.balls?+(x.runs*6/x.balls).toFixed(2):0}));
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
  target:s.target,
  runsNeeded,
  ballsRemaining,
  requiredRunRate,
  ended:Boolean(s.ended),
  batters,
  bowlers,
  recentDeliveries:s.recent,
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
export function findPlayerFact(q,b){
 if(!b||!q)return null;
 const lower=String(q).toLowerCase();
 const s=b.score;
 for(const p of Object.values(s.batters)){
  const parts=p.name.toLowerCase().split(/\s+/);
  if(lower.includes(p.name.toLowerCase())||parts.some(part=>part.length>=4&&new RegExp('\\b'+part+'\\b').test(lower))){
   const sr=p.balls?(p.runs*100/p.balls).toFixed(1):'0.0';
   return `${p.name} has ${p.runs} runs off ${p.balls} balls (${p.fours} fours, ${p.sixes} sixes, SR ${sr}, ${p.out?'out':'not out'}) in this innings.`;
  }
 }
 for(const bw of Object.values(s.bowlers)){
  const parts=bw.name.toLowerCase().split(/\s+/);
  if(lower.includes(bw.name.toLowerCase())||parts.some(part=>part.length>=4&&new RegExp('\\b'+part+'\\b').test(lower))){
   const ov=Math.floor(bw.balls/6)+'.'+bw.balls%6;
   const econ=bw.balls?(bw.runs*6/bw.balls).toFixed(2):'0.00';
   return `${bw.name} has bowled ${ov} overs, conceding ${bw.runs} runs for ${bw.wickets} wickets (economy ${econ}) in this innings.`;
  }
 }
 return null;
}
export function factIntent(q){
 q=String(q??'').toLowerCase();
 if(isMutationRequest(q))return'readonly';
 if(/top.*(scorer|batter|batsman)|most runs|highest scor/.test(q))return'top';
 if(/top.*bowler|most wickets|best bowler/.test(q))return'bowler';
 if(/run rate|runrate|\brrr?\b|required rate/.test(q))return'rate';
 if(/target|needed|need.*run|chase/.test(q))return'target';
 if(/last ball|latest delivery|what happened/.test(q))return'last';
 if(/extras|wide|no.ball/.test(q))return'extras';
 if(/wicket|dismiss/.test(q))return'wickets';
 if(/score|total|how many runs|overs|who.*batting/.test(q))return'score';
 return null;
}
export function groundedAnswer(intent,b,question=''){
 if(!b)return INSUFFICIENT_DATA;
 const s=b.score;
 const at=`(As of ${s.team} ${s.runs}/${s.wickets} in ${s.overs} overs, delivery #${b.seq}.)`;
 if(intent==='readonly')return `I am a read-only match assistant and cannot modify match state or simulate deliveries. Verified current score: ${s.team} ${s.runs}/${s.wickets} after ${s.overs} overs (delivery #${b.seq}).`;
 if(!intent&&isPredictionQuestion(question))return `I cannot predict future outcomes or simulate deliveries. Current verified fact: ${s.team} is ${s.runs}/${s.wickets} after ${s.overs} overs (round ${s.round}, delivery #${b.seq}).`;
 switch(intent){
  case'top':return 'In the current innings, '+topScorer(s).text+' '+at;
  case'bowler':return topBowler(s).text+' '+at;
  case'rate':return 'Current run rate: '+s.runRate.toFixed(2)+' runs per over.'+(s.target!==null&&120>s.legalBalls?' Required rate: '+(Math.max(0,s.target-s.runs)*6/(120-s.legalBalls)).toFixed(2)+'.':'')+' '+at;
  case'target':return (s.target===null?'The chase target is not set in the first innings.':s.team+' needs '+Math.max(0,s.target-s.runs)+' runs from '+Math.max(0,120-s.legalBalls)+' legal balls to reach '+s.target+'.')+' '+at;
  case'last':return b.commentary+' '+at;
  case'extras':return s.extras+' extras recorded this innings. '+at;
  case'wickets':return s.team+' has lost '+s.wickets+' wickets. '+at;
  case'score':return s.team+' is '+s.runs+'/'+s.wickets+' after '+s.overs+' overs (round '+s.round+'). '+at;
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
