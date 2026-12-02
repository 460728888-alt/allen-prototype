import {assessData,stockQuality,stageOf,waitingForClosingData} from './personal-domain.js';
import {buildHorizonResearch,requiredFinancialPeriod} from './horizon-score.js';
export const OPPORTUNITY_VERSION='horizon-opportunities-1';
export const HORIZONS={short:{label:'短期',window:'5—10个交易日',bars:61},medium:{label:'中期',window:'20—60个交易日',bars:120},long:{label:'长期',window:'120—250个交易日',bars:251}};
const finite=x=>typeof x==='number'&&Number.isFinite(x),integer=x=>Number.isSafeInteger(x)&&x>=0;
const stamp=x=>typeof x==='string'&&Number.isFinite(Date.parse(x));
const symbol=x=>typeof x==='string'&&/^\d{6}\.(SS|SZ)$/.test(x);
export function validPeriod(p,h){
 return !!p&&p.state==='ok'&&Number.isInteger(p.score)&&p.score>=0&&p.score<=100
  &&typeof p.reviewCandidate==='boolean'&&p.requiredBars===HORIZONS[h].bars&&integer(p.availableBars)&&p.availableBars>=p.requiredBars
  &&Array.isArray(p.components)&&p.components.length>0&&p.components.every(c=>finite(c?.points)&&finite(c?.max)&&c.max>0&&c.points>=0&&c.points<=c.max)
  &&p.components.reduce((s,c)=>s+c.max,0)===100&&p.components.reduce((s,c)=>s+c.points,0)===p.score;
}
export function periodCurrent(p,h,now=new Date()){
 return validPeriod(p,h)&&(h!=='long'||typeof p.reportDate==='string'&&p.reportDate>=requiredFinancialPeriod(new Date(now.getTime()+8*3600000).toISOString().slice(0,10)));
}
export function buildOpportunityIndex({market,status,calendar,details={},researchBundles={},researchIndex=null,asOf}){
 if(!stamp(asOf))throw Error('Explicit opportunity build time required');
 const assessment=assessData(status,market,calendar,new Date(asOf)),coverage={poolSize:market?.stocks?.length||0,priceUsable:0,periods:{}};
 const base={schema:1,version:OPPORTUNITY_VERSION,scoreVersion:'horizon-research-1',kind:'unvalidated_research_score',generatedAt:asOf,
  marketGeneratedAt:market?.generatedAt||null,researchGeneratedAt:researchIndex?.generatedAt||null,priceDataThrough:assessment.dataThrough,
  expectedThrough:assessment.expectedThrough,probabilitiesEnabled:false,qualified:null,formalStrategyChanged:false,coverage,items:[]};
 if(!assessment.canJudge){
  for(const h of Object.keys(HORIZONS))coverage.periods[h]={evaluated:0,candidates:null,insufficient:coverage.poolSize,reasons:{[assessment.title]:coverage.poolSize}};
  return {...base,state:'unavailable',message:assessment.message||'行情不可判断，研究分暂停，不能解释为没有机会。'};
 }
 for(const s of Array.isArray(market?.stocks)?market.stocks:[]){
  if(!symbol(s?.symbol))continue;
  const q=stockQuality(s,assessment);
  if(!q.canJudge)continue;
  coverage.priceUsable++;
  const raw=details[s.symbol],matched=raw?.symbol===s.symbol&&raw.dataThrough===s.dataThrough&&raw.generatedAt===s.generatedAt;
  let d=matched?raw:{...s,history:[]};
  if(Array.isArray(d.history)&&d.history.length){
   const sessions=calendar.sessions,positions=new Set(sessions),history=d.history;
   if(history.some(r=>!positions.has(r?.date)))d={...d,data:{...d.data,state:'insufficient'}};
   else if(!history.some((r,i)=>i&&r.date<=history[i-1].date)){
    const byDate=new Map(history.map(r=>[r.date,r]));
    d={...d,history:sessions.filter(date=>date>=history[0].date&&date<=d.dataThrough).map(date=>byDate.get(date)||{date,complete:true,missingSession:true,open:null,high:null,low:null,close:null,volume:null})};
   }
  }
  const entry=researchIndex?.symbols?.[s.symbol],b=researchBundles[s.symbol];
  const bundle=b?.symbol===s.symbol&&entry?.bundleId===b.bundleId?b:null;
  const research=buildHorizonResearch(d,bundle,{asOf});
  base.items.push({symbol:s.symbol,stage:stageOf(s,assessment),research});
 }
 base.items.sort((a,b)=>a.symbol.localeCompare(b.symbol));
 for(const h of Object.keys(HORIZONS)){
  const records=base.items.map(x=>x.research?.periods?.[h]),valid=records.filter(p=>validPeriod(p,h)),reasons={};
  for(const p of records)if(!validPeriod(p,h)){const reason=p?.reason||'评分资料缺失';reasons[reason]=(reasons[reason]||0)+1;}
  coverage.periods[h]={evaluated:valid.length,candidates:valid.length?valid.filter(p=>p.reviewCandidate).length:null,
   insufficient:coverage.poolSize-valid.length,reasons};
 }
 return {...base,state:assessment.state==='partial'||Object.values(coverage.periods).some(x=>x.insufficient>0)?'partial':'ok',
  message:'按固定规则生成独立周期研究分；未经收益验证，不是概率或正式合格候选。'};
}
export function selectHorizonView(index,{market,assessment,now=new Date(),horizon='short',minimum=70,stage='all',watchOnly=false,watchlist=[],query='',limit=6,longDataCurrent=true,pauseForNews=()=>false}={}){
 const h=Object.hasOwn(HORIZONS,horizon)?horizon:'short',min=[0,70,80,90].includes(minimum)?minimum:70;
 const filters={minimum:min,stage,watchOnly:!!watchOnly,query:String(query||'')},meta={generatedAt:index?.generatedAt,version:index?.scoreVersion,priceDataThrough:index?.priceDataThrough};
 const base={state:'unavailable',message:'无法完成判断，评分数据尚未核验，不能解释为没有机会。',horizon:h,label:HORIZONS[h].label,filters,
  rows:[],totalMatches:0,shownCount:0,hasMore:false,coverage:index?.coverage||{poolSize:market?.stocks?.length||0,priceUsable:0},indexMeta:meta,overview:[]};
 const unavailable=message=>({...base,message,overview:Object.entries(HORIZONS).map(([id,d])=>({id,...d,candidateCount:null,scored:0,total:base.coverage.poolSize,top:null,reason:message}))});
 if(waitingForClosingData(assessment))return {
  ...unavailable('当前只发布到 '+assessment.dataThrough+'，等待 '+assessment.expectedThrough+' 的完整收盘行情。'),
  awaitingClose:assessment.expectedThrough
 };
 if(!assessment?.canJudge)return unavailable(assessment?.title==='无法完成判断'?'无法完成判断：行情失败或不足，暂停推荐关注。':(assessment?.title||'数据未核验')+'，暂停推荐关注。');
 if(!index||index.schema!==1||index.version!==OPPORTUNITY_VERSION||index.scoreVersion!=='horizon-research-1'
  ||index.kind!=='unvalidated_research_score'||index.probabilitiesEnabled!==false||index.qualified!==null||index.formalStrategyChanged!==false
  ||!['ok','partial'].includes(index.state)||!stamp(index.generatedAt)||Date.parse(index.generatedAt)>now.getTime()+5000
  ||index.marketGeneratedAt!==market?.generatedAt||index.priceDataThrough!==assessment.expectedThrough
  ||!Array.isArray(index.items)||new Set(index.items.map(x=>x?.symbol)).size!==index.items.length)return unavailable('周期评分尚未生成、已过期或与行情版本不一致；暂停推荐关注。');
 const bySymbol=new Map((market.stocks||[]).map(s=>[s.symbol,s]));
 const candidates={},longBlockedMessage='长期评分所用财报与当前资料版本未核验，暂停展示。';let malformed=false;
 for(const id of Object.keys(HORIZONS)){
  const rows=[];
  if(id==='long'&&!longDataCurrent){
   candidates[id]=rows;
   base.overview.push({id,...HORIZONS[id],candidateCount:null,scored:0,total:base.coverage.poolSize,top:null,reason:longBlockedMessage});
   continue;
  }
  for(const x of index.items){
   if(!symbol(x?.symbol)) {malformed=true;continue;}
   const stock=bySymbol.get(x.symbol),p=x.research?.periods?.[id];
   if(!stock||!stockQuality(stock,assessment).canJudge)continue;
   if(p?.state==='ok'&&!validPeriod(p,id)){malformed=true;continue;}
   if(periodCurrent(p,id,now))rows.push({stock,research:p,stage:x.stage||{id:'trend',label:'阶段待核验'}});
  }
  rows.sort((a,b)=>b.research.score-a.research.score||a.stock.symbol.localeCompare(b.stock.symbol));
  candidates[id]=rows;
  const ranked=rows.filter(x=>x.research.reviewCandidate),top=ranked[0];
  const describeTop=row=>row?{symbol:row.stock.symbol,name:row.stock.name,score:row.research.score,confirmation:row.research.confirmation,invalidation:row.research.invalidation}:null;
  const priority=top&&pauseForNews(top.stock.symbol)?describeTop(ranked.find(x=>!pauseForNews(x.stock.symbol))):undefined;
  base.overview.push({id,...HORIZONS[id],candidateCount:rows.length?ranked.length:null,scored:rows.length,total:base.coverage.poolSize,
   top:describeTop(top),...(priority===undefined?{}:{priorityTop:priority}),
   reason:top?(top.research.support?.[0]||top.research.reason):rows.length?'本周期暂无达到研究条件的候选':'本周期所需历史或财报不足'});
 }
 if(h==='long'&&!longDataCurrent)return {...base,state:'insufficient',message:longBlockedMessage};
 if(malformed&&!candidates[h].length)return unavailable('评分数据格式无法核验，暂停展示结果。');
 const all=candidates[h],watch=new Set(watchlist),q=filters.query.trim().toLowerCase();
 const initial=all.filter(x=>min===0||x.research.reviewCandidate&&x.research.score>=min);
 const matched=initial.filter(x=>(stage==='all'||x.stage.id===stage)&&(!watchOnly||watch.has(x.stock.symbol))
  &&(!q||(x.stock.name+' '+x.stock.symbol).toLowerCase().includes(q)));
 const cap=Math.max(1,Math.min(1200,Number.isInteger(limit)?limit:6)),filtered=min!==70||stage!=='all'||watchOnly||!!q;
 const lead=matched[0]&&pauseForNews(matched[0].stock.symbol)
  ?matched.find(row=>row.research.reviewCandidate&&!pauseForNews(row.stock.symbol))||null:undefined;
 return {...base,state:!all.length?'insufficient':!matched.length?(filtered?'filtered_empty':'empty'):'ready',
  message:!all.length?'该周期历史或必需财报不足，无法评分；不代表没有机会。':!matched.length?(filtered?'当前筛选没有匹配，可重置筛选。':'本次可评分范围暂无符合本周期研究条件的股票，可以继续等待。'):'按研究分排序，分数相同按代码排序；仍需核验条件与风险。',
  rows:matched.slice(0,cap),...(lead===undefined?{}:{lead}),totalMatches:matched.length,shownCount:Math.min(cap,matched.length),hasMore:matched.length>cap};
}
