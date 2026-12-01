export const HORIZON_SCORE_VERSION='horizon-research-1';
const finite=x=>typeof x==='number'&&Number.isFinite(x),positive=x=>finite(x)&&x>0;
const day=x=>typeof x==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(x)&&Number.isFinite(Date.parse(x+'T00:00:00Z'))&&new Date(x+'T00:00:00Z').toISOString().slice(0,10)===x;
function stamp(x){
 if(typeof x!=='string')return null;const m=/^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,3})?(Z|[+-](\d{2}):(\d{2}))$/.exec(x);
 if(!m||!day(m[1])||+m[2]>23||+m[3]>59||+m[4]>59||m[6]&&(+m[6]>14||+m[7]>59||+m[6]===14&&+m[7]!==0))return null;
 const n=Date.parse(x);return finite(n)?n:null;
}
const chinaDay=ms=>new Date(ms+8*3600000).toISOString().slice(0,10),mean=a=>a.reduce((n,x)=>n+x,0)/a.length;
const ma=(rows,n)=>mean(rows.slice(-n).map(r=>r.close)),minimum=rows=>Math.min(...rows.map(r=>r.low)),maximum=rows=>Math.max(...rows.map(r=>r.high));
const priceDrawdown=rows=>{let peak=rows[0].close,worst=0;for(const r of rows){peak=Math.max(peak,r.close);worst=Math.min(worst,r.close/peak-1)}return worst};
const finiteBar=r=>r&&r.complete===true&&!r.missingSession&&day(r.date)&&['open','high','low','close','volume'].every(k=>positive(r[k]))&&r.high>=Math.max(r.open,r.close,r.low)&&r.low<=Math.min(r.open,r.close,r.high);
const definitions={
 short:[
 ['priorTrend','回调之前的上涨',25,'C[t−20]>C[t−60]，且前置40根后20根均价>前20根均价'],
 ['pullback','随后正常回调',20,'t−19至t−5最低价/前置40根最高价−1介于−30%和−5%'],
 ['volumeDry','末5根量能减少',15,'末5根均量/再往前20根均量≤0.90'],
 ['compression','末5根波动收窄',20,'末5根高低区间/之前20根高低区间≤0.65，且末5根区间/均价≤6%；基准区间为0不认定进一步收窄'],
 ['lowHeld','近期低点守住',10,'末5根最低价≥回调15根最低价×0.995'],
 ['nearBreakout','距统一突破参考合理',10,'统一突破参考/C[t]−1介于−3%和8%；不使用展示取整']],
 medium:[
 ['trend','中期均线结构',30,'C>MA20、C>MA60、MA20>MA60各10分'],
 ['strength','斜率与60日强度',25,'MA60高于20个交易日前的MA60得15分，C[t]/C[t−60]−1>0得10分'],
 ['position','相对MA20的位置',20,'C/MA20−1介于−3%和8%'],
 ['participation','量能连续性',15,'末20根均量/之前20根均量介于0.80和1.80；不是成交金额或流动性保证'],
 ['pathRisk','历史价格回撤程度',10,'120根收盘价格路径最大下探不低于−20%；不是组合回撤或个人止损额度']],
 long:[
 ['trend','长期价格结构',25,'C>MA120且MA120≥MA250'],
 ['slope','长期均线斜率',15,'MA120高于60个交易日前的MA120'],
 ['pathRisk','近期价格回撤程度',10,'120根收盘价格路径最大下探不低于−20%；不是组合回撤'],
 ['profit','当期累计盈利',20,'最新已可取得的YTD财报净利润>0；不按金额跨公司排名'],
 ['revenueGrowth','当期营收同比',15,'最新已可取得的YTD财报营收同比>0；来源单位必须为percent'],
 ['profitGrowth','当期利润同比',15,'最新已可取得的YTD财报净利润同比>0；来源单位必须为percent']]
};
const required={short:61,medium:120,long:251},horizon={short:'5—10个交易日',medium:'20—60个交易日',long:'120—250个交易日'};
const baseDoubt='规则、权重和70分门槛尚未通过收益验证；研究分不是上涨概率、买点或收益承诺。';
function periodBase(id,rows,through){
 const w=rows.slice(-required[id]);
 return {state:'insufficient',score:null,reviewCandidate:null,horizon:horizon[id],requiredBars:required[id],availableBars:w.filter(finiteBar).length,
 windowFrom:day(w[0]?.date)?w[0].date:null,windowThrough:through,reportDate:null,noticeDate:null,observedAt:null,
 components:definitions[id].map(([key,label,max,formula])=>({id:key,label,points:null,max,value:null,formula})),reason:'',support:[],doubt:[baseDoubt],
 confirmation:'先补齐该周期可核验数据，再复核条件。',invalidation:'数据缺失不能判定结构失效；实际进出可能受跳空、涨跌停和停牌影响。'};
}
function fail(p,reason,state='insufficient'){return {...p,state,score:null,reviewCandidate:null,reason,doubt:[reason,baseDoubt]}}
function windowIssue(stock,rows,count,through,time){
 if(rows.length<count)return '需要'+count+'根连续完整日线，当前只有'+rows.length+'根。';
 const w=rows.slice(-count);
 if(!w.every(finiteBar))return '该观察窗口含未完成日线、缺失价格、缺失/零成交量或异常OHLC，不能评分。';
 if(w.some((r,i)=>i>0&&r.date<=w[i-1].date))return '该观察窗口日期重复或未严格递增，不能评分。';
 if(w.at(-1).date!==through)return '历史末日与行情截止日期不一致，不能评分。';
 if(w.some(r=>Date.parse(r.date+'T15:05:00+08:00')>time))return '判断时刻尚未取得该窗口的完整日线，不能评分。';
 const actions=stock.data?.corporateActions;
 if(!Array.isArray(actions)||actions.some(a=>!a||typeof a.type!=='string'||!day(a.date)))return '公司行动资料缺失或格式无效，不能确认该周期量价口径。';
 if(actions.some(a=>['split','splits'].includes(a.type)&&a.date>=w[0].date&&a.date<=through))return '该周期窗口内发生拆合股，成交量口径未经核验，暂停该周期评分。';
 return null;
}
function fill(p,values,points,support,candidate,reason,confirmation,invalidation,doubts=[]){
 const components=p.components.map((c,i)=>({...c,value:values[i],points:points[i]})),score=points.reduce((a,b)=>a+b,0);
 return {...p,state:'ok',score,reviewCandidate:score>=70&&candidate,components,support,reason,confirmation,invalidation,doubt:[...doubts,baseDoubt]};
}
const fmt=x=>positive(x)?x.toFixed(2):'待核验';
function sharedLevels(stock,through){const l=stock.levels;return l?.state==='ok'&&l.dataThrough===through&&positive(l.breakout)&&positive(l.invalidation??l.stop)?{breakout:l.breakout,invalidation:l.invalidation??l.stop}:null}
function shortPeriod(p,stock,rows,through){
 const l=sharedLevels(stock,through);if(!l)return fail(p,'同一截止日期的统一突破价或失效价缺失，短期评分暂停。');
 const w=rows.slice(-61),prior=w.slice(1,41),pullback=w.slice(41,56),last5=w.slice(-5),c=w[60].close;
 const priorRise=w[40].close/w[0].close-1,priorMeans=mean(prior.slice(20).map(r=>r.close))/mean(prior.slice(0,20).map(r=>r.close))-1,trend=priorRise>0&&priorMeans>0;
 const draw=minimum(pullback)/maximum(prior)-1,normal=draw>=-.30&&draw<=-.05;
 const volumeRatio=mean(last5.map(r=>r.volume))/mean(w.slice(-25,-5).map(r=>r.volume));
 const baseRange=maximum(w.slice(-25,-5))-minimum(w.slice(-25,-5)),lastRange=maximum(last5)-minimum(last5);
 const rangeRatio=baseRange>0?lastRange/baseRange:null,width=lastRange/mean(last5.map(r=>r.close));
 const compression=rangeRatio!==null&&rangeRatio<=.65&&width<=.06,hold=minimum(last5)>=minimum(pullback)*.995,gap=l.breakout/c-1,near=gap>=-.03&&gap<=.08;
 const points=[trend?25:0,normal?20:0,volumeRatio<=.9?15:0,compression?20:0,hold?10:0,near?10:0];
 const triggerRatio=w.at(-1).volume/mean(w.slice(-21,-1).map(r=>r.volume)),triggered=c>=l.breakout&&triggerRatio>=1.5,aboveInvalidation=c>l.invalidation;
 const confirmation=(triggered?'本次完整收盘及量能已触及参考，仍需随后1—3个交易日守住同一原突破参考；':'等待完整收盘≥统一突破参考'+fmt(l.breakout)+'且当日量/此前20根均量≥1.5；')+'触及条件仍不是即时买点。';
 const invalidation='有效完整收盘≤原失效参考'+fmt(l.invalidation)+'应结束该原结构假设，不等待放量；保存时应冻结此价，实际退出未必能按参考价成交。';
 const reason=!trend?'前置上涨未满足，不列为短期优先关注。':!normal?'先涨后回调的幅度未满足，不列为短期优先关注。':!aboveInvalidation?'当前收盘已触及结构失效参考，不列为短期优先关注。':'先前上涨与后续回调可核对，按量能、整理和位置决定研究优先级。';
 return fill(p,[{priceRise:priorRise,meanRise:priorMeans,from:w[0].date,meanWindowFrom:prior[0].date,through:prior.at(-1).date},
 {fraction:draw,from:pullback[0].date,through:pullback.at(-1).date},volumeRatio,{rangeRatio,widthFraction:width},hold,gap],points,
 ['回调前40交易日价格变化'+(priorRise*100).toFixed(1)+'%，随后15根回调'+(draw*100).toFixed(1)+'%。','末5根/之前20根均量比'+volumeRatio.toFixed(2)+'，区间比'+(rangeRatio===null?'不可比':rangeRatio.toFixed(2))+'。'],trend&&normal&&aboveInvalidation,reason,confirmation,invalidation,
 [...(!hold?['近期低点仍在走低，支撑尚未守住。']:[]),...(!compression?['末5根尚未进一步收窄，整理条件仍待确认。']:[]),...(volumeRatio>.9?['末5根量能尚未降至原基准的90%以下。']:[]),...(!near?['当前价格偏离统一突破参考，需复核追价或仍未接近条件的风险。']:[])]);
}
function mediumPeriod(p,stock,rows,through){
 const w=rows.slice(-120),c=w.at(-1).close,m20=ma(w,20),m60=ma(w,60),previous60=mean(w.slice(-80,-20).map(r=>r.close));
 const slope=m60/previous60-1,ret60=c/w.at(-61).close-1,position=c/m20-1,volume=mean(w.slice(-20).map(r=>r.volume))/mean(w.slice(-40,-20).map(r=>r.volume)),draw=priceDrawdown(w);
 const points=[10*Number(c>m20)+10*Number(c>m60)+10*Number(m20>m60),15*Number(slope>0)+10*Number(ret60>0),position>=-.03&&position<=.08?20:0,volume>=.8&&volume<=1.8?15:0,draw>=-.20?10:0];
 const l=sharedLevels(stock,through),confirmation='继续复核完整收盘与MA20、MA60及MA60斜率。'+(l?'如研究突破计划，统一短线突破参考为'+fmt(l.breakout)+'，触及后仍需守位核验。':'统一短线突破参考尚未核验，不生成价格触发结论。');
 const invalidation='中期观察条件在完整收盘跌回MA60下方或MA20不再高于MA60时需要复核；保存时须留存当时均线与规则。'+(l?'已保存的短线结构仍按原失效参考'+fmt(l.invalidation)+'单独跟踪。':'')+'这不是保证能执行的止损价。';
 return fill(p,[{close:c,ma20:m20,ma60:m60},{ma60Slope20:slope,return60:ret60},position,volume,draw],points,
 ['收盘'+fmt(c)+'，MA20 '+fmt(m20)+'，MA60 '+fmt(m60)+'。','MA60较20交易日前变化'+(slope*100).toFixed(1)+'%，60日价格变化'+(ret60*100).toFixed(1)+'%。'],c>m60&&m20>m60,c>m60&&m20>m60?'中期均线结构满足基础门槛，仍需结合位置与风险复核。':'中期基础趋势未满足，不列为中期优先关注。',
 confirmation,invalidation,[...(slope<=0?['MA60斜率尚未回升，中期持续性需复核。']:[]),...(position>.08?['价格高出MA20超过8%，存在追价风险。']:[]),...(position<-.03?['价格落在MA20下方超过3%，需复核趋势受损风险。']:[]),...(draw<-.2?['120根历史价格曾下探超过20%，不代表个人可承受额度。']:[]),'价格路径回撤是历史股价变化，不是组合最大回撤。']);
}
export function requiredFinancialPeriod(chinaDate){const y=+chinaDate.slice(0,4),md=chinaDate.slice(5);return md>='10-31'?y+'-09-30':md>='08-31'?y+'-06-30':md>='04-30'?y+'-03-31':(y-1)+'-09-30'}
function latestReport(bundle,symbol,time){
 if(bundle?.symbol&&bundle.symbol!==symbol)return {error:'财报证券代码不匹配。'};
 const list=bundle?.financial?.reports;if(!Array.isArray(list))return {error:'没有可核验的财报列表。'};
 const available=list.filter(r=>{
  if(!r||r.symbol&&r.symbol!==symbol||!day(r.reportDate)||!/^\d{4}-(03-31|06-30|09-30|12-31)$/.test(r.reportDate))return false;
  const observed=stamp(r.observedAt),noticeTime=stamp(r.noticeDate),noticeDay=day(r.noticeDate)?r.noticeDate:noticeTime!==null?chinaDay(noticeTime):null;
  return observed!==null&&observed<=time&&noticeDay&&noticeDay<=chinaDay(observed)&&r.reportDate<=noticeDay&&r.reportDate<=chinaDay(time)
   &&(noticeTime===null||noticeTime<=observed)&&(!r.updateDate||day(r.updateDate)&&r.updateDate<=chinaDay(time));
 }).sort((a,b)=>b.reportDate.localeCompare(a.reportDate)||stamp(b.observedAt)-stamp(a.observedAt));
 if(!available.length)return {error:'没有在判断时刻已取得且披露日期可核验的财报。'};
 const r=available[0],peers=available.filter(x=>x.reportDate===r.reportDate&&x.observedAt===r.observedAt);
 const signature=x=>JSON.stringify([x.periodBasis,x.percentageUnit,x.metrics?.netProfit??null,x.metrics?.revenueGrowth??null,x.metrics?.profitGrowth??null]);
 if(peers.some(x=>signature(x)!==signature(r)))return {error:'同报告期同抓取时刻的财报内容冲突，暂停长期评分。'};
 return {report:r};
}
function longPeriod(p,stock,bundle,rows,time){
 const selected=latestReport(bundle,stock.symbol,time);if(selected.error)return fail(p,selected.error);
 const r=selected.report,result={...p,reportDate:r.reportDate,noticeDate:r.noticeDate,observedAt:r.observedAt},due=requiredFinancialPeriod(chinaDay(time));
 if(r.reportDate<due)return fail(result,'按研究更新规则需至少'+due+'报告；现有报告过期，暂停长期评分。','stale');
 if(r.periodBasis!=='year_to_date'||r.percentageUnit!=='percent')return fail(result,'财报累计口径或同比百分数单位未核验，不能长期评分。');
 const f=r.metrics;if(!f||!['netProfit','revenueGrowth','profitGrowth'].every(k=>finite(f[k])))return fail(result,'最新可用报告的净利润、营收同比或利润同比缺失，不能换用旧报告凑分。');
 const w=rows.slice(-251),c=w.at(-1).close,m120=ma(w,120),m250=ma(w,250),prior120=mean(w.slice(-180,-60).map(x=>x.close)),slope=m120/prior120-1,draw=priceDrawdown(w.slice(-120));
 const points=[c>m120&&m120>=m250?25:0,slope>0?15:0,draw>=-.20?10:0,f.netProfit>0?20:0,f.revenueGrowth>0?15:0,f.profitGrowth>0?15:0],gate=c>m250&&m120>=m250&&f.netProfit>0;
 return fill(result,[{close:c,ma120:m120,ma250:m250},slope,draw,f.netProfit,f.revenueGrowth,f.profitGrowth],points,
 ['MA120 '+fmt(m120)+'，MA250 '+fmt(m250)+'；长期均线斜率'+(slope*100).toFixed(1)+'%。','最新累计报告'+r.reportDate+'：营收同比'+f.revenueGrowth.toFixed(1)+'%，利润同比'+f.profitGrowth.toFixed(1)+'%。'],gate,
 !gate?'长期价格或正盈利基础门槛未满足，不列为长期优先关注。':'长期价格结构与当期盈利证据可核对，仍需补充估值、现金流及负债研究。',
 '持续复核MA120/MA250结构及后续已披露财报；不将20日结构目标价当成一年价格目标。',
 '完整收盘失守已留档的长期价格条件，或后续可用财报显示盈利与增长假设变化时重新研究；保存原条件，后续只追加变化。',
 [...(c<=m120?['当前收盘仍在MA120下方，长期价格结构尚有疑点。']:[]),...(f.revenueGrowth<=0?['当期累计营收同比未增长。']:[]),...(f.profitGrowth<=0?['当期累计利润同比未增长。']:[]),'这是当期累计同比，不代表连续独立季度、TTM或多年稳定盈利。','未纳入估值、债务、自由现金流或行业竞争优势，不能据此认定股票便宜。']);
}
export function buildHorizonResearch(stock,bundle,{asOf}={}){
 const time=stamp(asOf),rows=Array.isArray(stock?.history)?stock.history:[],through=day(stock?.dataThrough)?stock.dataThrough:day(stock?.data?.dataThrough)?stock.data.dataThrough:null;
 const output={version:HORIZON_SCORE_VERSION,kind:'unvalidated_research_score',generatedAt:time!==null?asOf:null,priceDataThrough:through,probability:null,qualified:null,t2Enabled:false,periods:{}};
 for(const id of Object.keys(required))output.periods[id]=periodBase(id,rows,through);
 let issue=null,state='insufficient';
 if(time===null)issue='必须提供有效、显式带时区的asOf判断时刻，不能使用隐式当前时间。';
 else if(!stock||!/^\d{6}\.(SS|SZ)$/.test(stock.symbol||''))issue='该评分只适用于已核验时区口径的A股代码。';
 else if(stock.data?.state==='stale'){issue='行情已过期，暂停推荐关注评分。';state='stale'}
 else if(stock.data?.state!=='ok'||!(stock.data.complete===true||stock.data.lastBarComplete===true))issue='个股没有可判断的完整有效日线。';
 else if(!through||through>chinaDay(time)||Date.parse(through+'T15:05:00+08:00')>time)issue='行情截止日期无效、晚于判断时刻或该日尚未完成收盘。';
 else if(day(stock.data?.expectedThrough)&&through<stock.data.expectedThrough){issue='个股日线落后于应有完整交易日。';state='stale'}
 else if(day(stock.data?.expectedThrough)&&through>stock.data.expectedThrough)issue='个股日线晚于应有完整交易日，暂停评分。';
 if(issue){for(const id of Object.keys(required))output.periods[id]=fail(output.periods[id],issue,state);return output}
 for(const id of Object.keys(required)){const p=output.periods[id],error=windowIssue(stock,rows,required[id],through,time);output.periods[id]=error?fail(p,error):id==='short'?shortPeriod(p,stock,rows,through):id==='medium'?mediumPeriod(p,stock,rows,through):longPeriod(p,stock,bundle,rows,time)}
 return output;
}
