// Sparse, descriptive research relationships. All returns and outcomes refer to completed sessions.
const MODEL = 'universe-relations-v1';
const TRAIN = 80, TEST = 40, FOLDS = 3;
const HORIZONS = [1, 3, 5];
const finite = value => typeof value === 'number' && Number.isFinite(value);
const positive = value => finite(value) && value > 0;
const symbolOK = value => typeof value === 'string' && /^\d{6}\.(SS|SZ|BJ)$/.test(value);
const dayOK = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
  && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
const instant = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(value)
  ? Date.parse(value) : NaN;
const dayOf = value => new Date(value + 8 * 3_600_000).toISOString().slice(0, 10);
const rounded = value => finite(value) ? Number(value.toFixed(5)) : null;
const method = {
  pairSelection:'按行业及代码预先选邻近同业，再以固定代码散列取一只跨行业样本。抽样范围外的关联未知。',
  adjustment:'用冻结的双因子线性回归剔除样本等权市场、各自行业等权收益。每个交易日两因子均剔除待比较的两只股票；市场至少8只其他成分，行业至少3只。',
  validation:'前80日拟合（至少55日有效），随后40日留出检验，最近三段检验不重叠。汇总只含留出残差。原始相关使用相同检验时段的同步复权日收益。',
  event:'源股票当日原收益为正，且净化收益达到对应训练窗残差标准差的1.5倍。从该日收盘至对方未来1、3、5日收盘观察复权价格；剔除缺口、跨窗和同周期重叠事件。',
  interval:'各周期至少12个事件，每个检验窗口至少2个，三窗上涨频率极差不超过35个百分点才显示历史频率。95% Wilson 区间为近似，未校正多重比较和市场时序依赖。',
  lag:'分别核验两个方向滞后一个交易日的残差相关。三段各至少24对，均为同方向同符号且绝对值≥0.25，并各比反向大≥0.08，才标出描述性先后线索。'
};
const limits = [
  '研究对象和行业取自本期可核对样本。历史收益由本批复权数据回看，早期成分、行业和行情修订可能带来选择偏差。',
  '样本市场因子无法完全代表全A行情。残差相关与领先线索均不证明商业往来、因果传导或可交易收益。',
  '事件统计仅描述历史收盘价格变化，未计入费用、滑点、停牌和涨跌停下的实际成交。不同事件可能受同一市场冲击。',
  '同业边只说明分类相同。概念、供销、竞争记录须有可核对的独立证据；空列表表示尚未收录。'
];

function groupsFor(nodes) {
  const groups = new Map();
  for (const {symbol, industryId} of nodes) {
    if (typeof industryId !== 'string' || !industryId.trim()) continue;
    if (!groups.has(industryId)) groups.set(industryId, []);
    groups.get(industryId).push(symbol);
  }
  return groups;
}

function selectedPairs(nodes, groups) {
  const pairs = new Map();
  function add(a, b) {
    if (a === b) return;
    const pair = a < b ? [a, b] : [b, a];
    pairs.set(pair.join('/'), pair);
  }
  for (const group of groups.values()) {
    for (let i=0; i<group.length; i++) {
      for (let step=1; step<=Math.min(2,group.length-1); step++) add(group[i],group[(i+step)%group.length]);
    }
  }
  for (const row of nodes) {
    let seed = 2166136261;
    for (const char of row.symbol) seed = Math.imul(seed ^ char.charCodeAt(0), 16777619) >>> 0;
    for (let j=0; j<Math.min(nodes.length,4); j++) {
      const other = nodes[(seed+j)%nodes.length];
      if (other.industryId && row.industryId && other.industryId !== row.industryId) {
        add(row.symbol, other.symbol); break;
      }
    }
  }
  return [...pairs.values()].sort((a,b)=>a[0].localeCompare(b[0])||a[1].localeCompare(b[1]));
}

function dateRows(raw, dates) {
  const readings = new Map();
  for (const row of raw || []) {
    if (!dayOK(row?.date)) continue;
    const valid = row.complete !== false && !row.missingSession && positive(row.close);
    if (readings.has(row.date) || !valid) readings.set(row.date, null);
    else readings.set(row.date, row.close);
  }
  return dates.map(date => readings.get(date) ?? null);
}

function totals(length) { return {sum:new Float64Array(length), n:new Uint32Array(length)}; }
function addValue(pool, i, value) { pool.sum[i] += value; pool.n[i]++; }
function peerFactor(total, index, excluded, min) {
  if (!total) return null;
  let sum = total.sum[index], n = total.n[index];
  for (const value of excluded) if (finite(value)) { sum -= value; n--; }
  return n >= min ? sum / n : null;
}
function makePrices(nodes, histories, dates) {
  const market = totals(dates.length), industries = new Map(), stocks = new Map();
  for (const node of nodes) {
    const prices = dateRows(histories[node.symbol],dates);
    const returns = prices.map((price,i) => i>0 && positive(price) && positive(prices[i-1]) ? price/prices[i-1]-1 : null);
    const id = node.industryId;
    if (id && !industries.has(id)) industries.set(id, totals(dates.length));
    for (const [i,value] of returns.entries()) if (finite(value)) {
      addValue(market,i,value);
      if (id) addValue(industries.get(id),i,value);
    }
    stocks.set(node.symbol,{prices,returns,industry:id});
  }
  return {market,industries,stocks};
}

function covariance(a,b) {
  const n=a.length;
  const ma=a.reduce((s,x)=>s+x,0)/n, mb=b.reduce((s,x)=>s+x,0)/n;
  let cov=0, av=0, bv=0;
  for(let i=0;i<n;i++){const x=a[i]-ma,y=b[i]-mb;cov+=x*y;av+=x*x;bv+=y*y;}
  return av>1e-12 && bv>1e-12 ? Math.max(-1,Math.min(1,cov/Math.sqrt(av*bv))) : null;
}
function correlation(values, minimum) {
  return values.length>=minimum ? covariance(values.map(a=>a[0]),values.map(a=>a[1])) : null;
}

// Centered OLS with an intercept. Near-collinear factors and degenerate residuals are unidentifiable.
function fit(rows, key, sector) {
  if(rows.length<55)return null;
  const n=rows.length;
  let m=0,g=0,r=0;
  for(const row of rows){m+=row.market;g+=row[sector];r+=row[key];}
  m/=n;g/=n;r/=n;
  let mm=0,gg=0,mg=0,mr=0,gr=0;
  for(const row of rows){const x=row.market-m,y=row[sector]-g,z=row[key]-r;
    mm+=x*x;gg+=y*y;mg+=x*y;mr+=x*z;gr+=y*z;}
  const determinant=mm*gg-mg*mg;
  if(mm<1e-12||gg<1e-12||determinant<=1e-6*mm*gg)return null;
  const bm=(mr*gg-gr*mg)/determinant, bg=(gr*mm-mr*mg)/determinant;
  const residual=row=>row[key]-r-bm*(row.market-m)-bg*(row[sector]-g);
  const sigma=Math.sqrt(rows.reduce((sum,row)=>sum+residual(row)**2,0)/(n-3));
  return sigma>1e-8 && finite(sigma) ? {residual,sigma} : null;
}

function conditionCounts(){
  return HORIZONS.map(horizon=>({horizon,n:0,up:0,returns:0,folds:[],last:-Infinity}));
}
function countEvents(counts, i, end, prices, shock) {
  if(!shock)return;
  for(const c of counts) {
    if(i<c.last || i+c.horizon>=end || !prices.slice(i,i+c.horizon+1).every(positive))continue;
    const result=prices[i+c.horizon]/prices[i]-1;
    c.n++; if(result>0)c.up++; c.returns+=result; c.last=i+c.horizon;
  }
}
function mergeCounts(total,fold){for(let i=0;i<total.length;i++){const a=total[i],b=fold[i];
  a.n+=b.n;a.up+=b.up;a.returns+=b.returns;a.folds.push({n:b.n,up:b.up});}}
function interval95(up,n){
  const z=1.96, p=up/n, d=1+z*z/n, c=p+z*z/(2*n), h=z*Math.sqrt(p*(1-p)/n+z*z/(4*n*n));
  return [rounded(Math.max(0,(c-h)/d)),rounded(Math.min(1,(c+h)/d))];
}
function finishCounts(counts){
  return counts.map(({horizon,n,up,returns,folds})=>{
    const rates=folds.filter(f=>f.n>=2).map(f=>f.up/f.n);
    const status=n<12||rates.length!==FOLDS?'insufficient':
      Math.max(...rates)-Math.min(...rates)>.35?'unstable':'descriptive';
    const show=status==='descriptive';
    return {horizon,n,up,status,frequency:show?rounded(up/n):null,interval:show?interval95(up,n):null,
      meanReturn:show?rounded(returns/n):null};
  });
}
function lagSummary(folds,from,to) {
  if(folds.length!==FOLDS||folds.some(f=>!finite(f.forward)||!finite(f.reverse)))return {status:'insufficient',label:'有效连续观测不足，先后关系待核验。'};
  for(const [key,other,leader,follower] of [['forward','reverse',from,to],['reverse','forward',to,from]]){
    const sign=Math.sign(folds[0][key]);
    if(folds.every(f=>Math.sign(f[key])===sign&&Math.abs(f[key])>=.25&&Math.abs(f[key])-Math.abs(f[other])>=.08)){
      return {status:'stable',leader,follower,days:1,sign,label:leader+' 的前一日净化收益与 '+follower+' 次日有跨窗'+(sign>0?'同向':'反向')+'线索；仍需后续独立验证。'};
    }
  }
  return {status:'unstable',label:'三个留出窗口未显示稳定的一日领先或滞后。'};
}
function pairStudy(from,to,book,dates){
  const a=book.stocks.get(from),b=book.stocks.get(to),same=a.industry===b.industry;
  const rows=dates.map((date,i)=>{
    const x=a.returns[i],y=b.returns[i];
    if(!finite(x)||!finite(y))return null;
    const market=peerFactor(book.market,i,[x,y],8);
    const sectorX=peerFactor(book.industries.get(a.industry),i,same?[x,y]:[x],3);
    const sectorY=same?sectorX:peerFactor(book.industries.get(b.industry),i,[y],3);
    return {x,y,market,sectorX,sectorY};
  });
  const clean=row=>row&&[row.market,row.sectorX,row.sectorY].every(finite);
  const first=Math.max(1,dates.length-FOLDS*TEST);
  const raw=[],adjusted=[],folds=[],fromTo=conditionCounts(),toFrom=conditionCounts();
  for(let start=first;start<dates.length;start+=TEST){
    const end=Math.min(start+TEST,dates.length);
    const train=rows.slice(Math.max(1,start-TRAIN),start).filter(clean);
    const modelX=fit(train,'x','sectorX'),modelY=fit(train,'y','sectorY');
    const residuals=[],forward=[],reverse=[],ca=conditionCounts(),cb=conditionCounts();
    let previous=null;
    for(let i=start;i<end;i++){
      const row=rows[i];
      if(row)raw.push([row.x,row.y]);
      if(!modelX||!modelY||!clean(row)){previous=null;continue;}
      const x=modelX.residual(row),y=modelY.residual(row);
      residuals.push([x,y]);adjusted.push([x,y]);
      if(previous){forward.push([previous[0],y]);reverse.push([previous[1],x]);}
      previous=[x,y];
      countEvents(ca,i,end,b.prices,x>=1.5*modelX.sigma&&row.x>0);
      countEvents(cb,i,end,a.prices,y>=1.5*modelY.sigma&&row.y>0);
    }
    mergeCounts(fromTo,ca);mergeCounts(toFrom,cb);
    folds.push({from:dates[start],through:dates[end-1],n:residuals.length,
      correlation:rounded(correlation(residuals,24)),forward:rounded(correlation(forward,24)),reverse:rounded(correlation(reverse,24))});
  }
  const rawR=correlation(raw,30);
  if(!finite(rawR))return null;
  const fullFolds=folds.length===FOLDS && folds.every(f=>finite(f.correlation));
  const adjustedR=fullFolds?rounded(correlation(adjusted,72)):null;
  const consistent=finite(adjustedR)&&folds.every(f=>Math.sign(f.correlation)===Math.sign(adjustedR)&&Math.abs(f.correlation)>=.15);
  return {from,to,kind:'coMovement',strength:finite(adjustedR)?Math.abs(adjustedR):null,
    rawCorrelation:rounded(rawR),rawSampleSize:raw.length,adjustedCorrelation:adjustedR,sampleSize:adjusted.length,
    status:!finite(adjustedR)?'insufficient':consistent?'consistent':'unstable',windowStart:dates[first],windowEnd:dates.at(-1),folds,
    lag:lagSummary(folds,from,to),conditional:{fromTo:finishCounts(fromTo),toFrom:finishCounts(toFrom)}};
}

function trustedLink(url) {
  try {
    const link=new URL(url);
    const trusted=['cninfo.com.cn','sse.com.cn','szse.cn','bse.cn','gov.cn'];
    return link.protocol==='https:' && !link.username && !link.password && !link.port &&
      trusted.some(host=>link.hostname===host||link.hostname.endsWith('.'+host));
  } catch { return false; }
}
const publishedTime=value=>dayOK(value)?Date.parse(value+'T23:59:59.999+08:00'):instant(value);
function vettedRelation(row, symbols, asOf) {
  const fact=row?.evidence;
  if(!['concept','supplyChain','competition'].includes(row?.kind) || !symbols.has(row.from) ||
      !symbols.has(row.to) || row.from===row.to || typeof row.id!=='string' || !row.id ||
      typeof row.label!=='string' || !row.label.trim() || !fact || !trustedLink(fact.url) ||
      ![fact.source,fact.title,fact.quote].every(s=>typeof s==='string' && s.trim()))return false;
  const reported=publishedTime(fact.publishedAt),observed=instant(fact.observedAt);
  // A date-only bulletin may already be visible during that same day.
  const reportingDay=dayOK(fact.publishedAt)?fact.publishedAt:finite(reported)?dayOf(reported):null;
  if(!finite(reported)||!finite(observed)||observed>asOf||reportingDay>dayOf(observed)||
      (!dayOK(fact.publishedAt)&&reported>observed))return false;
  return row.kind!=='supplyChain'||row.role==='supplier_to_customer';
}
function cleanBusiness(row) {
  const directed=row.kind==='supplyChain';
  const fact={};
  for(const key of ['source','title','url','publishedAt','observedAt','quote','locator','limitation'])
    if(typeof row.evidence[key]==='string') fact[key]=row.evidence[key];
  return {id:row.id,kind:row.kind,from:row.from,to:row.to,label:row.label,
    directed,role:directed?'supplier_to_customer':null,strength:null,
    ...(dayOK(row.validThrough)?{validThrough:row.validThrough}:{}),evidence:fact};
}

export function buildUniverseRelations({nodes=[],histories={},sessions=[],asOf,dataThrough,marketGeneratedAt,evidence=[]}) {
  const asOfMs=instant(asOf);
  const marketTime=instant(marketGeneratedAt),closeTime=Date.parse(dataThrough+'T15:05:00+08:00');
  if(!dayOK(dataThrough)||!finite(asOfMs)||!finite(marketTime)||!(closeTime<=marketTime&&marketTime<=asOfMs)||!Array.isArray(sessions)||
    sessions.some((d,i)=>!dayOK(d)||(i>0&&sessions[i-1]>=d))||!sessions.includes(dataThrough))
    throw Error('关系库的时间或交易日序列未核验');
  const dates=sessions.filter(d=>d<=dataThrough).slice(-251);
  const symbols=new Set();
  for(const node of nodes){
    if(!symbolOK(node?.symbol)||symbols.has(node.symbol))throw Error('关系库证券标识缺失或重复');
    symbols.add(node.symbol);
  }
  const sorted=[...nodes].sort((a,b)=>a.symbol.localeCompare(b.symbol));
  const groups=groupsFor(sorted);
  const result={schema:1,version:MODEL,dataThrough,marketGeneratedAt:marketGeneratedAt??null,asOf,
    industry:[...groups].map(([industryId,members])=>({industryId,members})),concept:[],supplyChain:[],
    competition:[],coMovement:[],method:{...method},limits:[...limits],coverage:{}};
  const ids=new Map(),conflicts=new Set();
  for(const row of evidence){
    if(!vettedRelation(row,symbols,asOfMs))continue;
    const clean=cleanBusiness(row),previous=ids.get(row.id);
    if(previous && JSON.stringify(previous)!==JSON.stringify(clean))conflicts.add(row.id);
    else ids.set(row.id,clean);
  }
  for(const [id,edge] of ids)if(!conflicts.has(id))result[edge.kind].push(edge);
  const book=makePrices(sorted,histories,dates),pairs=selectedPairs(sorted,groups);
  for(const [from,to] of pairs){
    const edge=pairStudy(from,to,book,dates);
    if(edge)result.coMovement.push(edge);
  }
  result.coverage={stocks:sorted.length,industries:groups.size,pairsTested:pairs.length,
    rawPairs:result.coMovement.length,adjustedPairs:result.coMovement.filter(x=>finite(x.adjustedCorrelation)).length,
    explicitEdges:result.concept.length+result.supplyChain.length+result.competition.length};
  return result;
}

export function relationsFromSnapshot(snapshot, evidence=[]) {
  const sessions=snapshot.dates,nodes=snapshot.stocks;
  const histories=Object.fromEntries(nodes.map(stock=>[stock.symbol,sessions.map((date,i)=>({
    date,close:stock.series?.close?.[i]??null
  }))]));
  return buildUniverseRelations({nodes,histories,sessions,evidence,dataThrough:snapshot.dataThrough,
    marketGeneratedAt:snapshot.marketGeneratedAt,asOf:snapshot.generatedAt});
}

// Factual relationships keep their original orientation. For correlation event tables,
// fromTo conditions on the source shock, and toFrom conditions on the target shock.
export function relationsForStock(relations,symbol,displayDate) {
  if(relations?.version!==MODEL||!symbolOK(symbol)||!dayOK(displayDate)||displayDate>relations.dataThrough)return [];
  const selected=[],latest=displayDate===relations.dataThrough,cutoff=latest?instant(relations.asOf):Date.parse(displayDate+'T23:59:59.999+08:00');
  for(const kind of ['concept','supplyChain','competition']){
    for(const edge of relations[kind]||[]){
      if((edge.from!==symbol && edge.to!==symbol) || !(instant(edge.evidence?.observedAt)<=cutoff))continue;
      if(!latest && !(publishedTime(edge.evidence?.publishedAt)<=cutoff))continue;
      selected.push(edge);
    }
  }
  if(!latest)return selected;
  const group=(relations.industry||[]).find(g=>g.members.includes(symbol));
  if(group){
    const i=group.members.indexOf(symbol),len=group.members.length;
    const peers=new Set();
    for(let distance=1;distance<len && peers.size<6;distance++){
      for(const pos of [(i+distance)%len,(i-distance+len)%len])if(peers.size<6)peers.add(group.members[pos]);
    }
    for(const peer of peers)selected.push({from:symbol,to:peer,kind:'industry',strength:null,industryId:group.industryId});
  }
  const stats=(relations.coMovement||[]).filter(edge=>edge.from===symbol||edge.to===symbol)
    .sort((a,b)=>(b.strength??-1)-(a.strength??-1)||Math.abs(b.rawCorrelation)-Math.abs(a.rawCorrelation)||
       a.from.localeCompare(b.from)||a.to.localeCompare(b.to));
  return selected.concat(stats);
}
