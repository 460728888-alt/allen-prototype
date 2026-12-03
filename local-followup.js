import {assessData,stockQuality} from './personal-domain.js';
import {buildHorizonResearch,HORIZON_SCORE_VERSION} from './horizon-score.js';
import {selectHorizonView} from './opportunity-index.js';
import {assertWindow,calendarExpectation,chinaDate} from './lib/data-contract.js';
import {FORWARD_WINDOWS} from './forward-score-study.js';
import {reviewPublishedQuotes} from './source-integrity-review.js';
import {applyCandidatePriceAudit} from './candidate-price-review.js';

export const LOCAL_FOLLOWUP_VERSION='local-followup-1';
export const LOCAL_OBSERVATION_SESSIONS=FORWARD_WINDOWS.short;
const PRICE_PROTOCOL='next_unopened_session_open_to_fifth_close_price_only';
const finite=x=>typeof x==='number'&&Number.isFinite(x),positive=x=>finite(x)&&x>0;
const symbol=x=>typeof x==='string'&&/^\d{6}\.(SS|SZ)$/.test(x);
const day=x=>typeof x==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(x)&&Number.isFinite(Date.parse(x))&&new Date(x).toISOString().slice(0,10)===x;
const stamp=x=>typeof x==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(x)&&day(x.slice(0,10))&&Number.isFinite(Date.parse(x));
const openTime=d=>Date.parse(d+'T09:30:00+08:00'),closeTime=d=>Date.parse(d+'T15:05:00+08:00');
const clone=x=>JSON.parse(JSON.stringify(x));
const recordId=(s,d)=>s+'|'+d;
const mean=rows=>rows.reduce((sum,row)=>sum+row.volume,0)/rows.length;
const labels=[['priorTrend','上涨趋势'],['pullback','正常回调'],['volumeDry','缩量证据'],['compression','横盘收窄'],['breakout','放量突破']];
const priceNote='提供方原始价格变化；未核验成交、费用、滑点和个人持仓，不是实际交易收益。';

export function emptyLocalFollowup(){
 return {schema:1,version:LOCAL_FOLLOWUP_VERSION,createdAt:null,updatedAt:null,records:[],transitions:[],observations:[]};
}

function validateLedger(ledger){
 const reject=()=>{throw Error('本地持续跟踪记录格式无效；请保留原文件并从备份恢复。')};
 if(!ledger||ledger.schema!==1||ledger.version!==LOCAL_FOLLOWUP_VERSION
  ||!['records','transitions','observations'].every(key=>Array.isArray(ledger[key]))
  ||[ledger.createdAt,ledger.updatedAt].some(value=>value!==null&&!stamp(value)))reject();
 const ids=new Set();
 for(const r of ledger.records){
  if(!symbol(r?.symbol)||!day(r.dataThrough)||r.id!==recordId(r.symbol,r.dataThrough)||ids.has(r.id)
   ||!stamp(r.recordedAt)||Date.parse(r.recordedAt)<closeTime(r.dataThrough)||!positive(r.anchorClose)
   ||r.scoreVersion!==HORIZON_SCORE_VERSION||!Array.isArray(r.steps)||r.steps.length!==5
   ||!Number.isInteger(r.score)||r.score<0||r.score>100||r.holdSessions!==LOCAL_OBSERVATION_SESSIONS
   ||!Array.isArray(r.observationDays)||r.observationDays.length!==LOCAL_OBSERVATION_SESSIONS
   ||r.observationDays.some((d,i)=>!day(d)||(i>0&&d<=r.observationDays[i-1]))
   ||r.entryDate!==r.observationDays[0]||r.exitDate!==r.observationDays.at(-1)
   ||r.entryDate<=r.dataThrough||openTime(r.entryDate)<=Date.parse(r.recordedAt))reject();
  ids.add(r.id);
 }
 for(const key of ['transitions','observations']){
  if(new Set(ledger[key].map(item=>item?.id)).size!==ledger[key].length)reject();
 }
 if(ledger.transitions.some(t=>!symbol(t?.symbol)||typeof t.id!=='string'||!stamp(t.recordedAt)))reject();
 if(ledger.observations.some(o=>!ids.has(o?.recordId)||!symbol(o.symbol)||!stamp(o.examinedAt)
  ||!['observed','paused'].includes(o.state)||!day(o.dataThrough)
  ||(o.state==='observed'&&(!finite(o.priceChange)||!positive(o.entryPrice)||!positive(o.exitPrice)))))reject();
}

function activeSymbols(personal){
 const sources=new Map();
 const add=(code,kind)=>{if(symbol(code)){if(!sources.has(code))sources.set(code,new Set());sources.get(code).add(kind)}};
 for(const code of Array.isArray(personal?.watchlist)?personal.watchlist:[])add(code,'watchlist');
 for(const holding of Array.isArray(personal?.portfolio)?personal.portfolio:[])add(holding?.symbol,'holding');
 for(const research of Array.isArray(personal?.research)?personal.research:[]){
  if(research?.status==='observing')add(research.symbol,'research');
 }
 return sources;
}

function unknownSteps(reason){
 return labels.map(([id,label],i)=>({number:i+1,id,label,state:'unknown',passed:null,value:null,formula:null,
  windowFrom:null,windowThrough:null,reason}));
}

function pauseRow(code,name,reason,dataThrough=null){
 return {symbol:code,name:name||code,state:'paused',reason,dataThrough,score:null,
  stage:{id:'paused',label:'暂停核验',reason},steps:unknownSteps(reason)};
}

function batchAssessment(input,now){
 const {market,status,calendar}=input;
 const assessed=assessData(status,market,calendar,now);
 const pause=message=>({...assessed,state:'unverified',title:'暂停核验',message,canJudge:false});
 if(!assessed.canJudge)return assessed;
 if(market?.schema!==1||status?.schema!==1||market.dataKind!=='historical_provider_data'
  ||!stamp(market.generatedAt)||Date.parse(market.generatedAt)>now.getTime()
  ||Date.parse(market.generatedAt)<closeTime(assessed.expectedThrough)
  ||typeof market.codeSourceCommit!=='string'||!market.codeSourceCommit||market.codeSourceCommit!==status.codeSourceCommit
  ||market.expectedThrough!==assessed.expectedThrough||status.expectedThrough!==assessed.expectedThrough
  ||status.preservedPrevious===true||!calendar?.version)
  return pause('行情生成时刻、代码版本或完整交易日不一致，暂停本地新判断。');
 const codes=market.stocks.map(stock=>stock?.symbol);
 if(codes.some(code=>!symbol(code))||new Set(codes).size!==codes.length)
  return pause('行情证券代码重复或无效，暂停本地判断。');
 return assessed;
}

// Match the complete detail to this exact public batch, then restore calendar gaps.
function currentDetail(stock,detail,input,assessment,now){
 const reject=reason=>({reason});
 const q=stockQuality(stock,assessment);
 if(!q.canJudge)return reject(q.reason);
 const {market,calendar}=input;
 if(!detail||detail.symbol!==stock.symbol||detail.dataThrough!==assessment.expectedThrough
  ||detail.generatedAt!==market.generatedAt||stock.generatedAt!==market.generatedAt
  ||detail.data?.state!=='ok'||detail.data.calendarVersion!==calendar.version||stock.data.calendarVersion!==calendar.version
  ||!Array.isArray(detail.history)||!detail.history.length)
  return reject('完整日线档案缺失或与当前行情批次不一致。');
 const history=detail.history,sessionSet=new Set(calendar.sessions);
 if(history.some((row,i)=>!day(row?.date)||!sessionSet.has(row.date)||row.date>assessment.expectedThrough
  ||closeTime(row.date)>now.getTime()||(i>0&&row.date<=history[i-1].date)))
  return reject('日线含未来、重复、乱序或日历外数据，暂停判断。');
 if(history.at(-1).date!==assessment.expectedThrough)return reject('完整日线档案尚未到应有交易日。');
 const byDate=new Map(history.map(row=>[row.date,row]));
 const rows=calendar.sessions.filter(date=>date>=history[0].date&&date<=assessment.expectedThrough)
  .map(date=>byDate.get(date)||{date,complete:true,missingSession:true,open:null,high:null,low:null,close:null,volume:null});
 if(!positive(detail.price)||Math.abs(detail.price-stock.price)>0.005||Math.abs(rows.at(-1).close-stock.price)>0.005)
  return reject('行情价格与完整档案收盘价不一致。');
 return {detail:{...detail,history:rows,data:{...detail.data,expectedThrough:assessment.expectedThrough}}};
}

function buildRow(code,stock,detail,input,assessment,view,now){
 if(!assessment.canJudge)return pauseRow(code,stock?.name,assessment.message,assessment.dataThrough);
 if(view.state==='unavailable')return pauseRow(code,stock?.name,view.message,assessment.dataThrough);
 const normalized=currentDetail(stock,detail,input,assessment,now);
 if(normalized.reason)return pauseRow(code,stock?.name,normalized.reason,assessment.dataThrough);
 const d=normalized.detail,short=buildHorizonResearch(d,null,{asOf:input.asOf}).periods.short;
 if(short.state!=='ok')return pauseRow(code,stock?.name,short.reason,assessment.dataThrough);
 const published=view.rows.find(row=>row.stock.symbol===code)?.research;
 if(!published||published.score!==short.score||published.windowThrough!==short.windowThrough
  ||JSON.stringify(published.components)!==JSON.stringify(short.components))
  return pauseRow(code,stock?.name,'当前档案复算与已发布短期证据不一致，暂停新增记录。',assessment.dataThrough);
 const steps=short.components.slice(0,4).map((component,i)=>({
  number:i+1,id:component.id,label:labels[i][1],state:component.points===component.max?'met':'not_met',
  passed:component.points===component.max,value:clone(component.value),formula:component.formula,
  windowFrom:component.value?.from||(i>=2?d.history.at(-25).date:short.windowFrom),windowThrough:component.value?.through||short.windowThrough,reason:null
 }));
 const last=d.history.at(-1),ratio=last.volume/mean(d.history.slice(-21,-1)),breakout=d.levels.breakout,
  invalidation=d.levels.invalidation??d.levels.stop,triggered=last.close>=breakout&&ratio>=1.5;
 steps.push({number:5,id:'breakout',label:labels[4][1],state:triggered?'met':'not_met',passed:triggered,
  value:{close:last.close,breakout,volumeRatio:ratio,requiredVolumeRatio:1.5},
  formula:'完整日线收盘≥同日统一突破参考，且当日成交量/此前20根均量≥1.5；触及条件仍需后续守位核验。',
  windowFrom:d.history.at(-21).date,windowThrough:last.date,reason:null});
 const prefix=steps.findIndex(step=>!step.passed),count=prefix<0?5:prefix;
 const stage=last.close<=invalidation?{id:'invalid',label:'当前结构失效',reason:'完整收盘触及当前结构失效参考。'}:
  count===5?{id:'trigger',label:'五项条件触及·待跟踪',reason:'五项量价证据可核对；没有因此获得正式买入资格。'}:
  count===4?{id:'compression',label:'收窄整理·等待放量',reason:'前四项条件满足，价格量能触发尚未满足。'}:
  count===3?{id:'volume_dry',label:'量能减少·等待收窄',reason:'前置上涨、回调及缩量证据满足，收窄条件未满足。'}:
  count===2?{id:'pullback',label:'回调阶段·等待缩量',reason:'前置上涨和回调满足，缩量条件尚未满足。'}:
  count===1?{id:'trend',label:'上涨阶段·等待回调',reason:'前置上涨成立，随后正常回调尚未满足。'}:
  {id:'watch',label:'前置趋势待满足',reason:'前置上涨条件尚未满足，后续单项不能替代先后条件。'};
 return {symbol:code,name:stock.name||code,state:'ok',reason:short.reason,dataThrough:assessment.expectedThrough,
  score:short.score,stage,steps,anchorClose:last.close,breakout,invalidation,confirmation:short.confirmation,
  scoreVersion:HORIZON_SCORE_VERSION,reviewCandidate:short.reviewCandidate,probability:null,qualified:null};
}

function observationSchedule(calendar,now){
 const days=calendar.sessions.filter(date=>openTime(date)>now.getTime()).slice(0,LOCAL_OBSERVATION_SESSIONS);
 return days.length===LOCAL_OBSERVATION_SESSIONS?days:null;
}

function transitionSignature(row){return JSON.stringify([row.state,row.stage.id,row.steps.map(step=>step.state),row.state==='paused'?row.reason:null])}

function observe(record,stock,detail,input,assessment,now){
 const paused=reason=>({state:'paused',reason,priceChange:null,entryPrice:null,exitPrice:null});
 if(!assessment.canJudge)return paused(assessment.message);
 const verifiedDays=input.calendar.sessions.filter(date=>openTime(date)>Date.parse(record.recordedAt)).slice(0,LOCAL_OBSERVATION_SESSIONS);
 if(verifiedDays.length!==record.observationDays.length||verifiedDays.some((date,i)=>date!==record.observationDays[i]))
  return paused('交易日历中的原五日观察序列已变化或覆盖不足，须核验后再比较。');
 const normalized=currentDetail(stock,detail,input,assessment,now);
 if(normalized.reason)return paused(normalized.reason);
 const d=normalized.detail,actions=d.data.corporateActions;
 if(d.data.priceBasis!=='judgment_day_raw'||!Array.isArray(actions)||actions.some(event=>!day(event?.date))
  ||!day(d.data.historyStart)||d.data.historyStart>record.dataThrough)
  return paused('原价尺度、历史覆盖或公司行动资料不足，暂停五日价格比较。');
 if(actions.some(event=>event.date>record.dataThrough&&event.date<=record.exitDate))
  return paused('观察期间存在公司行动，原价格不可直接比较。');
 const byDate=new Map(d.history.map(row=>[row.date,row])),rows=[record.dataThrough,...record.observationDays].map(date=>byDate.get(date));
 if(rows.some(row=>row?.complete!==true))return paused('五个交易日的完整价格或原留档日价格缺失。');
 try{assertWindow(rows,rows.length)}catch{return paused('五日价格窗口缺价、缺量、停牌或日线格式异常。')}
 if(rows.some(row=>!positive(row.scaleFactor)))return paused('历史复权尺度缺失，不能换算到提供方原价。');
 const raw=(row,key)=>row[key]/row.scaleFactor;
 const anchor=raw(rows[0],'close'),entry=raw(rows[1],'open'),exit=raw(rows.at(-1),'close');
 if(![anchor,entry,exit].every(positive)||Math.abs(anchor-record.anchorClose)>0.005)
  return paused('提供方修订了原留档价格或历史尺度；保留原判断，暂停结果比较。');
 const priceChange=exit/entry-1;
 return finite(priceChange)?{state:'observed',reason:null,priceChange,entryPrice:entry,exitPrice:exit}:
  paused('无法计算有限的五日原价变化。');
}

function latestFor(items,key,value){return items.findLast(item=>item[key]===value)||null}

/**
 * Pure local-only reducer. The caller must persist the result outside public data/.
 * Every new record uses the caller's actual execution time, never an imported
 * research creation time. Future observations cannot alter recorded evidence.
 */
export function advanceLocalFollowup(previous,input){
 const ledger=previous??emptyLocalFollowup();validateLedger(ledger);
 if(!stamp(input?.asOf))throw Error('本地持续跟踪需要显式带时区的实际执行时刻。');
 const now=new Date(input.asOf),asOf=now.toISOString();
 const reviewed=reviewPublishedQuotes(input.status,input.market);
 const audited=applyCandidatePriceAudit(reviewed.status,reviewed.market,input.opportunities,now);
 input={...input,market:audited.market,status:audited.status};
 const active=activeSymbols(input.personal),
  codes=new Set([...active.keys(),...ledger.records.map(record=>record.symbol)]);
 let assessment=batchAssessment(input,now);
 if(ledger.updatedAt&&Date.parse(ledger.updatedAt)>now.getTime())assessment={...assessment,state:'unverified',title:'时间倒退',
  message:'执行时间早于已有本地记录，暂停写入及结果观察。',canJudge:false};
 const temporalBackwards=ledger.updatedAt&&Date.parse(ledger.updatedAt)>now.getTime();
 let view={state:'unavailable',message:assessment.message,rows:[]};
 if(assessment.canJudge){
  view=selectHorizonView(input.opportunities,{market:input.market,assessment,now,horizon:'short',minimum:0,limit:1200,longDataCurrent:false});
  if(!stamp(input.opportunities?.generatedAt)||Date.parse(input.opportunities.generatedAt)<Date.parse(input.market.generatedAt)
   ||Date.parse(input.opportunities.generatedAt)>now.getTime())view={state:'unavailable',message:'研究证据生成时间无效或晚于当前执行时刻。',rows:[]};
 }
 const stockMap=new Map((Array.isArray(input.market?.stocks)?input.market.stocks:[]).map(stock=>[stock?.symbol,stock])),details=input.details||{},
  rows=[...codes].sort().map(code=>({...buildRow(code,stockMap.get(code),details[code],input,assessment,view,now),
   tracking:active.has(code),sources:[...(active.get(code)||[])],probability:null,qualified:null}));
 const records=ledger.records.slice(),transitions=ledger.transitions.slice(),observations=ledger.observations.slice();
 let registered=0,transitionsAdded=0,observationsAdded=0;
 const schedule=assessment.canJudge?observationSchedule(input.calendar,now):null;
 if(!temporalBackwards){
  for(const row of rows){
   const signature=transitionSignature(row),last=latestFor(transitions,'symbol',row.symbol);
   if(signature!==last?.signature){
    transitions.push({id:row.symbol+'|'+asOf+'|'+(transitions.length+1),symbol:row.symbol,recordedAt:asOf,
     dataThrough:row.dataThrough,from:last?.to??null,to:row.stage.id,label:row.stage.label,reason:row.stage.reason,signature});
    transitionsAdded++;
   }
   if(!row.tracking||row.state!=='ok'||records.some(record=>record.id===recordId(row.symbol,row.dataThrough)))continue;
   if(!schedule){row.registrationReason='交易日历尚未覆盖随后五个未开盘交易日，暂不建立新五日观察。';continue}
   const record={id:recordId(row.symbol,row.dataThrough),symbol:row.symbol,name:row.name,recordedAt:asOf,
    dataThrough:row.dataThrough,marketGeneratedAt:input.market.generatedAt,opportunityGeneratedAt:input.opportunities.generatedAt,
    codeSourceCommit:input.market.codeSourceCommit,calendarVersion:input.calendar.version,scoreVersion:HORIZON_SCORE_VERSION,
    score:row.score,stage:clone(row.stage),steps:clone(row.steps),anchorClose:row.anchorClose,breakout:row.breakout,
    invalidation:row.invalidation,holdSessions:LOCAL_OBSERVATION_SESSIONS,entryDate:schedule[0],exitDate:schedule.at(-1),
    observationDays:schedule.slice(),protocol:PRICE_PROTOCOL,probability:null,qualified:null,
    source:clone(stockMap.get(row.symbol)?.source??null)};
   records.push(record);registered++;
  }
  for(const record of records){
   if(closeTime(record.exitDate)>now.getTime()||latestFor(observations,'recordId',record.id)?.state==='observed')continue;
   const result=observe(record,stockMap.get(record.symbol),details[record.symbol],input,assessment,now),
    dataThrough=day(assessment.expectedThrough)?assessment.expectedThrough:chinaDate(now),
    key=JSON.stringify([record.id,result.state,result.reason,dataThrough]);
   if(observations.some(item=>item.id===key))continue;
   observations.push({id:key,recordId:record.id,symbol:record.symbol,examinedAt:asOf,dataThrough,
    calendarVersion:input.calendar?.version??null,
    entryDate:record.entryDate,exitDate:record.exitDate,protocol:PRICE_PROTOCOL,holdSessions:LOCAL_OBSERVATION_SESSIONS,
    ...result,actualTradingReturn:null,netReturn:null,note:priceNote});
   observationsAdded++;
  }
 }
 const changed=registered+transitionsAdded+observationsAdded>0;
 const next=changed?{...ledger,createdAt:ledger.createdAt||asOf,updatedAt:asOf,records,transitions,observations}:ledger;
 let waiting=0,observed=0,observationPaused=0;
 for(const record of records){
  const result=latestFor(observations,'recordId',record.id);
  if(result?.state==='observed')observed++;
  else if(result?.state==='paused')observationPaused++;
  else waiting++;
 }
 for(const row of rows){
  const record=latestFor(records,'symbol',row.symbol),result=record?latestFor(observations,'recordId',record.id):null;
  row.latestRecord=record?clone(record):null;row.latestTransition=clone(latestFor(transitions,'symbol',row.symbol));
  row.observation=result?clone(result):record?{state:'waiting',reason:'等待原登记后五个交易日完成。',entryDate:record.entryDate,
   exitDate:record.exitDate,priceChange:null,examinedAt:null,note:priceNote}:null;
  row.lastCompletedObservation=clone(observations.findLast(item=>item.symbol===row.symbol&&item.state==='observed')||null);
  row.steps.push({number:6,id:'fiveSessionOutcome',label:'随后五交易日价格观察',state:row.observation?.state||'unknown',passed:null,
   value:row.observation?.state==='observed'?row.observation.priceChange:null,formula:'登记后首个未开盘交易日开盘价至第五交易日收盘价的原价变化；不是成交收益或上涨概率。',
   windowFrom:record?.entryDate||null,windowThrough:record?.exitDate||null,reason:row.observation?.reason||row.registrationReason||'尚无真实本地登记，不能事后补记预测。'});
 }
 return {ledger:next,summary:{version:LOCAL_FOLLOWUP_VERSION,generatedAt:asOf,
  marketGeneratedAt:input.market?.generatedAt??null,codeSourceCommit:input.market?.codeSourceCommit??null,assessment,
  scope:'仅跟踪本地股票池、持仓及进行中的研究；移除后只保留和完成已有观察。',
  note:'每日真实登记后才观察结果；六项证据不改变正式资格、门槛或模型启用状态。',
  counts:{tracked:active.size,ready:rows.filter(row=>row.state==='ok').length,paused:rows.filter(row=>row.state==='paused').length,
   registered,transitionsAdded,observationsAdded,waiting,observed,observationPaused,totalRecords:records.length},rows}};
}
