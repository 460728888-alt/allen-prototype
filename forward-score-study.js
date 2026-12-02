import {assertWindow,calendarExpectation,chinaDate} from './lib/data-contract.js';
import {assessData,stockQuality} from './personal-domain.js';
import {selectHorizonView} from './opportunity-index.js';

export const FORWARD_PROTOCOL='forward-score-1';
export const FORWARD_WINDOWS=Object.freeze({short:5,medium:20,long:120});
export const FORWARD_SIDE_COST=0.0015;
const REVIEW_LIMIT=6;
const positive=value=>Number.isFinite(value)&&value>0;
const dateOnly=value=>/^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(Date.parse(value))
 &&new Date(value).toISOString().slice(0,10)===value;
const closeTime=date=>Date.parse(date+'T15:05:00+08:00');
const marketSymbol=value=>/^\d{6}\.(SS|SZ)$/.test(value);
const outcomeKey=item=>[item.date,item.horizon,item.symbol].join('|');

export function emptyForwardStudy(){
 return {schema:1,protocol:FORWARD_PROTOCOL,batches:[],outcomes:[]};
}

function sameDayStamp(stamp,date,now){
 const actual=new Date(stamp);
 return typeof stamp==='string'&&Number.isFinite(actual.getTime())&&chinaDate(actual)===date
  &&actual.getTime()>=closeTime(date)&&actual.getTime()<=now.getTime();
}

function checkDailyBatch(input,now,date){
 const {market,status,calendar}=input,expect=calendarExpectation(calendar,now);
 if(!expect.verified||expect.sessionState!=='completed'||expect.expected!==date)return 'not_closed';
 if(market?.schema!==1||market.dataKind!=='historical_provider_data'||status?.schema!==1
  ||market.dataThrough!==date||status.dataThrough!==date||market.expectedThrough!==date||status.expectedThrough!==date
  ||!sameDayStamp(market.generatedAt,date,now)||!market.codeSourceCommit||market.codeSourceCommit!==status.codeSourceCommit)
  return 'unsafe_batch';
 if(!assessData(status,market,calendar,now).canJudge)return 'unsafe_batch';
 const symbols=market.stocks.map(stock=>stock?.symbol);
 return !calendar.version||symbols.some(symbol=>!marketSymbol(symbol))||new Set(symbols).size!==symbols.length
  ||market.stocks.some(stock=>stock.data?.state==='ok'&&stock.data.calendarVersion!==calendar.version)?'unsafe_batch':null;
}

// The same day's pool yields the same control sample even if the input rows are shuffled.
function controlOrder(date,horizon,symbol){
 let hash=2166136261;
 for(const character of date+'|'+horizon+'|'+symbol)hash=Math.imul(hash^character.charCodeAt(0),16777619);
 return hash>>>0;
}

function freezeBatch(input,date,now){
 const {market,status,opportunities,calendar,longDataCurrent}=input;
 if(status.coverage?.fallback===true)return {reason:'fallback_pool'};
 if(!sameDayStamp(opportunities?.generatedAt,date,now)||opportunities.expectedThrough!==date
  ||Date.parse(opportunities.generatedAt)<Date.parse(market.generatedAt))return {reason:'score_unavailable'};
 const assessment=assessData(status,market,calendar,now);
 const periods=[];
 for(const [horizon,holdSessions] of Object.entries(FORWARD_WINDOWS)){
  const view=selectHorizonView(opportunities,{
   market,assessment,now,horizon,minimum:0,limit:1200,longDataCurrent:longDataCurrent===true
  });
  if(view.state==='unavailable')return {reason:'score_unavailable'};
  const rated=view.rows;
  const candidates=rated.filter(row=>row.research.reviewCandidate&&row.research.score>=70);
  const shortlist=candidates.slice(0,REVIEW_LIMIT);
  const excluded=new Set(shortlist.map(row=>row.stock.symbol));
  const controls=rated.filter(row=>!excluded.has(row.stock.symbol)).map(row=>({
   row,order:controlOrder(date,horizon,row.stock.symbol)
  })).sort((a,b)=>a.order-b.order||a.row.stock.symbol.localeCompare(b.row.stock.symbol))
   .slice(0,shortlist.length).map(item=>item.row);
  const freeze=({stock,research})=>({symbol:stock.symbol,score:research.score,anchorClose:stock.price});
  periods.push({
   horizon,holdSessions,eligible:rated.length,candidateCount:candidates.length,
   selected:shortlist.map(freeze),controls:controls.map(freeze)
  });
 }
 return {batch:{
  date,recordedAt:now.toISOString(),calendarVersion:calendar.version||null,
  marketGeneratedAt:market.generatedAt,opportunityGeneratedAt:opportunities.generatedAt,
  scoreVersion:opportunities.scoreVersion,codeSourceCommit:market.codeSourceCommit,
  sideCost:FORWARD_SIDE_COST,periods
 }};
}

function inspectOutcome(stock,detail,member,batchDate,days,cutoff,marketGeneratedAt){
 const reject=(state,reason)=>({state,reason,netReturn:null});
 if(!detail||detail.symbol!==member.symbol||detail.dataThrough!==cutoff
  ||detail.generatedAt!==marketGeneratedAt||stock?.generatedAt!==detail.generatedAt
  ||!stockQuality(stock,{canJudge:true,expectedThrough:cutoff}).canJudge
  ||detail.data?.state!=='ok'||!Array.isArray(detail.history)||!dateOnly(detail.data?.historyStart)||detail.data.historyStart>batchDate)
  return reject('missing','daily_detail_unavailable');

 const {corporateActions,priceBasis}=detail.data;
 if(priceBasis!=='judgment_day_raw'||!Array.isArray(corporateActions)||corporateActions.some(event=>!dateOnly(event?.date)))
  return reject('unverified_basis','raw_price_basis_unverified');
 if(corporateActions.some(event=>event.date>batchDate&&event.date<=days.at(-1)))
  return reject('corporate_action','event_in_window');

 const rowsByDate=new Map(detail.history.map(row=>[row?.date,row]));
 if(rowsByDate.size!==detail.history.length)return reject('missing','duplicate_daily_bar');
 const rows=[batchDate,...days].map(day=>rowsByDate.get(day));
 if(rows.some(row=>row?.complete!==true))return reject('missing','incomplete_daily_window');
 try{assertWindow(rows,rows.length)}catch{return reject('missing','invalid_daily_window')}
 if(rows.some(row=>!positive(row.scaleFactor)))return reject('unverified_basis','raw_price_basis_unverified');

 // Stored history is scaled to its current judgement day. Undo the supplied factor
 // before checking today-vs-frozen anchor, and before using entry/exit prices.
 const raw=(row,price)=>row[price]/row.scaleFactor;
 const anchor=raw(rows[0],'close');
 const entry=raw(rows[1],'open');
 const exit=raw(rows.at(-1),'close');
 const beforeExit=raw(rows.at(-2),'close');
 if(![anchor,entry,exit,beforeExit].every(positive)||Math.abs(anchor-member.anchorClose)>0.005)
  return reject('unverified_basis','recorded_price_revised');

 // Public bars alone cannot confirm ST status, exact order-book limits or fills.
 // Exclude adverse >=5% boundary moves conservatively rather than assuming a fill.
 if(entry>=anchor*1.05-0.005||exit<=beforeExit*0.95+0.005)
  return reject('unverified_limits','price_limit_or_fill_unverified');
 const netReturn=exit*(1-FORWARD_SIDE_COST)/(entry*(1+FORWARD_SIDE_COST))-1;
 if(!Number.isFinite(netReturn))return reject('unverified_basis','return_unavailable');
 return {state:'scored',reason:null,entryPrice:entry,exitPrice:exit,netReturn};
}

function validateLedger(ledger){
 const memberIsValid=member=>marketSymbol(member?.symbol)&&Number.isInteger(member.score)
  &&member.score>=0&&member.score<=100&&positive(member.anchorClose);
 const periodIsValid=period=>{
  if(!Object.hasOwn(FORWARD_WINDOWS,period?.horizon)||period.holdSessions!==FORWARD_WINDOWS[period.horizon]
   ||!Array.isArray(period.selected)||!Array.isArray(period.controls))return false;
  const members=[...period.selected,...period.controls];
  return members.every(memberIsValid)&&new Set(members.map(member=>member.symbol)).size===members.length
   &&period.selected.length<=REVIEW_LIMIT&&period.controls.length<=period.selected.length;
 };
 if(ledger?.schema!==1||ledger.protocol!==FORWARD_PROTOCOL||!Array.isArray(ledger.batches)||!Array.isArray(ledger.outcomes)
  ||ledger.batches.some((batch,i)=>!dateOnly(batch?.date)||(i>0&&batch.date<=ledger.batches[i-1].date)
   ||!Array.isArray(batch.periods)||batch.periods.length!==3||!batch.periods.every(periodIsValid)
   ||new Set(batch.periods.map(period=>period.horizon)).size!==3)
  ||new Set(ledger.outcomes.map(outcomeKey)).size!==ledger.outcomes.length)throw Error('前瞻验证记录格式或编号失效');
}

export function advanceForwardStudy(ledger,input){
 validateLedger(ledger);
 const now=new Date(input.asOf);
 if(!Number.isFinite(now.getTime())||input.asOf==null)throw Error('前瞻验证需要明确的实际执行时间');
 const date=chinaDate(now);
 const unavailable=checkDailyBatch(input,now,date);
 if(unavailable)return {ledger,registration:{state:'skipped',reason:unavailable,date},resolution:{appended:0,waiting:null}};

 const {market,calendar,details={}}=input;
 const last=ledger.batches.at(-1);
 if(last?.date>date)return {ledger,registration:{state:'skipped',reason:'past_batch',date},resolution:{appended:0,waiting:null}};
 const registration=last?.date===date?{reason:'already_registered'}:freezeBatch(input,date,now);
 const batches=registration.batch?[...ledger.batches,registration.batch]:ledger.batches;

 const priorOutcomes=new Set(ledger.outcomes.map(outcomeKey));
 const currentStocks=new Map(market.stocks.map(stock=>[stock.symbol,stock]));
 const newOutcomes=[];
 let waiting=0;
 for(const batch of batches){
  const first=calendar.sessions.indexOf(batch.date)+1;
  for(const period of batch.periods){
   const days=first?calendar.sessions.slice(first,first+period.holdSessions):[];
   for(const [group,members] of [['selected',period.selected],['control',period.controls]]){
    for(const member of members){
     const key=outcomeKey({date:batch.date,horizon:period.horizon,symbol:member.symbol});
     if(priorOutcomes.has(key))continue;
     if(days.length!==period.holdSessions||days.at(-1)>date){waiting++;continue}
     const result=inspectOutcome(currentStocks.get(member.symbol),details[member.symbol],
      member,batch.date,days,date,market.generatedAt);
     newOutcomes.push({date:batch.date,horizon:period.horizon,symbol:member.symbol,group,examinedAt:now.toISOString(),
      entryDate:days[0],exitDate:days.at(-1),dataThrough:date,...result});
     priorOutcomes.add(key);
    }
   }
  }
 }
 const outcomes=newOutcomes.length?[...ledger.outcomes,...newOutcomes]:ledger.outcomes;
 return {
  ledger:batches===ledger.batches&&outcomes===ledger.outcomes?ledger:{...ledger,batches,outcomes},
  registration:{state:registration.batch?'registered':'skipped',reason:registration.reason||null,date},
  resolution:{appended:newOutcomes.length,waiting}
 };
}
