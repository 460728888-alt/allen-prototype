import { stockQuality, assessData, isCurrentResearchBatch } from '../personal-domain.js';
import { selectHorizonView } from '../opportunity-index.js';
import { calendarExpectation } from '../lib/data-contract.js';
import { reviewPublishedQuotes } from '../source-integrity-review.js';
import { applyCandidatePriceAudit } from '../candidate-price-review.js';

export const VERSION = 'a-share-universe-1';
export const equityCode = value => typeof value === 'string' && /^(?:6\d{5}\.SS|[03]\d{5}\.SZ)$/.test(value);
export const positive = n => typeof n === 'number' && Number.isFinite(n) && n > 0;
const validDate = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && Number.isFinite(Date.parse(s)) && new Date(s).toISOString().slice(0,10) === s;
const allowedPriceSources = new Set(['Yahoo Finance / query1.finance.yahoo.com', 'Yahoo Finance / query2.finance.yahoo.com']);
const evidenceExamples = ['600438.SS','601012.SS','600941.SS','601728.SS','600050.SS'];

export function verifiedBatch({status, market, calendar, opportunities, researchIndex, researchStatus}, now) {
  const review = reviewPublishedQuotes(status, market);
  const checked = applyCandidatePriceAudit(review.status, review.market, opportunities, now);
  const assessment = assessData(checked.status, checked.market, calendar, now);
  const {expected, verified, sessions} = calendarExpectation(calendar, now);
  if (!verified || !assessment.canJudge || !Array.isArray(market.stocks) ||
      market.dataKind !== 'historical_provider_data' || market.dataThrough !== expected ||
      status.expectedThrough !== expected || !Number.isFinite(Date.parse(market.generatedAt)) ||
      Date.parse(market.generatedAt) > now.getTime() || Date.parse(market.generatedAt) < Date.parse(expected + 'T15:05:00+08:00') ||
      !isCurrentResearchBatch(researchStatus,researchIndex) || researchIndex.priceDataThrough !== expected ||
      !Number.isFinite(Date.parse(researchIndex.generatedAt)) || Date.parse(researchIndex.generatedAt) > now.getTime() ||
      opportunities?.researchGeneratedAt !== researchIndex.generatedAt) throw Error('星图价格、交易日历或公司资料批次无法核验');
  const short = selectHorizonView(opportunities,{
    market:checked.market, assessment, now, horizon:'short', minimum:0, limit:1200
  });
  if (!['ready','empty'].includes(short.state) || Date.parse(opportunities.generatedAt) < Date.parse(market.generatedAt))
    throw Error('星图短线研究批次未核验');
  const symbols = new Set();
  for (const stock of checked.market.stocks) {
    if (!equityCode(stock?.symbol) || symbols.has(stock.symbol)) throw Error('原股票池代码缺失或重复');
    symbols.add(stock.symbol);
  }
  return {assessment, stocks:checked.market.stocks, dates:sessions.slice(-260), short:new Map(short.rows.map(r => [r.stock.symbol,r]))};
}

export function eligibleStock(s, assessment, marketAt) {
  return equityCode(s?.symbol) && stockQuality(s,assessment).canJudge && s.dataThrough === assessment.expectedThrough &&
    s.generatedAt === marketAt && s.currency === 'CNY' && positive(s.price) && s.data.priceBasis === 'judgment_day_raw' &&
    allowedPriceSources.has(s.source?.provider) && s.data?.sourceIntegrity?.state !== 'quarantined' && s.priceAudit?.state !== 'mismatch';
}

export function industryEvidence(stock, entry, bundle, asOf) {
  const c=bundle?.company;
  if (entry?.path !== 'data/research/'+stock.symbol+'.json' || bundle?.symbol !== stock.symbol ||
      entry?.bundleId !== bundle?.bundleId || typeof bundle?.bundleId !== 'string' ||
      c?.state !== 'ok' || c.symbol !== stock.symbol || typeof c.industry !== 'string' || !c.industry.trim() ||
      ['--','未知','未分类','-'].includes(c.industry.trim()) || c.industry.length>60 ||
      c.source?.provider !== '东方财富公司资料' || !Number.isFinite(Date.parse(c.observedAt)) ||
      Date.parse(c.observedAt)>asOf.getTime() || asOf.getTime()-Date.parse(c.observedAt)>7*86400000) return null;
  let url;
  try { url = new URL(c.source.url); } catch { return null; }
  const code=(stock.symbol.endsWith('.SS')?'SH':'SZ')+stock.symbol.slice(0,6);
  if (url.protocol!=='https:' || url.host!=='emweb.securities.eastmoney.com' || url.username || url.password ||
      url.pathname !== '/PC_HSF10/CompanySurvey/CompanySurveyAjax' || url.searchParams.get('code')!==code) return null;
  return {industry:c.industry.trim(), source:{provider:c.source.provider,url:url.href,observedAt:c.observedAt}};
}

// Allocate analyst-selected evidence examples, an industry-comparison core, then sector breadth.
// Only sector counts and security identifiers influence the comparison core.
export function chooseSample(candidates, reminderSymbols=[], limit=200) {
  const bySymbol=new Map(candidates.map(x=>[x.stock.symbol,x]));
  if (bySymbol.size!==candidates.length || !Number.isInteger(limit) || limit<=0) throw Error('星图样本参数无效');
  const selected=new Map();
  const anchors=[...evidenceExamples,...[...new Set(reminderSymbols.filter(equityCode))].sort().slice(0,3)];
  for(const symbol of anchors){
    if(bySymbol.has(symbol)&&selected.size<limit)selected.set(symbol,bySymbol.get(symbol));
  }
  const groups=new Map();
  for(const candidate of candidates){
    const key=candidate.sector.industry;
    if(!groups.has(key))groups.set(key,[]);
    groups.get(key).push(candidate);
  }
  const sectors=[...groups.keys()].sort();
  const coreBudget=Math.floor(limit*0.32);
  if(coreBudget>=8){
    const comparisonGroups=sectors.filter(k=>groups.get(k).length>=5)
      .sort((a,b)=>groups.get(b).length-groups.get(a).length||(a<b?-1:1)).slice(0,8);
    let used=0;
    for(const sector of comparisonGroups){
      const peers=[...groups.get(sector)].sort((a,b)=>a.stock.symbol.localeCompare(b.stock.symbol));
      const target=Math.min(8,peers.length,coreBudget-used);
      if(target<5)break;
      let count=peers.filter(item=>selected.has(item.stock.symbol)).length;
      for(const item of peers){
        if(count>=target||selected.size>=limit)break;
        if(!selected.has(item.stock.symbol)){selected.set(item.stock.symbol,item);count++;}
      }
      used+=count;
    }
  }
  // Start the breadth pass with unrepresented industries to maximize coverage.
  const alreadyRepresented=new Set([...selected.values()].map(item=>item.sector.industry));
  const order=[...sectors.filter(k=>!alreadyRepresented.has(k)),...sectors.filter(k=>alreadyRepresented.has(k))];
  const remaining=new Map(order.map(key=>[key,groups.get(key).filter(item=>!selected.has(item.stock.symbol))]));
  for(let i=0;selected.size<limit;i++){
    let added=0;
    for(const sector of order){
      const item=remaining.get(sector)[i];
      if(!item)continue;
      selected.set(item.stock.symbol,item);added++;
      if(selected.size>=limit)break;
    }
    if(!added)break;
  }
  return [...selected.values()];
}

const validBar = r => r?.complete===true && !r.missingSession && ['open','high','low','close','volume','scaleFactor'].every(k=>positive(r[k])) &&
  r.low<=Math.min(r.open,r.close) && r.high>=Math.max(r.open,r.close);
const equalPrice = (a,b) => positive(a)&&positive(b)&&Math.abs(a-b)<0.000001;
export function alignSeries(stock,detail,dates){
  if (!Array.isArray(dates)||!dates.length||!Array.isArray(detail?.history)||detail.symbol!==stock.symbol||
      detail.generatedAt!==stock.generatedAt||detail.dataThrough!==stock.dataThrough||
      detail.source?.provider!==stock.source.provider||detail.data?.priceBasis!=='judgment_day_raw'||
      detail.data?.state!=='ok'||detail.data.complete!==true||!Array.isArray(detail.data.corporateActions))return null;
  const rows=detail.history, actions=detail.data.corporateActions;
  if(rows.some((r,i)=>!validDate(r?.date)||(i>0&&r.date<=rows[i-1].date))||
      rows.at(-1)?.date!==dates.at(-1)||!validBar(rows.at(-1))||rows.at(-1).scaleFactor!==1||
      !equalPrice(rows.at(-1).close,stock.price)||actions.some(e=>!validDate(e?.date)||typeof e.type!=='string'))return null;
  const split=actions.filter(e=>['split','splits'].includes(e.type)&&e.date<=dates.at(-1)).map(e=>e.date).sort().at(-1);
  const byDate=new Map(rows.map(r=>[r.date,r]));
  const close=[],volume=[],rawBars=new Map();
  for(const date of dates){
    const row=byDate.get(date),ok=validBar(row);
    close.push(ok?row.close:null);
    volume.push(ok&&(!split||date>split)?row.volume:null);
    if(ok)rawBars.set(date,Object.fromEntries(['open','high','low','close','volume'].map(k=>[k,k==='volume'?row[k]:row[k]/row.scaleFactor])));
  }
  return {close,volume,rawBars};
}

export function volumeRatio(values, i=values.length-1){
  if(i<20||!positive(values[i]))return null;
  const prev=values.slice(i-20,i);
  if(prev.length!==20||!prev.every(positive))return null;
  return values[i]/(prev.reduce((a,b)=>a+b,0)/20);
}

export function researchMarks(stock,row,ratio){
  const research=row?.research,same=research?.state==='ok'&&research.windowThrough===stock.dataThrough;
  if(!same||!Array.isArray(research.components))return {markers:[],opportunity:false};
  const marker=(id,label)=>({id,label,date:stock.dataThrough});
  const hit=id=>research.components.some(v=>v.id===id&&positive(v.max)&&v.points===v.max);
  const markers=[];
  if(hit('priorTrend'))markers.push(marker('priorTrend','前置上涨'));
  if(hit('priorTrend')&&hit('pullback'))markers.push(marker('pullback','随后正常回调'));
  if(hit('volumeDry'))markers.push(marker('volumeDry','近5日缩量'));
  if(hit('compression'))markers.push(marker('compression','近5日整理收窄'));
  const broke=row.stage?.id==='trigger'&&stock.structure?.stage==='向上突破待确认'&&stock.levels?.state==='ok'&&
    stock.levels.dataThrough===stock.dataThrough&&positive(stock.levels.breakout)&&stock.price>=stock.levels.breakout&&positive(ratio)&&ratio>=1.5;
  if(broke)markers.push(marker('breakout','收盘放量突破'));
  return {markers,opportunity:research.reviewCandidate===true && hit('priorTrend')&&hit('pullback')&&(broke||(hit('volumeDry')&&hit('compression')))};
}
