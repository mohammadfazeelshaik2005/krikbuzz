export const INTERVAL=2500, MATCH_ID='demo', BUCKETS=['0-5','6-10','11+'];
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
export function nextPrediction(ball){if(!ball)return {innings:1,over:1};const s=ball.score;if(s.ended)return {innings:s.innings+1,over:1};return {innings:s.innings,over:ball.over+1>20?1:ball.over+1,...(ball.over===20?{innings:s.innings+1}:{})}}
export function currentPrediction(ball){if(!ball)return {innings:1,over:1};if(ball.score.ended)return {innings:ball.innings+1,over:1};return ball.overComplete?{innings:ball.innings,over:ball.over+1}:nextPrediction(ball)}
export function factIntent(q){q=q.toLowerCase();if(/top.*(scorer|batter|batsman)|most runs|highest scor/.test(q))return'top';if(/top.*bowler|most wickets|best bowler/.test(q))return'bowler';if(/run rate|runrate|\brrr?\b|required rate/.test(q))return'rate';if(/target|needed|need.*run|chase/.test(q))return'target';if(/last ball|latest delivery|what happened/.test(q))return'last';if(/extras|wide|no.ball/.test(q))return'extras';if(/wicket|dismiss/.test(q))return'wickets';if(/score|total|how many runs|overs|who.*batting/.test(q))return'score';return null}
export function groundedAnswer(intent,b){if(!b)return 'There are no deliveries recorded yet.';const s=b.score;switch(intent){case'top':return 'In the current innings, '+topScorer(s).text;case'bowler':{const a=Object.values(s.bowlers).sort((x,y)=>y.wickets-x.wickets||x.runs-y.runs)[0];return a?a.name+' has '+a.wickets+' wickets for '+a.runs+' runs in this innings.':'No bowling data yet.'}case'rate':return 'Current run rate: '+s.runRate.toFixed(2)+' runs per over.'+(s.target!==null&&120>s.legalBalls?' Required rate: '+(Math.max(0,s.target-s.runs)*6/(120-s.legalBalls)).toFixed(2)+'.':'');case'target':return s.target===null?'The chase target is not set in the first innings.':s.team+' needs '+Math.max(0,s.target-s.runs)+' runs from '+Math.max(0,120-s.legalBalls)+' legal balls to reach '+s.target+'.';case'last':return b.commentary;case'extras':return s.extras+' extras recorded this innings.';case'wickets':return s.team+' has lost '+s.wickets+' wickets.';case'score':return s.team+' is '+s.runs+'/'+s.wickets+' after '+s.overs+' overs (round '+s.round+').';default:return 'I can only answer from recorded match data. Ask about the current score, top scorer, wickets, extras, run rate, target or last ball.'}}
