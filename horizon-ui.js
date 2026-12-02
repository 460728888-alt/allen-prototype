import {candidatePriceLabel} from './candidate-price-review.js';
import {describeCandidate,describePeriod} from './decision-summary.js';
const esc=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const finite=x=>typeof x==='number'&&Number.isFinite(x);
const count=x=>Number.isSafeInteger(x)&&x>=0?String(x):'待核验';
const score=x=>finite(x)&&x>=0&&x<=100?x.toFixed(1).replace(/\.0$/,''):'待评';
const raw=x=>x===null||x===undefined?'缺失，未按0处理':typeof x==='string'?x:typeof x==='object'?JSON.stringify(x):String(x);
const text=x=>typeof x==='string'?x:x&&typeof x==='object'?String(x.text||x.label||''):String(x??'');
const array=x=>Array.isArray(x)?x:typeof x==='string'&&x?[x]:[];
const list=(x,empty,limit=99)=>{const a=array(x).map(text).filter(Boolean).slice(0,limit);return a.length?'<ul>'+a.map(v=>'<li>'+esc(v)+'</li>').join('')+'</ul>':'<p class="horizon-muted">'+esc(empty)+'</p>';};
const phases=['trend','pullback','compression','trigger','follow','paused','invalid','stale','insufficient'];
function options(items,value){return items.map(([id,label])=>'<option value="'+esc(id)+'"'+(String(id)===String(value)?' selected':'')+'>'+esc(label)+'</option>').join('');}
function periodTile(item, view, blocked){
 const active=item.id===view.horizon;
 const result=view.awaitingClose
  ?{action:'等待收盘行情',detail:'待 '+view.awaitingClose+' 日线'}
  :Object.hasOwn(item,'priorityTop')&&!item.priorityTop
  ?{action:'暂缓优先关注',detail:'先复核公告'}
  :describePeriod(item.priorityTop?{...item,top:item.priorityTop}:item,blocked);
 return '<article class="horizon-period'+(active?' is-active':'')+'">'+
  '<button class="horizon-period-switch" id="horizon-period-'+esc(item.id)+'" data-horizon="'+esc(item.id)+'" aria-pressed="'+active+'">'+
  '<span class="period-label"><b>'+esc(item.label)+'</b><small>'+esc(item.window||'')+'</small></span>'+
  '<span class="period-result" data-period-result="'+esc(item.id)+'"><strong>'+esc(result.name||result.action)+'</strong><small>'+
   esc(result.name?result.action:result.detail)+'</small></span></button></article>';
}

const periodEvidence={
 short:'5 日规则正在积累独立验证结果。',
 medium:'历史 20、40、60 日对照尚未显示优势。',
 long:'长周期结果和当时可得的财报仍待补齐。'
};

function leadTrend(stock, drawTrend){
 if(typeof drawTrend!=='function')return '';
 const trend=drawTrend(stock);
 return trend?'<div class="lead-trend">'+trend+'<small>近期收盘走势</small></div>':'';
}

function leadCard(row, view, drawTrend, newsFor){
 const s=row.stock||{},r=row.research||{};
 const conclusion=describeCandidate(row,view.horizon);
 const evidence=text(conclusion.evidence);
 const news=newsFor(s.symbol);
 return '<article class="card horizon-card horizon-lead" data-horizon-card="'+esc(s.symbol)+'">'+
  '<div class="horizon-lead-summary"><div class="lead-state"><span class="lead-label" data-lead-outcome>'+esc(conclusion.action)+'</span></div>'+
  '<h3>'+esc(s.name||s.symbol)+'</h3><div class="lead-quote"><span>'+esc(s.symbol)+'</span><b>'+
  (finite(s.price)?s.price.toFixed(2):'未核验')+'</b><span>上次收盘</span></div>'+
  leadTrend(s,drawTrend)+'<p class="lead-audit" data-candidate-price-audit>'+esc(candidatePriceLabel(s))+'</p></div>'+
  '<div class="horizon-lead-decision"><dl class="lead-conditions">'+
  '<div data-lead-reason><dt>为什么关注</dt><dd>'+esc(conclusion.reason)+
  (evidence?'<small class="lead-proof">'+esc(evidence)+'</small>':'')+
  (news?.status==='watch'?'<small class="lead-proof">有相关公告，见上方最新消息。</small>':'')+'</dd></div>'+
  '<div data-lead-confirmation><dt>接下来等什么</dt><dd>'+esc(conclusion.wait)+'</dd></div>'+
  '<div class="lead-risk" data-lead-invalidation><dt>何时放弃</dt><dd>'+esc(conclusion.stop)+'</dd></div>'+
  '</dl><div class="lead-actions"><button class="primary" data-lead-archive data-horizon-context="'+esc(view.horizon)+'" data-stock="'+
   esc(s.symbol)+'">查看完整判断 ↗</button><button class="lead-score" data-horizon-score="'+esc(s.symbol)+
  '" aria-label="'+esc((s.name||s.symbol)+'的排序依据')+'">看排序依据</button></div></div></article>';
}
function filters(view,disabled){
 const f=view.filters||{};
 return '<fieldset class="horizon-filters"'+(disabled?' disabled':'')+'><legend>筛选当前周期</legend><label>最低研究分<select id="horizonMin">'+options([[70,'70分及以上'],[80,'80分及以上'],[90,'90分及以上'],[0,'全部可评分（含条件未满足）']],f.minimum??70)+'</select></label><label>近期价格阶段<select id="horizonStage">'+options([['all','全部阶段'],['trend','趋势线索'],['pullback','回调线索'],['compression','收窄整理'],['trigger','突破待确认'],['follow','后续验证']],f.stage||'all')+'</select></label><label class="horizon-query-label">名称或代码<input id="horizonQuery" type="search" value="'+esc(f.query||'')+'" placeholder="筛选本周期清单" autocomplete="off"></label><label class="horizon-watch"><input id="horizonWatch" type="checkbox"'+(f.watchOnly?' checked':'')+'>仅我的股票池</label><button type="button" class="horizon-reset" data-horizon-reset>重置筛选</button></fieldset>';
}
function researchCard(row,horizon,newsFor){
 const s=row.stock||{},r=row.research||{},stage=row.stage||{},phase=phases.includes(stage.id)?stage.id:'paused';
 const ready=finite(r.score)&&r.score>=0&&r.score<=100&&!['unavailable','insufficient','stale','failed'].includes(r.state);
 const original=describeCandidate(row,horizon),news=newsFor(s.symbol);
 const conclusion=(news?.status==='review'||news?.hold)?{...original,action:'暂缓优先关注',reason:'交易风险公告待复核。原排序和价量条件可在档案查看。',wait:'先核对公告原文和交易状态。'}:original;
 return '<article class="card horizon-card" data-horizon-card="'+esc(s.symbol)+'"><div class="horizon-card-top"><span class="pill '+phase+'">'+esc(stage.label||'阶段待核验')+'</span><span class="horizon-candidate-label">'+esc(conclusion.action)+'</span></div><div class="horizon-card-heading"><div><h3>'+esc(s.name||s.symbol)+'</h3><small>'+esc(s.symbol)+'</small></div><button class="horizon-score" data-horizon-score="'+esc(s.symbol)+'"'+(ready?'':' disabled')+' aria-label="'+esc((s.name||s.symbol)+'的排序依据')+'"><span>看排序依据</span></button></div><p class="horizon-reason">'+esc(conclusion.reason)+'</p><div class="horizon-support">'+list(r.support,'支持证据尚不足。',2)+'</div><dl class="horizon-conditions"><dt>等什么</dt><dd>'+esc(conclusion.wait)+'</dd><dt>主要疑点</dt><dd>'+esc(array(r.doubt).map(text).filter(Boolean)[0]||'疑点尚未核验，不能视为没有风险。')+'</dd><dt>何时放弃</dt><dd>'+esc(conclusion.stop)+'</dd></dl><div class="horizon-card-bottom"><small>数据截止 '+esc(s.dataThrough||r.windowThrough||'未知')+'<br>参考价格 '+(finite(s.price)?s.price.toFixed(2):'未核验')+'<br><span data-candidate-price-audit>'+esc(candidatePriceLabel(s))+'</span></small><button class="primary" data-stock="'+esc(s.symbol)+'">打开研究档案 ↗</button></div></article>';
}
function emptyPanel(state,message){
 const copy={awaiting_close:['等待收盘行情','完整收盘行情通过核验后，首页会更新。'],unavailable:['无法完成判断','失败、过期或评分文件未通过核验，不能解释成没有机会。'],insufficient:['本周期数据不足，暂不评分','缺失值不按0处理；可以切换其他周期，或核对数据状态。'],empty:['本周期暂无达到研究条件的股票','只针对本次可评范围，可以继续等待，不强行凑推荐。'],filtered_empty:['当前筛选没有匹配','可调整研究分过滤、阶段或重置筛选；这不代表市场没有机会。']};
 const [heading,body]=copy[state]||['名单暂不可读取','列表数据不完整，暂停展示，不填入虚构股票。'];
 return '<section class="horizon-empty" role="status"><h3>'+esc(heading)+'</h3><p>'+esc(message||body)+'</p>'+(message?'<small>'+esc(body)+'</small>':'')+'</section>';
}
export function renderHorizonHome(view,{drawTrend,filterOpen=false,newsFor=()=>null}={}){
 const v={...(view&&typeof view==='object'?view:{}),state:['ready','unavailable','insufficient','empty','filtered_empty'].includes(view?.state)?view.state:'unavailable'};
 const blocked=v.state==='unavailable',disabled=blocked||v.state==='insufficient';
 const overview=Array.isArray(v.overview)?v.overview:[],rows=Array.isArray(v.rows)?v.rows:[],ready=v.state==='ready'&&rows.length>0;
 const lead=ready?(Object.hasOwn(v,'lead')?v.lead:rows[0]):null;
 const rest=ready?rows.filter(row=>row!==lead):[];
 const current=overview.find(item=>item.id===v.horizon);
 const resultCount=Number.isInteger(v.totalMatches)?count(v.shownCount)+'／'+count(v.totalMatches):'待核验';
 return '<section class="horizon-home" id="horizonHome" aria-label="按周期研究机会">'+
  '<div class="horizon-overview" role="group" aria-label="切换研究周期">'+overview.map(item=>periodTile(item,v,blocked)).join('')+'</div>'+
  '<div class="horizon-list-heading"><div><h2>'+esc(v.label||'当前周期')+' · '+(ready?'研究关注':'研究状态')+'</h2>'+
  '<p>'+esc(periodEvidence[v.horizon]||'选一个周期，查看对应证据。')+'</p></div>'+
  (current&&!blocked?'<span>可评分 '+count(current.scored)+'／'+count(current.total)+'</span>':'')+'</div>'+
  '<div id="horizonResults">'+(lead?leadCard(lead,v,drawTrend,newsFor):ready
   ?'<section class="horizon-empty" role="status"><h3>当前暂缓优先关注</h3><p>先复核公告。原研究排序见下方。</p></section>'
   :emptyPanel(v.awaitingClose?'awaiting_close':v.state,v.message))+
  '<details id="advancedHorizon" class="horizon-filter-details"'+(filterOpen?' open':'')+'><summary>调整筛选</summary>'+filters(v,disabled)+'</details>'+
  (rest.length?'<div class="horizon-list-heading secondary-list-heading"><h3>同周期其他股票</h3><span>展示 '+resultCount+'</span></div><div class="horizon-cards">'+rest.map(row=>researchCard(row,v.horizon,newsFor)).join('')+'</div>':'')+
  (ready&&v.hasMore?'<button class="horizon-more" data-horizon-more>显示更多股票</button>':'')+
  '</div><p class="horizon-footnote">研究分用于安排查看顺序。历史检验见「验证与限制」。</p></section>';
}
export function renderScoreDetails({stock={},research={},horizon,label,indexMeta={}}={}){
 const parts=Array.isArray(research.components)?research.components.filter(p=>p&&typeof p==='object'&&!Array.isArray(p)):[];
 const required=Number.isInteger(research.requiredBars)?research.requiredBars:'未提供',available=Number.isInteger(research.availableBars)?research.availableBars:'未提供';
 const source=typeof stock.source==='string'?stock.source:stock.source?.provider;
 const totalValid=research.state==='ok'&&parts.length>0&&parts.length===research.components?.length&&parts.every(p=>finite(p.points)&&finite(p.max)&&p.max>0&&p.points>=0&&p.points<=p.max)&&parts.reduce((s,p)=>s+p.max,0)===100&&parts.reduce((s,p)=>s+p.points,0)===research.score;
 const detailScore=totalValid?research.score:null;
 let html='<div class="horizon-score-details"><div class="eyebrow">EXPLAIN / 可核对的研究评分</div><h2>'+esc(stock.name||stock.symbol||'股票')+' · '+esc(label||horizon||'周期')+'</h2><p class="horizon-score-summary">研究关注分 <b>'+score(detailScore)+'</b>／100</p><p class="warning">这是尚未经策略回测证明的研究分，不是上涨概率、胜率或收益承诺。缺失值不当0；必需数据不足时应暂停评分。</p><dl class="horizon-detail-meta"><dt>股票</dt><dd>'+esc(stock.symbol||'未提供')+'</dd><dt>数据截止</dt><dd>'+esc(stock.dataThrough||indexMeta.priceDataThrough||'未提供')+'</dd><dt>观察窗口</dt><dd>'+esc(research.windowFrom||'未提供')+' 至 '+esc(research.windowThrough||'未提供')+'</dd><dt>完整日线</dt><dd>已取得 '+esc(available)+'／需要 '+esc(required)+' 根</dd><dt>评分版本</dt><dd>'+esc(indexMeta.version||'未提供')+'</dd><dt>发布时刻</dt><dd>'+esc(indexMeta.generatedAt||'未提供')+'</dd><dt>来源标识</dt><dd>'+esc(source||'未提供')+'</dd></dl><div class="horizon-score-table-wrap" role="region" aria-label="评分分项，可横向滚动" tabindex="0"><table class="horizon-score-table"><thead><tr><th>分项</th><th>得分／固定满分</th><th>原始值</th><th>计算依据</th></tr></thead><tbody>'+parts.map(p=>'<tr><th>'+esc(p.label||p.id||'分项')+'</th><td>'+esc(finite(p.points)?String(p.points):'未评分')+'／'+esc(finite(p.max)?String(p.max):'未提供')+'</td><td>'+esc(raw(p.value))+'</td><td>'+esc(p.formula||'公式未提供')+'</td></tr>').join('')+'</tbody></table></div><p class="horizon-muted">阈值使用原始数值判断，展示格式不参与计算。分项满分固定，不因缺失数据重新分配权重。</p><h3>支持证据</h3>'+list(research.support,'支持证据未取得。')+'<h3>疑点与反面证据</h3>'+list(research.doubt,'疑点资料未取得，不能据此认定没有风险。')+'<h3>下一项确认</h3><p>'+esc(research.confirmation||'未取得，暂不据此执行计划。')+'</p><h3>失效与复核</h3><p>'+esc(research.invalidation||'未取得，不能声称已有完整风险计划。')+'</p>';
 if(horizon==='long'||research.reportDate||research.noticeDate||research.observedAt)html+='<h3>财报与资料时点</h3><dl class="horizon-detail-meta"><dt>报告期</dt><dd>'+esc(research.reportDate||'未提供')+'</dd><dt>披露日期</dt><dd>'+esc(research.noticeDate||'未提供')+'</dd><dt>资料观察时刻</dt><dd>'+esc(research.observedAt||'未提供')+'</dd></dl><p class="horizon-muted">单期或有限报告不能等同于多年质量、完整TTM或长期收益验证。</p>';
 return html+'</div>';
}
