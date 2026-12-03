import {renderMarketScope} from './market-scope-ui.js';
import {renderReminderEvidence} from './reminder-evidence.js';
import {publicReviewLink,readPublicReviewLink} from './public-review-link.js';
import {structurePriceDiagram,stageDistributionBar} from './research-visuals.js';
import {bindCandleInspector,restoreCandleSelections} from './chart-inspector.js';
import {bindChartViewport,chartViewport,restoreChartViewports} from './chart-viewport.js';
import {aggregateChartCandles} from './chart-periods.js';
import {selectHorizonView,HORIZONS,validPeriod,periodCurrent} from './opportunity-index.js';
import {renderHorizonHome,renderScoreDetails} from './horizon-ui.js';
import {describeCandidate} from './decision-summary.js';
import {createBuyReminderPanel} from './buy-reminder-ui.js';
import {createLiveNews,newsImpact} from './live-news.js';
import {renderLongReview} from './long-training-review.js';
import {renderTrainingReview} from './training-review.js';
import {createPersonalStore} from './personal-store.js';
import {connectPersonalStore,localNewsFetch} from './local-client.js';
import {renderLocalConnection,renderLocalWorkstation} from './local-workstation-ui.js';
import {createStockDetailReader, latestResearchSnapshot} from './archive-state.js';
import {assessData,waitingForClosingData,isCurrentResearchBatch,stockQuality,isObservation,stageOf,explain,selectFocus} from './personal-domain.js';
import {buildReviewQueue} from './research-review.js';
import {buildDataHealth} from './data-health.js';
import {dailySourceReview,reviewPublishedQuotes,reviewQuote} from './source-integrity-review.js';
import {applyCandidatePriceAudit,candidatePriceLabel,carryCandidatePriceAudit} from './candidate-price-review.js';
import {selectResearchView,safeResearchUrl} from './research-domain.js';
import {renderResearchPanel} from './research-ui.js';
import {buildStudyView} from './study-compare.js';
import {renderStudyPanel,renderBenchmarkCard} from './study-panel.js';
import {calculateStockFees} from './stock-fees.js';
import {renderForwardScoreStudy} from './forward-study-ui.js';
const $=s=>document.querySelector(s),esc=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const finite=x=>typeof x==='number'&&Number.isFinite(x),fmt=x=>finite(x)?x.toFixed(2):'未核验',pct=x=>finite(x)?(x*100).toFixed(2)+'%':'未核验',n=x=>Number.isInteger(x)?String(x):'未核验';
const state={page:'home',stock:null,recordId:null,reminderId:null,later:false,detail:null,researchCache:new Map(),researchCurrent:null,researchIndex:null,researchStatus:null,researchLoading:false,researchError:null,market:{stocks:[]},status:null,calendar:null,assessment:null,study:null,studyAudit:null,trainingReview:null,longReview:null,opportunityIndex:null,chartPeriod:'daily',candidateAudit:null,forwardStudy:null,horizon:'short',horizonMinimum:70,horizonStage:'all',horizonWatch:false,horizonQuery:'',horizonLimit:6,horizonDue:null,studyCostBps:30,studyGroup:'legacy_observation',search:'',healthQuery:'',healthReason:'',healthPage:1,tool:'all',epoch:0,selection:0,saved:{watchlist:[],research:[],notes:[],portfolio:[],riskBudget:null},storeError:null};
let local,horizonComposing=false,marketProbeRunning=false,lastMarketProbe=-Infinity,marketReload={key:null,attempts:0,at:-Infinity},localSyncRunning=false,localWriteBusy=false,localLimit=12;
const detailReader=createStockDetailReader(readJSON);
const liveNews=createLiveNews({render:updateLiveNews,fetchImpl:localNewsFetch((url,options)=>fetch(url,options),()=>local?.mode,document.baseURI)});
const buyPanel=createBuyReminderPanel();
const newsClock=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
let renderedNewsEffects='';
const button=(text,attrs='',cls='')=>'<button class="'+cls+'" '+attrs+'>'+esc(text)+'</button>';
const bySymbol=symbol=>state.market.stocks.find(s=>s.symbol===symbol)||null;
const record=()=>state.saved.research.find(r=>r.id===state.recordId)||null;
const norm=s=>s?{...s,dataThrough:s.dataThrough||s.data?.dataThrough||null}:null;
const quality=s=>stockQuality(norm(s),state.assessment);
const title=(k,t,p='')=>'<div class="section-head"><div><div class="eyebrow">'+esc(k)+'</div><h2>'+esc(t)+'</h2></div><small>'+esc(p)+'</small></div>';
const empty=(t,p)=>'<section class="empty"><h3>'+esc(t)+'</h3><p>'+esc(p)+'</p></section>';
const source=s=>typeof s?.source==='string'?s.source:s?.source?.provider||'公开历史日线';
function notice(text,error=false){$('#notice').textContent=text;$('#notice').hidden=false;$('#notice').classList.toggle('error',error)}
function saved(){try{state.saved=local.read();state.storeError=null}catch(error){state.storeError=error.message}}
function renderLocalStatus(){
 const isLocal=local?.mode==='local',bar=$('#localConnection');
 document.querySelectorAll('[data-local-only]').forEach(node=>{node.hidden=!isLocal});
 if(!isLocal||!bar)return;
 const connection=local.connection();
 bar.hidden=false;bar.dataset.connected=String(connection.connected);
 const html=renderLocalConnection(connection);if(bar._localHtml!==html){bar.innerHTML=html;bar._localHtml=html}
 const badge=$('.demo');if(badge)badge.textContent='本地工作站 · 个人记录保存在电脑';
}
function localWorkspace(){return renderLocalWorkstation({connection:local?.connection?.(),personal:state.saved,assessment:state.assessment,marketGeneratedAt:state.market.generatedAt,limit:localLimit})}
function renderKeepingDrafts(){
 const inputs=[...document.querySelectorAll('#app input,#app textarea,#app select')].filter(node=>node.type!=='file').map(node=>({
  id:node.id,name:node.name,form:node.form?.id,value:node.value,checked:node.checked,active:node===document.activeElement,
  start:node.selectionStart,end:node.selectionEnd
 }));
 renderKeepingNote();
 for(const item of inputs){
  const node=item.id?document.getElementById(item.id):[...document.querySelectorAll('#app input,#app textarea,#app select')].find(node=>node.name===item.name&&node.form?.id===item.form);
  if(!node)continue;
  node.value=item.value;if(typeof item.checked==='boolean')node.checked=item.checked;
  if(item.active){node.focus({preventScroll:true});if(typeof item.start==='number')try{node.setSelectionRange(item.start,item.end)}catch{}}
 }
}
async function syncLocalRecords(announce=false){
 if(local?.mode!=='local'||localSyncRunning||localWriteBusy)return;
 localSyncRunning=true;
 try{
  const result=await local.refresh();saved();
  if(announce)renderKeepingDrafts();
  else if(state.page==='local'&&!document.activeElement?.matches('input,textarea,select'))render();
  if(announce)notice('电脑记录已同步，已保留尚未提交的输入。');
  else if(result.changed)notice('电脑记录已有更新；切换页面或点击“同步记录”查看。');
 }catch(error){if(announce)notice(error.message,true)}
 finally{localSyncRunning=false;renderLocalStatus()}
}
async function readJSON(path){const url=new URL(path,document.baseURI);if(url.origin!==location.origin)throw Error('只读取本站已发布文件');const response=await fetch(url,{cache:'no-cache',signal:AbortSignal.timeout(20000)});if(!response.ok)throw Error(path+' HTTP '+response.status);return response.json()}


function researchCoverage(newsOnly=false){
 const status=state.researchStatus,c=status?.coverage;
 if(status?.preservedPrevious===true)return '<p class="muted">本次未取得可替换的公司与公告资料，旧快照仍保留。</p>';
 if(['ok','partial'].includes(status?.state)&&!isCurrentResearchBatch(status,state.researchIndex))
  return '<p class="warning">公司与公告索引和覆盖统计未来自同一批发布，暂停使用当前资料。</p>';
 if(!c)return '<p class="muted">本次公司与公告覆盖统计未取得，不能据此判断没有资料。</p>';
 const company=c.company||{},f=c.financial||{},a=c.announcements||{},groups=new Map();
 for(const v of Array.isArray(status.failures)?status.failures:[]){const key=(v.source||'资料')+' · '+(v.code||'未核验')+' · '+(v.message||'原因未保存');groups.set(key,(groups.get(key)||0)+1)}
 return '<details class="research-coverage"><summary>本批资料覆盖范围与失败原因</summary><p class="muted">生成 '+esc(status.generatedAt||status.fetchedAt||'未知')+'；资料池 '+n(c.poolSize)+' 只，不代表全市场。公司请求优先原网站已有公开样本，属于资料获取顺序，不是机会排名。</p>'+
 (!newsOnly?'<p class="muted">公司：新取得 '+n(company.ok)+' · 7日内缓存 '+n(company.cached)+' · 获取或校验失败 '+n(company.failed)+' · 不足 '+n(company.insufficient)+' · 过期 '+n(company.stale)+' · 未请求 '+n(company.notRequested)+'</p><p class="muted">财报：至少一期 '+n(f.withReports)+' 只 · 未取得 '+n(f.withoutReports)+' 只；读取 '+n(f.returnedPages)+' / 请求 '+n(f.requestedPages)+' 页，每报告期最多16页。</p>':'')+
 (!newsOnly&&c.officialFilings?'<p class="muted">巨潮原文：核对 '+n(c.officialFilings.selectedSymbols)+' 只 · 定位 '+n(c.officialFilings.withMatched)+' 只、'+n(c.officialFilings.states?.matched??0)+' 期 · 查询失败 '+n(c.officialFilings.states?.failed??0)+' 期。限定样本，不等于财报正文已复核。</p>':'')+
 '<p class="muted">公告：'+esc(a.beginDate||'范围未知')+' 至 '+esc(a.endDate||'范围未知')+' · 已读 '+n(a.returnedPages)+' / 来源总页数 '+n(a.totalPages)+'，上限20页；'+esc(a.complete===true?'来源返回范围已读，仍未核验正文。':'范围未完整覆盖，未匹配不代表没有公告。')+'本批列表最多展示60条匹配记录。</p>'+
 [...groups].slice(0,15).map(([text,count])=>'<p class="muted">'+esc(text)+' · '+n(count)+' 条诊断记录</p>').join('')+'</details>';
}

function currentResearch(){
 const b=state.researchCurrent;
 if(!b||state.researchError||!isCurrentResearchBatch(state.researchStatus,state.researchIndex))return null;
 const age=Date.now()-Date.parse(b.fetchedAt);
 return Number.isFinite(age)&&age>=0&&age<=7*86400000?b:null;
}
function researchView(){
 return selectResearchView({record:record(),latest:currentResearch(),later:state.later,now:new Date(),symbol:state.stock});
}
function companyPanel(mode='all'){
 const r=record(),view=researchView(),historical=!!r&&!state.later;
 return renderResearchPanel(view,{symbol:state.stock,loading:!historical&&state.researchLoading,error:historical?null:state.researchError,mode,recordId:r?.id||null})+(historical?'':researchCoverage());
}
function eventRadar(limit=5){
 const index=state.researchIndex,status=state.researchStatus,today=new Date(Date.now()+8*3600000).toISOString().slice(0,10);
 const items=(Array.isArray(index?.eventItems)?index.eventItems:[]).filter(i=>bySymbol(i.symbol)&&typeof i.noticeDate==='string'&&i.noticeDate<=today&&Number.isFinite(Date.parse(i.observedAt))&&Date.parse(i.observedAt)<=Date.now()&&safeResearchUrl(i.url||i.link,i.symbol)).slice(0,limit);
 const age=Date.now()-Date.parse(index?.generatedAt||'');
 const unavailable=!isCurrentResearchBatch(status,index)||!Number.isFinite(age)||age<0||age>7*86400000;
 return '<section class="card event-radar"><div class="eyebrow">INDEPENDENT CHANNEL / ANNOUNCEMENT INDEX</div><h2>公告线索 · 先核验正文</h2><p class="muted">按公告日期展示，不是利好排名。事件不等于价格确认，标题不代替正文。</p>'+
 (unavailable?'<p class="warning">本次公告资料未能完成获取，不能解释为没有公告。行情研究独立保留。</p>':items.length?items.map(i=>{const s=bySymbol(i.symbol);return '<article class="event"><span class="pill">公告待核验</span><h3>'+esc(s?.name||i.symbol)+'</h3><p>'+esc(i.title)+'</p><small>公告日期 '+esc(i.noticeDate)+' · '+esc(i.category||'分类未提供')+'<br>价格阶段独立核查：'+esc(stageOf(s,state.assessment).label)+'</small><div class="row">'+button('连到价格与公司档案','data-stock="'+esc(i.symbol)+'"','link')+'<a href="'+esc(safeResearchUrl(i.url||i.link,i.symbol))+'" target="_blank" rel="noopener noreferrer">核对公告来源 ↗</a></div></article>'}).join(''):'<p class="muted">已读取范围暂未匹配可展示的公告，不表示这些公司没有公告。</p>')+
 '<p class="muted">本批生成 '+esc(index?.generatedAt||'未取得')+'，不是实时公告服务。只覆盖当前公开价格名单及本次有限分页范围；来源和抓取时间见个股资料。公告正文未自动解读。</p>'+button(limit<20?'查看本批公告线索列表':'查看全部研究工具','data-tool="'+(limit<20?'events':'all')+'"','link')+researchCoverage(true)+'</section>';
}
function renderKeepingNote(){
 const draft=$('#noteText')?.value,reminderPosition=buyPanel.capture($('#buyReminders'));
 const rollingOpen=$('#rollingDossierDecision')?.open===true;
 render();
 if(rollingOpen&&$('#rollingDossierDecision'))$('#rollingDossierDecision').open=true;
 buyPanel.restore($('#buyReminders'),reminderPosition);
 if(typeof draft==='string'&&$('#noteText'))$('#noteText').value=draft;
}
async function researchDetail(s){
 const entry=state.researchIndex?.symbols?.[s.symbol];
 if(!entry)throw Error('本次资料未覆盖这只股票；价格研究仍可用。');
 const expected='data/research/'+s.symbol+'.json';
 if(entry.path!==expected||typeof entry.bundleId!=='string')throw Error('资料索引路径或版本未核验。');
 const key=s.symbol+'|'+entry.bundleId;
 if(state.researchCache.has(key))return state.researchCache.get(key);
 const data=await readJSON(expected);
 if(data?.schema!==1||data.symbol!==s.symbol||data.bundleId!==entry.bundleId)throw Error('公司资料与索引版本不一致，暂停混用。');
 const verified=selectResearchView({latest:data,symbol:s.symbol,now:new Date()});
 if(!verified.bundle)throw Error(verified.label||'资料时间或证券代码未核验。');
 state.researchCache.set(key,data);return data;
}

function fetchAudit(s){
 const audit=typeof s?.source==='object'&&s.source?s.source:{},attempts=Array.isArray(audit.attempts)?audit.attempts.filter(a=>a&&typeof a==='object'):[];
 return '<details class="source-audit"><summary>查看本次行情获取过程</summary><p class="muted">备用通道仍来自同一提供方，不是第二份独立证实；只有通过原校验的完整日线才参与判断，不拼接或修正矛盾价格。</p>'+
 (attempts.length?attempts.map((a,i)=>'<div class="event"><b>'+esc((i+1)+' · '+a.host)+'</b> <span class="pill">'+esc(a.state==='ok'?'通过原数据校验':a.state==='stale'?'数据过期':a.state==='insufficient'?'数据不足或异常':'获取失败')+'</span><p>'+esc(a.checkedAt||'获取时间未保存')+' · 截止 '+esc(a.dataThrough||'未取得')+'</p><p>'+esc((Array.isArray(a.reasons)?a.reasons:[]).join('；')||a.message||(a.state==='ok'?'可供结构研究，不代表机会成立。':'原因未保存'))+'</p>'+(a.requested===false?'<small>预算限制，未实际发出请求。</small>':'')+'</div>').join(''):'<p class="muted">此快照未保存逐次获取过程，不事后补造。</p>')+
 (audit.retrySkipped?'<p class="warning">本次预算用尽，未发出后续备用请求。</p>':'')+'</details>';
}
function reviewPanel(limit=4){
 const q=buildReviewQueue(state.saved.research,state.market.stocks,state.assessment),labels={invalidated:'原结构已失效',paused:'暂停复核',price_condition:'价格条件触及·待复核',waiting:'继续等待'};
 return '<section class="card compact review-panel"><div class="eyebrow">MY FOLLOW-UP / REVIEW FIRST</div><h2>我的待复核清单</h2><p class="muted">'+Object.entries(labels).map(([key,label])=>label+' '+n(q.counts[key])).join(' · ')+'</p>'+
 (q.items.length?q.items.slice(0,limit).map(r=>'<article class="event review-item" data-review-group="'+esc(r.group)+'"><span class="pill '+(r.group==='invalidated'?'invalid':r.group==='paused'?'paused':'')+'">'+esc(r.label)+'</span><h3>'+esc(r.name||r.symbol)+'</h3><p>'+esc(r.reason)+'</p><small>原截止 '+esc(r.originalThrough||'未知')+' · 当前 '+esc(r.currentThrough||'未取得')+'<br>原失效参考 '+fmt(r.originalStop)+(finite(r.distancePct)?' · 距参考 '+r.distancePct.toFixed(2)+'%':' · 距离未核验')+'</small><p>'+esc(r.next)+'</p>'+button('复核原判断 ↗','data-research-id="'+esc(r.id)+'"','link')+'</article>').join(''):'<p class="muted">保存个人研究后，会按失效、数据暂停和等待条件整理；不会为了填满清单生成机会。</p>')+
 (q.items.length>limit?'<p class="muted">先显示 '+limit+' / '+q.total+' 条，同股不同研究分别保留。</p>':'')+
 button('查看全部跟踪与备份','data-page="library"','link')+'<p class="muted">风险预算 <b>待设置</b>，不生成个人仓位。距参考只描述结构距离，不能保证成交或退出。</p></section>';
}
function healthRows(){
 const h=buildDataHealth(state.status,state.market.stocks,{query:state.healthQuery,reason:state.healthReason,page:state.healthPage,pageSize:25});
 state.healthPage=h.page;
 return '<p role="status">异常股票 '+n(h.total)+' · 当前筛选 '+n(h.filtered)+' · 第 '+n(h.page)+' / '+n(h.pages)+' 页</p>'+
 (h.rows.length?h.rows.map(r=>'<article class="event health-item"><div class="row"><h3>'+esc(r.name||r.symbol)+'</h3><span class="pill paused">'+esc(({insufficient:'数据不足或异常',stale:'数据过期',request_failed:'请求失败',failed:'获取失败'})[r.state]||'待核验')+'</span></div><p>'+esc(r.symbol)+' · '+esc(r.message||r.code||'未保存具体原因')+'</p>'+
 (r.attempts?.length?'<small>'+r.attempts.filter(a=>a&&typeof a==='object').map(a=>esc(a.host)+'：'+esc(a.state)+(a.message?' · '+esc(a.message):'')).join('<br>')+'</small>':'')+
 (r.canOpen?button('查看原数据与来源 ↗','data-stock="'+esc(r.symbol)+'"','link'):'<small>本次未返回个股文件，不能打开虚构档案。</small>')+'</article>').join(''):empty(h.total?'当前筛选没有匹配记录':'本次未记录逐股票异常','这不代表未覆盖的股票都正常，也不代表没有市场机会。'))+
 '<div class="row">'+button('上一页','data-health-page="'+(h.page-1)+'" '+(h.page<=1?'disabled':''))+button('下一页','data-health-page="'+(h.page+1)+'" '+(h.page>=h.pages?'disabled':''))+'</div>';
}
function sourceReviewCard(){
 const r=dailySourceReview;
 return '<details class="source-review"><summary>查看独立行情对照 · '+esc(r.dataThrough)+'</summary>'+
 '<p>腾讯、东方财富和新浪核对 '+n(r.samples)+' 只股票，每只 20 个完整交易日的开盘、最高、最低和收盘价。抽到的 '+n(r.shenzhenMismatches)+' 只深市股票，原来源当天开盘价均不同，其中 '+n(r.missedByOriginalChecks)+' 只通过了原单股校验。沪市 '+n(r.shanghaiMatches)+' 只对照一致。</p>'+
 '<p>深市全批有 617 只可比，616 只的开盘价精确重复 11 月 27 日，其中 27 只原本通过校验。该批对应的筛选已暂停。<a href="'+esc(r.runUrl)+'" target="_blank" rel="noopener noreferrer">查看真实取数记录 ↗</a></p></details>';
}
function candidateAuditPanel(){
 const a=state.candidateAudit;
 if(!a)return '<p class="muted" id="candidatePriceAudit">当前批次重点候选的第二来源核价待取得。</p>';
 return '<section id="candidatePriceAudit"><h3>重点候选 · 第二来源核价</h3><p>日线截止 '+esc(a.date)+' · 样本 '+n(a.sampled)+' 只 · 一致 '+n(a.match)+' · 不一致 '+n(a.mismatch)+' · 请求失败 '+n(a.request_failed)+' · 格式或身份待核验 '+n(a.unverified)+'</p><p class="muted">每个周期原排名前 6 只，跨周期去重。核对供应商当天的开盘、最高、最低和收盘价，只说明行情是否一致。</p></section>';
}
function healthPanel(){
 if(state.assessment?.batchMismatch)return empty('数据版本不一致',state.assessment.message);
 const h=buildDataHealth(state.status,state.market.stocks),a=state.status?.acquisition||{};
 if(state.healthReason&&!h.groups.some(g=>g.key===state.healthReason)){state.healthReason='';state.healthPage=1}
 return '<section class="card" id="dataHealth"><div class="eyebrow">DATA HEALTH / NO SILENT FAILURE</div><h2>哪些股票暂时不能判断</h2><p class="muted">股票覆盖数与HTTP请求次数分开。数据异常、过期或请求失败不等于没有机会；备用通道成功也不证明策略有效。</p>'+
 '<p>日线HTTP请求 '+n(a.httpRequests)+' · 其中备用请求 '+n(a.secondaryRequests)+' · 备用后通过原校验 '+n(a.recovered)+' 只 · 预算限制未重试 '+n(a.skippedRetries)+' 只</p>'+
 candidateAuditPanel()+sourceReviewCard()+
 '<div class="fields"><label for="healthSearch">查名称、代码或原因<input id="healthSearch" type="search" value="'+esc(state.healthQuery)+'" placeholder="例如：价格关系、成交量或代码"></label><label for="healthReason">按失败原因筛选<select id="healthReason"><option value="">全部原因</option>'+h.groups.map(g=>'<option value="'+esc(g.key)+'" '+(state.healthReason===g.key?'selected':'')+'>'+esc(g.label)+' · '+n(g.count)+'只</option>').join('')+'</select></label></div>'+
 '<div id="healthResults">'+healthRows()+'</div>'+
 '<details><summary>股票池来源与全局获取问题</summary>'+(h.sourceFailures.length?h.sourceFailures.map(f=>'<p>'+esc(f.source||'数据源')+' · '+esc(f.message||f.code||'原因未保存')+'</p>').join(''):'<p class="muted">本次未记录股票池来源问题。</p>')+
 (h.unattributedFailures||[]).map(f=>'<p>'+esc(f.message||f.code||'全局失败原因未保存')+'</p>').join('')+'</details></section>';
}

const scopeReasonsCache=new WeakMap();
function compactFailureReasons(status){
 if(!status||typeof status!=='object')return '';
 if(scopeReasonsCache.has(status))return scopeReasonsCache.get(status);
 const health=buildDataHealth(status,[],{pageSize:1});
 const groups=health.groups.slice(0,3).map(item=>'<li>'+esc(item.label)+' <b>'+item.count+' 只</b></li>').join('');
 const sources=[...health.sourceFailures,...health.unattributedFailures].slice(0,3).map(row=>
  '<p>'+esc(row.source||row.provider||'获取任务')+' · '+esc(row.message||row.reason||row.code||'原因待核验')+'</p>').join('');
 const result=(groups?'<p><b>逐股记录中的主要原因</b></p><ul class="market-scope-reasons">'+groups+'</ul>':'')+sources+
  (health.total?button('查看全部 '+n(health.total)+' 只异常股票','data-tool="health"','link'):'');
 scopeReasonsCache.set(status,result);
 return result;
}
function banner(compact=false){
 const a=state.assessment||{},c=a.coverage||state.status?.coverage||{};
 const scope=renderMarketScope(a,state.status);
 const failures=a.batchMismatch?[]:[...(Array.isArray(state.status?.sourceFailures)?state.status.sourceFailures:[]),
  ...(Array.isArray(state.status?.failures)?state.status.failures:[])];
 const failed=state.status?.state==='failed';
 const batchAlert=scope.batchAlert||(state.status?.integrityReviewed?state.status.message:
  failures.find(f=>f.code==='repeated_open_batch')?.message);
 const quoteAlert=state.candidateAudit?.mismatch?state.status.sourceFailures?.find(f=>f.code==='independent_candidate_ohlc_mismatch')?.message:null;
 const waiting=waitingForClosingData(a),title=waiting?'等待收盘行情':a.title||'数据待核验';
 const through=failed?state.status?.dataThrough:a.batchMismatch?null:a.dataThrough||state.market.dataThrough;
 const previous=failed&&state.market.dataThrough&&(state.market.dataThrough!==through||state.market.generatedAt!==state.status?.generatedAt)?state.market.dataThrough:null;
 const reason=esc(waiting?'等 '+a.expectedThrough+' 的完整收盘行情发布后重新判断。':a.message||state.status?.message||'')+(c.fallback?' 当前为备用样本。':'');
 return '<section class="data-banner'+(compact?' home-data-banner':'')+'" role="status"><div class="data-banner-summary"><div class="row">'+
 '<span class="pill '+esc(a.state)+'">'+esc(title)+'</span><b>'+(failed?(through?'任务标注截止 ':'本次行情截止 '):'数据截止 ')+esc(through||(failed?'未取得':'未核验'))+'</b>'+
 ((!compact||waiting)?'<span>'+(waiting?'等待日期 ':'应有完整日线 ')+esc(a.expectedThrough||'未核验')+'</span>':'')+'</div>'+
 (compact?'<div class="home-data-actions">'+button('数据复核','data-tool="health"','home-health')+button(waiting?'重新读取行情':'刷新数据','data-refresh','home-refresh')+'</div>':'')+'</div>'+
 '<p class="data-banner-coverage">'+scope.summary+(compact?'<span class="live-news-status" id="liveNewsStatus">'+newsStatus(liveNews.view())+'</span>':'')+'</p>'+
 (previous?'<p>上次行情快照 '+esc(previous)+'</p>':'')+
 ((!compact||!a.canJudge||c.fallback)?'<p>'+reason+'</p>':'')+
 (batchAlert?'<p class="warning">'+esc(batchAlert)+'</p>':'')+(quoteAlert?'<p class="warning">'+esc(quoteAlert)+'</p>':'')+
 '<details><summary>查看来源、更新时间和失败原因</summary>'+scope.details+
 '<p>应有完整日线 '+esc(a.expectedThrough||'未核验')+' · 合格候选：未判定</p>'+
 '<p>股票池来源 '+esc(c.poolSource||'未知')+' · 本次尝试 '+esc(state.status?.attemptedAt||'未核验')+
 ' · 行情文件发布 '+esc(state.market.generatedAt||'未取得')+'</p>'+
 (compact?(a.batchMismatch?'':compactFailureReasons(state.status)):failures.slice(0,15).map(f=>'<p>'+esc(f.symbol||f.source||'数据源')+' · '+esc(f.code||'')+' · '+esc(f.message||f.reason||'未返回原因')+'</p>').join(''))+
 '<p>按收盘后发布文件更新。交易日历覆盖至 '+esc(state.calendar?.validThrough||'未核验')+'。</p>'+
 (compact?'':button('查看全部异常股票与获取过程','data-tool="health"','link'))+'</details></section>';
}
function mini(s){const rows=Array.isArray(s.miniHistory)?s.miniHistory:Array.isArray(s.history)?s.history.slice(-20):[];if(rows.some(r=>!r||!finite(r.close)||r.close<=0||r.missingSession))return '<p class="muted">历史含缺口，暂停连线。</p>';const p=rows.map(r=>r.close);if(p.length<2)return '';const lo=Math.min(...p),span=Math.max(...p)-lo||1;return '<svg class="mini-chart" viewBox="0 0 280 36" aria-label="已发布历史收盘示意"><polyline points="'+p.map((v,i)=>(8+i*264/(p.length-1)).toFixed(1)+','+(31-(v-lo)*26/span).toFixed(1)).join(' ')+'"/></svg>'}
function card(s){
 const e=explain(s,state.assessment),stage=stageOf(s,state.assessment),q=quality(s);
 return '<article class="card stock-card"><div class="stock-top"><span class="pill '+esc(stage.id)+'">'+esc(stage.label)+'</span><b class="price">'+fmt(s.price)+'</b></div><h2>'+esc(s.name||s.symbol)+'</h2><span class="stock-code">'+esc(s.symbol)+'</span>'+mini(s)+'<p>'+esc(e.reason)+'</p><dl><dt>还差什么</dt><dd>'+esc(e.confirmation)+'</dd><dt>主要疑点</dt><dd>'+esc(e.doubt)+'</dd><dt>何时放弃</dt><dd>'+esc(e.invalidation)+'</dd></dl><div class="card-bottom"><small>'+esc(s.dataThrough||s.data?.dataThrough||'未知')+' · '+esc(q.label)+'</small>'+button('打开研究档案 ↗','data-stock="'+esc(s.symbol)+'"','primary')+'</div></article>';
}
function searchResults(){if(!state.search.trim())return '';const q=state.search.trim().toLowerCase(),items=state.market.stocks.filter(s=>(s.name+' '+s.symbol+' '+s.code).toLowerCase().includes(q)).slice(0,18);return items.length?items.map(s=>'<button data-stock="'+esc(s.symbol)+'"><b>'+esc(s.name||s.symbol)+'</b><small>'+esc(s.symbol)+' · '+esc(quality(s).label)+'</small></button>').join(''):'<p class="muted">本次已发布股票池未找到；不代表股票不存在。</p>'}
function search(){return '<div class="search"><label for="searchInput">搜索已发布股票</label><input id="searchInput" type="search" placeholder="名称或6位代码" value="'+esc(state.search)+'"><small class="muted">仅本次覆盖范围</small></div><div class="search-results" id="searchResults">'+searchResults()+'</div>'}
function longDataCurrent(){return isCurrentResearchBatch(state.researchStatus,state.researchIndex)&&state.opportunityIndex?.researchGeneratedAt===state.researchIndex.generatedAt}
function horizonView(){
 const feed=liveNews.view();
 return selectHorizonView(state.opportunityIndex,{market:state.market,assessment:state.assessment,now:new Date(),longDataCurrent:longDataCurrent(),horizon:state.horizon,minimum:state.horizonMinimum,stage:state.horizonStage,watchOnly:state.horizonWatch,watchlist:state.saved.watchlist,query:state.horizonQuery,limit:state.horizonLimit,pauseForNews:symbol=>{const hit=newsImpact(feed,symbol);return hit.status==='review'||hit.hold===true}});
}
function newsEffects(view,feed){
 return JSON.stringify([view.overview.map(item=>Object.hasOwn(item,'priorityTop')?(item.priorityTop?.symbol||'paused'):'unchanged'),view.lead?.stock.symbol,
  view.rows.map(row=>{const hit=newsImpact(feed,row.stock.symbol);return [hit.status,hit.hold===true]})]);
}
function horizonMarkup(view,filterOpen=false){
 const feed=liveNews.view();
 renderedNewsEffects=newsEffects(view,feed);
 return renderHorizonHome(view,{drawTrend:mini,filterOpen,newsFor:symbol=>newsImpact(feed,symbol)});
}
function renderHorizonArea(focusId=null){
 horizonComposing=false;
 const old=focusId?$('#'+focusId):null,start=old?.selectionStart,end=old?.selectionEnd,node=$('#horizonHome');
 if(!node){render();return}
 const view=horizonView(),filterOpen=node.querySelector('#advancedHorizon')?.open===true;
 node.outerHTML=horizonMarkup(view,filterOpen);
 replaceNewsHtml($('#liveNewsHome'),homeNewsMarkup(view,liveNews.view()));
 const announcement=$('#horizonAnnouncement');if(announcement)announcement.textContent=horizonAnnouncement(view);
 const next=focusId?$('#'+focusId):null;if(next){next.focus({preventScroll:true});if(next.type==='search'&&typeof start==='number')next.setSelectionRange(start,end)}
}
function currentHorizonResearch(r){
 if(!r)return r;
 const p=r.periods?.long;
 if(p?.state!=='ok')return r;
 const current=longDataCurrent();
 if(current&&periodCurrent(p,'long',new Date()))return r;
 const reason=current?'最新财报期限已变化，旧长期评分暂停，等待新资料。':'长期评分与当前财报批次未核验，暂停显示。';
 return {...r,periods:{...r.periods,long:{...p,state:'stale',score:null,reviewCandidate:null,reason}}};
}
function attachHorizonResearch(){
 const view=selectHorizonView(state.opportunityIndex,{market:state.market,assessment:state.assessment,now:new Date()});
 if(view.state==='unavailable')return;
 const by=new Map(state.opportunityIndex.items.map(x=>[x.symbol,x.research]));
 state.market.stocks=state.market.stocks.map(s=>{
  const r=by.get(s.symbol);if(s.data?.state!=='ok'||!r||!Object.keys(HORIZONS).every(h=>validPeriod(r.periods?.[h],h)||r.periods?.[h]?.state!=='ok'&&r.periods?.[h]?.score===null))return s;
  return {...s,horizonResearch:currentHorizonResearch(r)};
 });
}
function archiveScorePanel(s,savedRecord){
 const r=s?.horizonResearch;if(s.data?.sourceIntegrity?.state==='quarantined')return '<section class="card compact archive-horizon"><h3>三周期研究分</h3><p class="warning">行情源异常，暂停展示评分。</p></section>';
 if(!r||r.version!=='horizon-research-1'||r.kind!=='unvalidated_research_score')return '<section class="card compact archive-horizon"><h3>三周期研究分</h3><p class="muted">'+(savedRecord?'这条原始记录未保存周期评分，不能事后补记。':'当前周期评分尚不可读取。')+'</p></section>';
 return '<section class="card compact archive-horizon"><h3>'+(savedRecord?'该次留档的周期评分':state.assessment?.canJudge?'三周期研究分':'已暂停的历史评分')+'</h3><p class="muted">生成 '+esc(r.generatedAt)+' · '+esc(r.version)+' · 研究排序，不是收益概率。</p><p class="muted">原研究卡仍按统一20日结构规则跟踪；不能把它的目标价当成长期目标，各周期条件需分别复核。</p><div class="row">'+Object.entries(HORIZONS).map(([h,v])=>'<button data-archive-horizon="'+h+'">'+v.label+' '+((savedRecord?validPeriod(r.periods?.[h],h):periodCurrent(r.periods?.[h],h,new Date()))?r.periods[h].score+'／100':'待评')+'</button>').join('')+'</div></section>';
}
function showHorizonScore(symbol,archivedHorizon=null){
 let s,h,isSaved=false;
 if(archivedHorizon){const a=archiveView();s=a.view;h=archivedHorizon;isSaved=!!a.r}
 else {if(!state.assessment?.canJudge){notice('当前行情不可判断，暂停展示当前评分。',true);return}s=bySymbol(symbol);h=state.horizon}
 const research=s?.horizonResearch?.periods?.[h];
 if(!research){notice('本次记录没有可核验的周期评分，未补造分数。',true);return}
 if(s.horizonResearch?.version!=='horizon-research-1'||s.horizonResearch.kind!=='unvalidated_research_score'||!validPeriod(research,h)||!isSaved&&!periodCurrent(research,h,new Date())){notice(research.reason||'本次评分字段或有效期尚未核验，暂停显示分数。',true);return}
 $('#evidenceContent').innerHTML=renderScoreDetails({stock:s,research,horizon:h,label:HORIZONS[h].label,indexMeta:{version:s.horizonResearch.version,generatedAt:s.horizonResearch.generatedAt,priceDataThrough:s.dataThrough}});
 if(!$('#evidenceDialog').open)$('#evidenceDialog').showModal();
}
function horizonAnnouncement(view){
 return view.state==='ready'?view.label+'显示 '+view.shownCount+' 只，符合当前筛选 '+view.totalMatches+' 只。':view.message;
}
function trackingReminder(){
 const q=buildReviewQueue(state.saved.research,state.market.stocks,state.assessment),item=q.items[0];
 if(!item)return '';
 const words={invalidated:'放下这条观察',paused:'等资料补齐',price_condition:'再看成交量和后续收盘',waiting:'等原条件满足'};
 const amount=positivePrice=>finite(positivePrice)&&positivePrice>0?positivePrice.toFixed(2)+' 元':null;
 const breakout=amount(item.originalBreakout),stop=amount(item.originalStop);
 let message=item.reason;
 if(item.group==='price_condition'&&breakout)message='收盘已达到原来的 '+breakout+'。接着看量能和后续收盘能否守住。';
 if(item.group==='waiting'&&breakout&&stop)message='继续等 '+breakout+'的原确认条件。收盘到 '+stop+'或以下，就放下这条观察。';
 return '<aside class="home-reminder" aria-label="我的跟踪提醒"><div><small>我的跟踪</small><strong>'+esc(item.name)+' · '+
  esc(words[item.group]||item.label)+'</strong><p>'+esc(message)+'</p></div>'+
  button('查看这条记录','data-research-id="'+esc(item.id)+'"','link')+'</aside>';
}
function newsTime(value){
 if(typeof value!=='string')return '未核验';
 if(/^\d{4}-\d{2}-\d{2}$/.test(value))return value;
 const t=Date.parse(value);
 return Number.isFinite(t)?newsClock.format(t):'未核验';
}
function newsStatus(feed){
 const states={loading:'正在获取公告',ready:'已更新',partial:'部分覆盖',stale:'公告数据已过期，等待更新',unavailable:'公告暂未获取，风险待核验'};
 const markets=(Array.isArray(feed.coveredMarkets)?feed.coveredMarkets:[]).map(id=>({sse:'沪市',szse:'深市'})[id]).filter(Boolean);
 return '<small>公告动态 · '+esc(states[feed.state]||states.unavailable)+
  (markets.length?' · '+esc(markets.join('、'))+' '+esc(feed.recentCount??0)+' 条':'')+
  (feed.observedAt?' · 最近核查 '+esc(newsTime(feed.observedAt))+'（北京时间）':'')+'</small>';
}
function newsLink(item){
 try{
  const url=new URL(item.url);
  if(url.protocol==='https:'&&!url.username&&!url.password&&!url.port&&/(^|\.)(sse\.com\.cn|szse\.cn|cninfo\.com\.cn)$/.test(url.hostname))return url.href;
 }catch{}
 return null;
}
function newsItem(symbol,hit,changes=[]){
 const item=hit.item;
 if(!item||!['review','watch'].includes(hit.status))return '';
 const name=bySymbol(symbol)?.name||symbol,href=newsLink(item);
 const needsReview=hit.status==='review'||hit.hold===true;
 const action=needsReview?'暂缓优先关注':item.kind==='info'?'有新公告':'公告待复核';
 return '<article class="live-news-item" data-news-impact="'+esc(hit.status)+'">'+
  '<div class="live-news-title"><strong>'+esc(name)+' · '+action+'</strong>'+
  (href?'<a href="'+esc(href)+'" target="_blank" rel="noopener noreferrer">公告来源 ↗</a>':'')+'</div>'+
  '<p>'+esc(item.title)+'</p>'+
  changes.map(change=>'<p class="live-news-priority" data-news-priority="'+esc(change.id)+'">'+esc(change.label)+
   '原先关注 '+esc(name)+(change.priorityTop?'，当前先看 '+esc(change.priorityTop.name||change.priorityTop.symbol):'，当前暂缓优先关注')+'。</p>').join('')+
  '<p>'+esc(hit.hold?'最新公告待核查，继续暂缓原判断。':needsReview?'当前先跳过这只股票。首页已按复核后的优先顺序展示。':item.kind==='info'?'公告供研究参考，继续等待原价量条件。':'先保留原判断，公告影响待核实。')+'</p>'+
  '<small>披露 '+esc(newsTime(item.sourceDate))+' · 发现 '+esc(newsTime(item.observedAt))+'（北京时间）</small>'+
  '</article>';
}
function homeNewsMarkup(view,feed){
 const changes=view.overview.filter(item=>item.top&&Object.hasOwn(item,'priorityTop'));
 const symbols=[...new Set([...changes.map(item=>item.top.symbol),...view.overview.map(item=>item.top?.symbol),
  ...view.rows.map(row=>row.stock.symbol),...state.saved.watchlist,...state.saved.research.map(record=>record.symbol)].filter(Boolean))];
 const hits=symbols.map(symbol=>({symbol,hit:newsImpact(feed,symbol)})).filter(({hit})=>hit.item&&['review','watch'].includes(hit.status));
 const changed=new Set(changes.map(item=>item.top.symbol));
 hits.sort((a,b)=>Number(changed.has(b.symbol))-Number(changed.has(a.symbol))||Number(b.hit.status==='review')-Number(a.hit.status==='review'));
 const itemMarkup=({symbol,hit})=>newsItem(symbol,hit,changes.filter(change=>change.top.symbol===symbol));
 if(!hits.length)return '';
 return '<h2>最新消息 · 判断有变化先看这里</h2>'+itemMarkup(hits[0])+
  (hits.length>1?'<details><summary>看其余 '+(hits.length-1)+' 条关联公告</summary>'+hits.slice(1).map(itemMarkup).join('')+'</details>':'');
}
function replaceNewsHtml(node,html){
 if(node&&!node.contains(document.activeElement)&&node.innerHTML!==html){
  const wasOpen=node.querySelector('details')?.open===true;
  node.innerHTML=html;
  if(wasOpen&&node.querySelector('details'))node.querySelector('details').open=true;
 }
}
function buyReminderInputs(){
 return {feed:state.buyReminderFeed,market:state.market,status:state.status,assessment:state.assessment,
  index:state.opportunityIndex,calendar:state.calendar,news:liveNews.view(),now:new Date(Date.now()),probeError:state.buyProbeError};
}
function reminderContext(){
 return state.page==='dossier'&&!state.recordId&&state.reminderId;
}
function reminderDossierSection(){
 const id=reminderContext();
 if(!id)return '';
 return '<section id="dossierBuyReminder" class="buy-reminders dossier-reminder" tabindex="-1" data-dossier-buy-reminder="'+esc(id)+'">'+
  buyPanel.dossier(buyReminderInputs(),id,state.stock)+'</section>';
}
function updateBuyPanel(){
 const panel=$('#buyReminders');
 if(panel)buyPanel.update(panel,buyReminderInputs());
 const selected=reminderContext(),dossierSlot=$('#dossierBuyReminder');
 if(selected&&dossierSlot){
  const html=buyPanel.dossier(buyReminderInputs(),selected,state.stock);
  if(dossierSlot.innerHTML!==html)dossierSlot.innerHTML=html;
 }
}
function updateLiveNews(){
 const feed=liveNews.view();
 const homePanel=$('#liveNewsHome');
 updateBuyPanel();
 if(homePanel){
  const view=horizonView(),area=$('#horizonHome'),active=document.activeElement;
  replaceNewsHtml(homePanel,homeNewsMarkup(view,feed));
  replaceNewsHtml($('#liveNewsStatus'),newsStatus(feed));
  if(!horizonComposing&&renderedNewsEffects!==newsEffects(view,feed))
   renderHorizonArea(area?.contains(active)?active.id||'horizon-period-'+state.horizon:null);
 }
 const dossierPanel=$('#liveDossierNews');
 if(dossierPanel)replaceNewsHtml(dossierPanel,newsItem(state.stock,newsImpact(feed,state.stock)));
}
const homeShell = '<div class="research-home flagship-home"><div id="homeNotices"></div>'+
 '<div class="home-fold"><section id="homeUniverse" data-home-universe aria-label="A股星图">'+
 '<div class="home-atlas-loading"><h1>A股星图</h1><p role="status">正在核对样本、行情日期和关系来源…</p>'+
 '<a href="./universe.html">打开完整星图 ↗</a></div></section>'+
 '<aside id="homeDecisions" aria-label="今日研究"><p class="muted" role="status">正在读取买前提醒和行情状态…</p></aside>'+
 '</div><div id="homeResearch"></div></div>';
let homeAtlas=null;

function prepareHome() {
 let host=$('#homeUniverse');
 if(host)return host;
 $('#app').innerHTML=homeShell;
 host=$('#homeUniverse');
 const instance={host,dispose:null};
 homeAtlas=instance;
 import('./home-universe.js').then(({mountHomeUniverse})=>{
  if(homeAtlas===instance && host.isConnected)
   instance.dispose=mountHomeUniverse(host);
 }).catch(()=>{
  if(homeAtlas!==instance || !host.isConnected)return;
  host.dataset.state='error';
  const message=host.querySelector('[role="status"]');
  if(message)message.textContent='星图组件暂不可用，仍可使用买前提醒和个股搜索。';
 });
 return host;
}

function leaveHome() {
 const instance=homeAtlas;
 homeAtlas=null;
 instance?.dispose?.();
}

function syncHomeBatch(host) {
 const status=state.status;
 const marketState=state.market.dataKind==='synthetic'?'synthetic':
  !status?'loading':state.assessment?.canJudge && ['ok','partial'].includes(status.state)?status.state:'unverified';
 const marketGeneratedAt=state.market.generatedAt||'', dataThrough=state.market.dataThrough||'';
 const expectedThrough=state.assessment?.expectedThrough||'';
 const changed=host.dataset.homeMarketState!==marketState || host.dataset.marketGeneratedAt!==marketGeneratedAt ||
  host.dataset.dataThrough!==dataThrough || host.dataset.expectedThrough!==expectedThrough;
 if(!changed)return;
 Object.assign(host.dataset,{homeMarketState:marketState,marketGeneratedAt,dataThrough,expectedThrough});
 homeAtlas?.dispose?.refresh?.();
}

function renderHome(notices) {
 const host=prepareHome();
 syncHomeBatch(host);
 $('#homeNotices').innerHTML=notices;
 $('#homeDecisions').innerHTML=buyPanel.markup(buyReminderInputs())+
  '<section class="home-search" aria-label="搜索股票">'+search()+'</section>'+banner(true);
 const view=horizonView();
 $('#homeResearch').innerHTML=trackingReminder()+
  '<p id="horizonAnnouncement" class="home-sr-only" role="status">'+esc(horizonAnnouncement(view))+'</p>'+horizonMarkup(view)+
  '<aside id="liveNewsHome" class="live-news" aria-live="polite">'+homeNewsMarkup(view,liveNews.view())+'</aside>'+
  '<div class="home-followup"><details class="card compact"><summary>查看全部跟踪</summary>'+reviewPanel(4)+
  '</details><details class="card compact"><summary>查看公告线索</summary>'+eventRadar(4)+'</details></div>';
}
function map(){
 const lanes=[
  ['trend','上涨趋势','先核对回调前的上涨趋势。'],
  ['pullback','缩量回调','复核回撤幅度与成交量。'],
  ['compression','收窄整理','复核波动是否收窄、低点是否守住。'],
  ['trigger','突破触发·待确认','核对收盘与量能，再观察能否守位。'],
  ['follow','后续验证','对照当时的条件和后来结果。']
 ];
 const groups=new Map(lanes.map(([id])=>[id,[]]));
 for(const stock of state.market.stocks){
  const stage=stageOf(stock,state.assessment);
  if(quality(stock).canJudge&&(isObservation(stock)||stage.id==='trigger')&&groups.has(stage.id))groups.get(stage.id).push(stock);
 }
 const canJudge=state.assessment?.canJudge===true;
 const visible=[...groups.values()].reduce((total,stocks)=>total+stocks.length,0);
 const ended=state.saved.research.filter(r=>r.status==='invalidated'||r.status==='closed');
 const displayCount=count=>canJudge?count+' 只':'未核验';
 const stageLinks=lanes.map(([id,label])=>'<li><a href="#opportunity-stage-'+id+'"><span>'+esc(label)+'</span><strong>'+displayCount(groups.get(id).length)+'</strong>'+stageDistributionBar(groups.get(id).length,canJudge?visible:null)+'</a></li>').join('');
 const stagePanels=lanes.map(([id,label,hint])=>{
  const stocks=groups.get(id),heading='opportunity-stage-'+id+'-heading';
  return '<section class="opportunity-lane" id="opportunity-stage-'+id+'" aria-labelledby="'+heading+'">'+
   '<div class="opportunity-lane-head"><div><h2 id="'+heading+'">'+esc(label)+'</h2><p>'+esc(hint)+'</p></div><b>'+displayCount(stocks.length)+'</b></div>'+
   (stocks.length?'<div class="opportunity-lane-cards">'+stocks.slice(0,12).map(card).join('')+'</div>':
    '<p class="opportunity-lane-empty">'+(canJudge?'本批可核验范围暂未匹配该阶段。':'数据未能完成判断，暂不统计该阶段。')+'</p>')+
   (stocks.length>12?'<p class="opportunity-lane-empty">先显示 12 / '+stocks.length+' 只。<a href="#searchInput">搜索其他股票</a></p>':'')+'</section>';
 }).join('');
 const records='<section class="card opportunity-map-records"><h2>失效与结束记录</h2>'+
  (ended.length?ended.map(r=>'<div class="list-row"><div><b>'+esc(r.name||r.symbol)+'</b> <span class="pill'+(r.status==='invalidated'?' invalid':'')+'">'+
   (r.status==='invalidated'?'已失效':'已结束')+'</span><p>'+esc(r.id)+' · 原始截止 '+esc(r.dataThrough)+'</p></div>'+
   button('对照原始判断','data-research-id="'+esc(r.id)+'"','link')+'</div>').join(''):
   '<p class="muted">尚无本地结束记录，不代表历史没有失败。</p>')+'</section>';
 return '<section class="opportunity-map" aria-labelledby="opportunity-map-title">'+
  '<div class="opportunity-map-intro"><div><h1 id="opportunity-map-title">机会如何发展</h1><p>先核对当前阶段，再看下一项确认和何时放弃。结构可以等待、倒退、暂停、过期或失效。</p></div>'+
  '<p class="opportunity-map-total"><strong>'+(canJudge?visible+' 只':'待核验')+'</strong><span>价格结构线索</span></p></div>'+
  banner()+'<section class="opportunity-map-overview" aria-labelledby="opportunity-map-stages">'+
  '<div class="opportunity-map-overview-head"><h2 id="opportunity-map-stages">本批阶段分布</h2><div class="opportunity-map-shortcuts"><a href="#searchInput">查找股票</a><a href="#opportunity-map-events">公告线索</a></div></div>'+
  '<p>条长表示该阶段占本批结构线索的比例。点击阶段看个股，阶段可倒退或失效。</p>'+
  '<ul class="opportunity-map-stage-links" aria-label="按当前阶段查看">'+stageLinks+'</ul></section>'+
  '<div class="opportunity-map-body"><div class="opportunity-map-lanes">'+stagePanels+'</div><aside class="opportunity-map-sidebar" aria-label="查找与复核">'+
  '<section class="card opportunity-map-search">'+search()+'</section>'+records+
  '<div id="opportunity-map-events">'+eventRadar(3)+'</div></aside></div></section>';
}
const chartPeriods={daily:'日 K',weekly:'周 K',monthly:'月 K'};
function chart(s){
 if(s.data?.sourceIntegrity?.state==='quarantined')return empty('行情源异常，暂停显示 K 线','原始行情保留。待独立来源核验后再研究该批价格。');
 const history=Array.isArray(s.history)?s.history:Array.isArray(s.miniHistory)?s.miniHistory:[];
 const daily=history.filter(row=>!row?.date||!s.dataThrough||row.date<=s.dataThrough);
 const recent=daily.slice(-60),hasPrice=value=>finite(value)&&value>0;
 if(recent.some(row=>!row||!hasPrice(row.close)||row.missingSession))return empty('图表存在缺失交易日','对应日期的行情待核验，暂停展示连续 K 线。');
 if(recent.length<2)return empty('图表数据不足','等完整日线发布后再看。');
 const conflictingPrices=recent.some(({open,high,low,close})=>
  (hasPrice(high)&&[open,low,close].some(value=>hasPrice(value)&&value>high))||
  (hasPrice(low)&&[open,high,close].some(value=>hasPrice(value)&&value<low)));
 if(conflictingPrices)return empty('日线价格存在冲突，暂停绘制','下方可查看本次行情的获取过程。');

 const period=state.chartPeriod,isDaily=period==='daily';
 const rows=isDaily?daily:aggregateChartCandles(daily,period,state.calendar?.sessions);
 if(!rows.length)return empty('本周期数据不足','可以切换到日 K 查看已发布的交易日。');
 const references=[
  {value:s.levels?.breakout,label:'突破参考',kind:'breakout'},
  {value:s.levels?.invalidation??s.levels?.stop,label:'失效参考',kind:'invalidation'}
 ].filter(row=>hasPrice(row.value));
 const last=daily.length-1;
 const pullbackStart=Math.max(0,daily.length-20);
 let pullback=pullbackStart;
 for(let i=pullbackStart+1;i<=last;i++)if(hasPrice(daily[i].low)&&(!hasPrice(daily[pullback].low)||daily[i].low<daily[pullback].low))pullback=i;
 const markers=isDaily?[
  {index:pullback,key:'pullback',label:'回调低点依据',number:'1'},
  {index:last-1,key:'compression',label:'收窄窗口截至日',number:'2'},
  {index:last,key:'breakout',label:'判断日突破依据',number:'3'}
 ]:[];
 const periodType={daily:'day',weekly:'week',monthly:'month'}[period];
 return chartViewport(rows,{key:s.chartKey+(isDaily?'':':'+period),kind:'daily',period:periodType,references,markers,showAverages:isDaily})+
  (!isDaily?'<small class="chart-period-note">由已发布日线合成。只覆盖部分交易日的周期会标注「未完整」。</small>':'');
}
function expandedStockChart(){
 const modal=$('#stockChartFocus'),chart=$('#dailyKlineSlot [data-stock-chart]');
 if(!modal||!chart||modal.open)return;
 modal.querySelector('.stock-chart-focus-body').replaceChildren(chart);
 $('#stockChartFocusTitle').textContent=($('#researchArchive h1')?.innerText||'个股')+' K 线';
 modal.showModal();
 restoreChartViewports(modal);
}
function archiveView(){
 const r=record(),current=state.detail||bySymbol(state.stock),later=r&&state.later;
 const stored=reviewQuote(norm(r?(later?latestResearchSnapshot(r):r.original):current));
 const view=carryCandidatePriceAudit(bySymbol(stored?.symbol),stored);
 const visible=r&&!later?null:r;
 const a=r&&!later?{...state.assessment,state:'ok',canJudge:view?.data?.state==='ok',expectedThrough:r.dataThrough,dataThrough:r.dataThrough}:state.assessment;
 const paused=view?.data?.sourceIntegrity?.state==='quarantined';
 const evidence=paused?{...view,levels:null,profile:null,structure:null}:view;
 return {r,current,view,later,visible,a,e:evidence?explain(evidence,a,paused?null:visible):null};
}
function dossier(){
 const {r,current,view:s,later,visible,a,e}=archiveView();
 const reminder=reminderDossierSection();
 if(reminder&&!state.stock)return '<section id="researchArchive">'+reminder+'<p>请从买前提醒重新选择记录。</p>'+button('回到买前提醒','data-reminder-home')+'</section>';
 if(!s&&reminder)return '<section id="researchArchive">'+reminder+'<p>本批股票池未覆盖该股，当前行情和滚动研究暂不可用。</p></section>';
 if(!s)return title('DOSSIER / LINK EVIDENCE','先选择一只股票')+search()+empty('尚未选择研究对象','从机会卡或搜索进入研究档案。');

 const stage=stageOf(s,a,visible);
 const l=!r&&s.data?.sourceIntegrity?.state==='quarantined'?{}:r?.original?.levels||s.levels||{};
 const canSave=quality(current).canJudge&&Array.isArray(state.detail?.history)&&state.detail.history.length>=60;
 const auditMismatch=s.priceAudit?.state==='mismatch';
 const through=s.dataThrough?'<time datetime="'+esc(s.dataThrough)+'">'+esc(s.dataThrough)+'</time>':'未核验';
 const quote=stockQuality(s,a).canJudge?'收盘价 '+fmt(s.price)+' 元':'收盘价未核验';
 const ended=visible?.status==='closed';
 const cycle=state.horizon,period=s.horizonResearch?.periods?.[cycle];
 const hasCycle=!r&&stockQuality(s,a).canJudge&&(cycle!=='long'||longDataCurrent())
  &&(cycle!=='short'||stage.id!=='invalid')&&periodCurrent(period,cycle,new Date());
 const scoped=hasCycle?describeCandidate({stock:s,research:period,stage},cycle):null;
 const inactive=ended||(!scoped&&stage.id==='invalid');
 const paused=!scoped&&stage.id==='paused';
 const outcomes={
  paused:['暂停判断',stage.reason],
  invalid:['这条观察已失效',visible?.status==='invalidated'?'档案已记录失效。':'已触及这条观察的失效条件。'],
  trigger:['已触及条件，继续等确认',visible?'收盘价已达到原来的观察价位。':'价格和成交量已达到初步条件。']
 };
 const [outcome,why]=scoped?[scoped.action,scoped.reason]:ended?['这条观察已结束','结果见下方时间记录。']:outcomes[stage.id]||['继续等待',e.reason];
 const confirmation=scoped?scoped.wait:inactive?'这条观察已经停止。':paused?'等可靠的完整日线，再重新判断。':e.confirmation;
 const stop=l.invalidation??l.stop;
 const invalidation=scoped?scoped.stop:paused?'现有资料不足，暂时无法判断是否失效。':inactive?why:e.invalidation;
 const canShowStop=!scoped&&!paused&&!inactive&&finite(stop)&&stop>0;
 const controls=r
  ?'<div class="timebar" aria-label="档案时间">'+button('当时判断','data-time="original" aria-pressed="'+!later+'"')
   +button('后来结果','data-time="later" aria-pressed="'+!!later+'"')+'</div>'
  :button(state.saved.watchlist.includes(s.symbol)?'已在股票池':'加入股票池','data-watch="'+esc(s.symbol)+'"');
 const snapshotText=r?'研究编号 '+esc(r.id)+' · 实际保存时间 '+esc(r.createdAt):'当前发布快照';
 const titleBlock=`<div class="archive-head dossier-head">
  <div>
   <h1>${esc(s.name||s.symbol)} <small class="stock-code">${esc(s.symbol)}</small></h1>
   <p>${snapshotText}${!r && /^\d{6}\.(SS|SZ)$/.test(s.symbol)?' · <a class="dossier-universe-link" href="./universe.html?stock='+encodeURIComponent(s.symbol)+'">在星图查看关系</a>':''}</p>
   <p data-stock-price-audit>${esc(candidatePriceLabel(s))}${auditMismatch?' · '+esc(s.priceAudit.reason):''}</p>
  </div>
  ${controls}
 </div>`;
 const decision=`<section class="dossier-brief" aria-label="个股结论" data-dossier-outcome="${ended?'ended':esc(stage.id)}">
  <article class="dossier-status">
   <h2>${r?(later?'后来结论':'当时结论'):scoped?HORIZONS[cycle].label+'结论':'当前结论'}</h2>
   <p class="dossier-stage">${esc(outcome)}</p>
   <p>${esc(why)}</p>
   <div class="dossier-date-price">
    <strong>${esc(quote)}</strong>
    <p class="dossier-cutoff">数据截止 ${through}</p>
   </div>
  </article>
  <article class="dossier-confirm">
   <h2>等什么确认</h2>
   <p>${esc(confirmation)}</p>
  </article>
  <article class="dossier-invalidate">
   <h2>什么时候失效</h2>
   <p>${canShowStop?'日线收盘价到 <strong>'+fmt(stop)+' 元</strong>或更低，就结束这条观察。':esc(invalidation)}</p>
  </article>
 </section>`;
 const chartKey='daily:'+s.symbol+':'+(r?r.id+':'+(later?'later':'original'):'current');
 const chartContent=chart({...s,levels:l,chartKey});
 const priceChartAvailable=chartContent.includes('data-stock-chart');
 const priceChart=`<article class="card compact dossier-chart">
  <span class="pill ${esc(stage.id)}">${esc(stage.label)}</span>
  <div class="dossier-chart-heading">
   <h2>${reminder?'今日价格与成交量':'价格与成交量'}</h2>
   <div class="chart-periods" role="group" aria-label="K 线周期">${Object.entries(chartPeriods).map(([id,label])=>button(label,'data-daily-period="'+id+'" aria-pressed="'+(state.chartPeriod===id)+'"')).join('')}</div>
   ${button('放大看图','data-expand-chart'+(priceChartAvailable?'':' disabled'))}
  </div>
  <div id="dailyKlineSlot">${chartContent}</div>
  <div class="chartkeys">${button('① 回调依据','data-marker="pullback"')}${button('② 收窄依据','data-marker="compression"')}${button('③ 突破为何待确认','data-marker="breakout"')}</div>
  <small>${reminder?'图中价位和标记按今日滚动窗口计算。':''}来源 ${esc(source(s))} · ${s.data?.priceBasis==='judgment_day_raw'?'历史价格按判断日口径展示':'对应已发布快照'} · 截止 ${esc(s.dataThrough||'待核验')}</small>
  ${fetchAudit(s)}
 </article>`;
 const facts=e.support.map(f=>`<div class="fact"><h3>${esc(f.title)}</h3><p>${esc(f.text)}</p><small>${esc(f.date)} · ${esc(f.formula)}</small></div>`).join('');
 const evidence=`<article class="card compact dossier-evidence">
  <h2>支持证据与疑点</h2>
  <div class="facts">${facts}</div>
  <p class="warning">最重要的疑点：${esc(e.doubt)}</p>
 </article>`;
 const levelRows=[
  ['入场参考',l.entry],['突破参考',l.breakout],['原始失效参考',l.invalidation??l.stop],
  ['止损条件参考',l.stop],['T1结构参考',l.target1],['T1风险收益比',l.rr1],['T2参考（未启用）',l.target2]
 ].map(([label,value])=>`<dt>${label}</dt><dd>${fmt(value)}</dd>`).join('');
 const levels=`<article class="card compact dossier-levels">
  <h2>${reminder?'今日滚动结构价位':scoped&&cycle!=='short'?'短线结构价位':'关键价位'}</h2>
  ${!r && !reminder && quality(s).canJudge && l.state==='ok' && l.dataThrough===s.dataThrough?structurePriceDiagram(s.price,l.breakout,l.invalidation??l.stop):''}
  <dl class="levels">${levelRows}</dl>
  <small>此前20根完整日线不含判断日。T1＋1.5配置不兼容，合格候选未判定，T2未启用；目标价不是收益承诺。</small>
   ${button(r?'另建一条独立研究':reminder?'另存今日滚动研究':'保存原始研究','data-save-research '+(!canSave?'disabled':''),'primary')}
  <small>${canSave?'新机会新编号，旧条件不覆盖。':'当前数据不可判断，暂停新建；旧记录保留。'}</small>
 </article>`;
 const timeline=r&&later&&r.events.length?r.events.map(v=>`<div class="event">
  <time>${esc(v.at||v.createdAt)} · ${esc(v.type)}</time>
  <p>${esc(v.note||v.reason||v.message||'追加了一次真实观察')}</p>
 </div>`).join(''):'';
 const archiveNote=!r?'保存后才创建独立编号，今天看到的历史图不能冒充当时预测。'
  :later?'尚无后来记录，不推断成功或失败。':'只展示最初快照，不混入后来笔记。当前记录状态请在后来结果查看。';
 const researchLog=`<article class="card compact dossier-log">
  <h2>${later?'后来追加的记录与结果':'当时保留的判断'}</h2>
  ${timeline||'<p class="muted">'+archiveNote+'</p>'}
  <form id="noteForm" class="note-form">
   <label for="noteText">追加证据、疑点或投资逻辑</label>
   <textarea id="noteText" maxlength="4000" placeholder="记录来源、日期、支持与反面证据；只保存在此浏览器。"></textarea>
   <button class="primary" data-save-note type="submit">追加笔记</button>
  </form>
 </article>`;
 return `<section id="researchArchive">
  ${titleBlock}
  ${reminder}
  ${r?'':'<aside id="liveDossierNews" class="live-news live-dossier-news" aria-live="polite">'+newsItem(s.symbol,newsImpact(liveNews.view(),s.symbol))+'</aside>'}
  <div class="archive-grid">
   <section class="dossier-chart-column">${priceChart}</section>
   <aside class="dossier-level-column">${levels}</aside>
   <section class="dossier-decision-row">${reminder?'<details id="rollingDossierDecision"><summary>查看今日滚动研究结论</summary>'+decision+'</details>':decision}</section>
   ${evidence}
   <article class="card compact dossier-risk">
    <h3>风险预算：待设置</h3>
    <p class="muted">暂不生成个人仓位建议。止损参考不能保证退出价格；跳空、跌停、停牌、T+1与流动性可能增加损失。</p>
    <p class="muted">当前概率未验证，不显示。价格变化、模拟结果与真实交易收益分别保留。</p>
    ${button('试算卖出情景','data-tool="fees"','link')}
   </article>
   <div class="dossier-details">
    ${archiveScorePanel(s,!!r)}
    ${researchLog}
    ${companyPanel()}
   </div>
   <article class="card dossier-backup">
    <h3>设备留档与备份</h3>
    <p class="muted">${local?.mode==='local'?'个人记录保存在电脑上的统一存储。保存失败会明确提示。':'本地记录只保存在当前浏览器。保存失败会明确提示。'}</p>
    ${button('打开备份与跟踪','data-page="library"','link')}
   </article>
  </div>
 </section>`;
}
function library(){
 if(state.storeError)return empty('本地记录暂不可读',state.storeError+'。原数据未清空，请保留网站数据。');
 return reviewPanel(8)+title(local?.mode==='local'?'MY RESEARCH / COMPUTER STORAGE':'MY RESEARCH / DEVICE ONLY','股票池、研究与计划','风险预算待设置')+'<p class="privacy">'+(local?.mode==='local'?'个人记录保存在这台电脑的统一存储。请在本地工作台检查备份；导入仅合并，不静默覆盖。':'个人记录只保存在此浏览器。换设备、清除浏览器数据或存储故障时不能承诺恢复，请导出备份；导入仅合并，不静默覆盖。')+'</p><div class="row">'+button('导出个人备份','id="exportBackup"','primary')+'<label>合并导入备份 <input id="importBackup" type="file" accept=".json,application/json"></label></div><div class="grid main"><section><article class="card compact"><h2>我的股票池</h2>'+(state.saved.watchlist.length?state.saved.watchlist.map(symbol=>{const s=bySymbol(symbol);return '<div class="list-row"><div><b>'+esc(s?.name||symbol)+'</b><p>'+esc(symbol)+' · '+esc(s?quality(s).label:'不在本次覆盖范围')+'</p></div><div class="row">'+button('研究 ↗','data-stock="'+esc(symbol)+'"','link')+button('移出','data-remove-watch="'+esc(symbol)+'"','link')+'</div></div>'}).join(''):'<p class="muted">从个股档案加入，不填入虚构股票。</p>')+'</article><article class="card compact"><h2>独立研究机会</h2>'+(state.saved.research.length?state.saved.research.slice().reverse().map(r=>'<div class="list-row"><div><b>'+esc(r.name||r.symbol)+'</b> <span class="pill '+(r.status==='invalidated'?'invalid':'')+'">'+esc(r.status==='invalidated'?'已失效':r.status==='closed'?'已结束':'跟踪中')+'</span><p>'+esc(r.id)+'<br>保存 '+esc(r.createdAt)+' · 原始截止 '+esc(r.dataThrough)+'</p></div>'+button('原始与后来 ↗','data-research-id="'+esc(r.id)+'"','link')+'</div>').join(''):'<p class="muted">尚未保存。同一股票可以多次发现，研究编号互不覆盖。</p>')+'</article>'+search()+'</section><aside><article class="card compact"><h2>持仓记录</h2><p class="muted">填写实际成本和股数，不自动下单或建议仓位。</p>'+state.saved.portfolio.map(h=>{const s=bySymbol(h.symbol),p=quality(s).canJudge&&finite(s?.price)?(s.price-h.cost)*h.quantity:null;return '<div class="event"><b>'+esc(h.name||h.symbol)+'</b><p>'+esc(h.symbol)+' · '+n(h.quantity)+' 股 · 成本 '+fmt(h.cost)+'<br>按发布价格估算变化 '+fmt(p)+'，未扣费，不是实际交易收益。</p>'+button('移除记录','data-remove-holding="'+esc(h.symbol)+'"','link')+'</div>'}).join('')+'<form id="holdingForm"><div class="fields"><label>代码<input name="symbol" placeholder="600036.SS" required></label><label>实际股数<input name="quantity" type="number" min="1" step="1" required></label><label>实际成本<input name="cost" type="number" min=".0001" step="any" required></label></div><button type="submit">保存持仓记录</button></form></article><article class="card"><h3>费用与本地简报</h3>'+button('费用计算','data-tool="fees"','link')+' · '+button('生成本地简报','data-tool="brief"','link')+'<p class="muted">原数据库没有被迁移、替换或恢复。本版不声称已导入未提供的旧记录。</p></article></aside></div>';
}
function validation(){
 return '<section class="hero"><div><div class="eyebrow">VALIDATION / FAIR COMPARISON</div><h1>用同条件结果检验上涨机会。</h1><p>补齐已有五日研究的成本、同日对照和季度检验。事后重建不代表当时预测，高正比例不代表稳定赚钱。</p></div><div class="conditions"><p>对标 Zacks Rank 的公开验证方式；市场、周期和成本不同，当前不能声称预测超过它。</p><p>模型与正式策略仍待验证，不生成未经支持的概率。</p></div></section>'+
 renderReminderEvidence(buyReminderInputs())+'<article class="card compact"><h2>原研究的独立复算</h2><p>已取得原冻结文件并核对校验值。6,944 条共同样本和 50,858 条扩展样本的概率误差与原报告一致。现有结果不足以选出稳定领先的模型，最终测试待开展。</p><a href="https://github.com/460728888-alt/allen-prototype/actions/runs/46781107377" target="_blank" rel="noopener noreferrer">查看复算证据 ↗</a></article>'+
 renderForwardScoreStudy(state.forwardStudy)+
 '<article class="card compact" id="horizonEvidence"><h2>短、中、长期实测</h2><p class="muted">2025 年 32 股开发样本，次日开盘入场，按来回 0.30% 的成本情景计算。</p><ul><li><b>短期。</b>5 日四条件比同日对照高 0.47 个百分点。加缩量回踩确认后，信号从 588 减至 100，同日差约 0.01 个百分点。</li><li><b>中期。</b>现行 70 分门槛在 20、40、60 日均落后于同日对照，暂用于研究排序。</li><li><b>长期。</b>120 日价格条件只有 9 条可评，历史当时可得的财报仍待补齐。</li></ul><a href="https://github.com/460728888-alt/allen-prototype/actions/runs/46785381371" target="_blank" rel="noopener noreferrer">查看各周期实测 ↗</a></article>'+
 renderLongReview(state.longReview)+renderTrainingReview(state.trainingReview)+renderStudyPanel(state.study,{costBps:state.studyCostBps,groupId:state.studyGroup,audit:state.studyAudit})+renderBenchmarkCard()+banner();
}
const toolsList=[['health','数据复核','原因、覆盖与备用过程'],['company','公司研究','公开概况与来源'],['financial','财报关键值','报告期与披露可核对'],['industry','行业分析','同业数据待接入'],['events','事件雷达','公告索引·正文待核验'],['trend','趋势与量价','结构研究可用'],['risk','风险分析','条件复核可用'],['intraday','盘中观察','分钟线与历史回放'],['ai','AI研究对话','安全AI服务未接入'],['plans','投资逻辑与计划','本地留档可用'],['portfolio','持仓组合','本地记录可用'],['fees','费用计算与卖出情景','明确股数和费率后可计算'],['brief','研究简报','本地生成可用']];
function brief(){return 'Allen 个人研究简报\n生成 '+new Date().toISOString()+'\n数据截止 '+(state.assessment?.dataThrough||'未知')+'\n数据状态 '+state.assessment?.title+'\n风险预算待设置，不生成仓位建议。\n\n股票池：'+state.saved.watchlist.join('、')+'\n\n独立研究：\n'+state.saved.research.map(r=>(r.name||r.symbol)+' '+r.id+' '+r.status+' 截止'+r.dataThrough).join('\n')+'\n\n笔记：\n'+state.saved.notes.slice(-10).map(x=>x.symbol+' '+x.createdAt+'\n'+x.text).join('\n\n')+'\n仅为本地研究整理；价格变化不等于实际收益。'}

const feeFields=[
 ['buy','买入价（元/股）'],['sell','卖出价（基准，元/股）'],['qty','股数'],
 ['commission','佣金（万分之几）'],['minimum','最低单边佣金（元）'],
 ['stamp','卖出印花税（万分之几）'],['transfer','单边过户费（万分之几）']
];
const feeDraft={};
let feeBaseline=null,feeScenarioPrice='';

function feeScenarioResult(){
 if(!feeScenarioPrice)return '<p class="muted">输入另一个成交价，可比较扣费后的盈亏。</p>';
 const scenario=calculateStockFees({...feeBaseline.inputs,sell:Number(feeScenarioPrice)});
 if(!scenario)return '<p class="warning">请填写可计算且大于 0 的情景卖出价。</p>';
 const difference=scenario.net-feeBaseline.result.net;
 return '<p>情景净盈亏 <b id="feeScenarioNet">'+fmt(scenario.net)+'</b> 元</p>'
  +'<p class="muted">相对基准的盈亏变化 <b id="feeScenarioDifference">'+fmt(difference)+'</b> 元</p>';
}

function feeResults(){
 if(!feeBaseline)return '';
 const {inputs,result}=feeBaseline;
 const breakEven=result.breakEven===null?'给定费率下无有限回本价':'约 '+result.breakEven.toFixed(4)+' 元/股';
 return '<dl class="fee-summary"><div><dt>基准净盈亏</dt><dd id="feeBaseNet">'+fmt(result.net)+' 元</dd></div>'
  +'<div><dt>理论回本卖出价</dt><dd id="feeBreakEven">'+breakEven+'</dd></div>'
  +'<div><dt>基准总费用</dt><dd>'+fmt(result.total)+' 元</dd></div></dl>'
  +'<p class="muted">基准按 '+esc(inputs.sell)+' 元/股成交。双边佣金 '+fmt(result.commission)
  +' 元 · 卖出印花税 '+fmt(result.tax)+' 元 · 双边过户费 '+fmt(result.transfer)+' 元</p>'
  +'<section class="fee-scenario" aria-labelledby="feeScenarioTitle"><h3 id="feeScenarioTitle">如果按另一个价格卖出</h3>'
  +'<p class="muted">沿用同一买入价、股数和费率，输入你想测试的成交价，比如低于原计划的跳空成交价。</p>'
  +'<label for="feeScenarioSell">情景卖出价（元/股）</label><input id="feeScenarioSell" type="number" min="0" step="any" inputmode="decimal" value="'+esc(feeScenarioPrice)+'">'
  +'<div id="feeScenarioResult" aria-live="polite" aria-atomic="true">'+feeScenarioResult()+'</div></section>'
  +'<p class="muted">按给定价格一次买入、一次全部卖出估算。遇到跌停、停牌、T+1 或流动性不足，实际可能无法按输入价格成交。</p>';
}

function feeTool(){
 const fields=feeFields.map(([name,label])=>'<label>'+label+'<input name="'+name+'" type="number" '
  +(name==='qty'?'min="1" step="1" inputmode="numeric" ':'min="0" step="any" inputmode="decimal" ')
  +'value="'+esc(feeDraft[name]??'')+'" required></label>').join('');
 return '<article class="card fee-tool"><h2>A股费用计算与卖出情景</h2>'
  +'<p class="muted">填写真实股数和费率。某项费用确实为零时，请输入 0。</p>'
  +'<form id="feeForm"><div class="fields">'+fields+'</div><button class="primary" type="submit">计算费用和净盈亏</button></form>'
  +'<div id="feeResult" aria-live="polite">'+feeResults()+'</div></article>';
}

function toolContent(){
 const t=state.tool,s=state.detail||bySymbol(state.stock);
 if(t==='all')return '';
 if(t==='health')return healthPanel();
 if(t==='intraday')return '<article class="card"><h2>盘中观察</h2><p>核对已完成的分钟线、条件和过期状态。历史回放可查看每次预判的实际结果。</p><a class="primary" href="./intraday-replay.html">打开盘中观察 ↗</a></article>';
 if(t==='fees')return feeTool();
 if(t==='brief')return '<article class="card"><h2>本地研究简报</h2><pre class="brief">'+esc(brief())+'</pre>'+button('下载本地简报','data-download-brief')+'</article>';
 if(['portfolio','plans'].includes(t))return '<article class="card"><h2>投资逻辑、计划与持仓</h2><p>只记录你填写的条件和实际持仓，不生成个人仓位建议。</p>'+button('打开股票池与跟踪','data-page="library"','primary')+button('费用与卖出情景','data-tool="fees"','link')+'</article>';
 if(['trend','risk'].includes(t))return '<article class="card"><h2>'+esc(toolsList.find(x=>x[0]===t)[1])+'</h2><p class="muted">'+esc(s?(s.name+' · '+s.symbol+' · '+(s.exchange||s.company?.exchange||'交易所未提供')+' · '+(s.currency||'币种未提供')):'先选择股票。')+'</p><p class="muted">价格结构、证据、确认与失效在同一个档案中核查。公司基础字段不等于完整尽调，未验证的概率不显示。</p>'+(s?button('打开当前个股档案','data-stock="'+esc(s.symbol)+'"','primary'):'')+search()+'</article>';
 if(t==='events')return eventRadar(60)+search();
 if(['company','financial'].includes(t))return s?companyPanel(t==='financial'?'financial':'company')+search():empty('先选择研究对象','公司资料与财报关键值需要核对具体股票。')+search();
 if(t==='ai')return '<article class="card"><h2>AI研究对话入口 · 尚未接入安全服务</h2><p class="muted">GitHub Pages不直接运行原来的AI后台；本版不索取或公开保存API密钥，不把规则文字冒充AI回答。</p><p>仍可在个股档案使用具体日期、公式和来源解释结构，再追加自己的研究问题。</p>'+search()+'</article>';
 return '<article class="card"><h2>'+esc(toolsList.find(x=>x[0]===t)?.[1]||'研究数据')+' · 数据待接入</h2><p class="muted">没有可靠的报告期、披露日期或行业范围时，不生成虚构分析，缺失也不当成0。入口保留，后续逐项适配。</p>'+search()+'</article>';
}
function tools(){return title('RESEARCH TOOLS / KEEP THE ENTRANCES','全部研究工具','可用状态逐项公开')+'<p class="muted">本地记录、浏览器计算和公开数据文件可用；公司概况、财报关键值与公告索引已接入；完整财务分析、行业比较和AI仍需逐项验证。</p><div class="tool-grid">'+toolsList.map(([id,t,status])=>'<article class="card"><span class="pill">'+status+'</span><h3>'+t+'</h3>'+button('打开 ↗','data-tool="'+id+'"','link')+'</article>').join('')+'</div><div id="toolContent" style="margin-top:20px">'+toolContent()+'</div>'}
function render(){
 renderLocalStatus();
 clearDepartedReviewLink();
 document.querySelectorAll('nav [data-page]').forEach(b=>{
  const active=b.dataset.page===state.page;
  b.classList.toggle('selected',active);
  if(active)b.setAttribute('aria-current','page');else b.removeAttribute('aria-current');
 });
 const notices=(state.market.dataKind==='synthetic'?'<p class="test-label">合成测试数据 · 非真实行情或模型成绩</p>':'')+(state.storeError?'<p class="warning">本地记录暂不可读取：'+esc(state.storeError)+'；原数据未清空。</p>':'');
 if(state.page==='home'){
  renderHome(notices);
 }else{
  leaveHome();
  $('#app').innerHTML=notices+({map,dossier,library,validation,tools,local:localWorkspace}[state.page])();
 }
 const chartModal=$('#stockChartFocus'),newChart=$('#dailyKlineSlot [data-stock-chart]');
 if(chartModal?.open){
  const body=chartModal.querySelector('.stock-chart-focus-body'),previous=body.firstElementChild;
  if(newChart&&previous?.dataset.stockChart===newChart.dataset.stockChart){
   body.replaceChildren(newChart);
   restoreChartViewports(chartModal);
  }else chartModal.close();
 }
 restoreChartViewports($('#app'));
 restoreCandleSelections($('#app'));
}
async function detail(s){
 const d=carryCandidatePriceAudit(s,reviewQuote(await detailReader.read(s)));
 return s.horizonResearch?{...d,horizonResearch:currentHorizonResearch(s.horizonResearch)}:d;
}
async function open(symbol,id=null,reminderId=null){
 const selection=++state.selection,epoch=state.epoch,market=state.market;
 state.stock=symbol;state.recordId=id;state.reminderId=id?null:reminderId;state.later=false;state.page='dossier';state.detail=null;state.researchCurrent=null;state.researchLoading=true;state.researchError=null;render();
 if(reminderContext())$('#researchArchive')?.scrollIntoView({block:'start'});
 const s=bySymbol(symbol),active=()=>selection===state.selection&&epoch===state.epoch&&state.market===market&&state.stock===symbol;
 if(!s){state.researchLoading=false;render();if(!id)notice('不在当前覆盖范围，不编造行情。',true);return}
 await Promise.allSettled([
  detail(s).then(d=>{if(active()){state.detail=d;renderKeepingNote()}}).catch(error=>{if(active())notice('图表数据未能读取：'+error.message,true)}),
  researchDetail(s).then(b=>{if(active()){state.researchCurrent=b;state.researchLoading=false;renderKeepingNote()}}).catch(error=>{if(active()){state.researchError=error.message;state.researchLoading=false;renderKeepingNote()}})
 ]);
}
async function refresh(announce=true){
 const epoch=++state.epoch,r=await Promise.allSettled(['data/status.json','data/market.json','data/calendar.json','data/history-study.json','data/research-index.json','data/research-status.json','study-audit.json','training-review.json','long-training-review.json','data/opportunities.json','data/forward-study.json','data/buy-reminders.json'].map(readJSON));if(epoch!==state.epoch)return;
 state.status=r[0].status==='fulfilled'?r[0].value:{state:'failed',message:r[0].reason.message,coverage:{},failures:[{message:r[0].reason.message}]};
 state.market=r[1].status==='fulfilled'&&Array.isArray(r[1].value?.stocks)?r[1].value:{stocks:[]};state.market.stocks=state.market.stocks.map(norm);
 if(r[1].status==='rejected')state.status={...state.status,state:'failed',message:'股票文件无法读取，无法完成判断'};
 state.calendar=r[2].status==='fulfilled'?r[2].value:null;state.study=r[3].status==='fulfilled'?r[3].value:null;state.studyAudit=r[6].status==='fulfilled'&&r[6].value?.schema===1?r[6].value:null;state.trainingReview=r[7].status==='fulfilled'?r[7].value:null;state.longReview=r[8].status==='fulfilled'?r[8].value:null;state.opportunityIndex=r[9].status==='fulfilled'?r[9].value:null;
 state.forwardStudy=r[10].status==='fulfilled'?r[10].value:null;
 // Keep the last readable ledger for the history drawer if a later request fails.
 if(r[11].status==='fulfilled'&&buyPanel.readable(r[11].value))state.buyReminderFeed=r[11].value;
 state.buyProbeError=r[11].status!=='fulfilled'||!buyPanel.readable(r[11].value)?'提醒文件暂时无法核对':null;
 const reviewed=reviewPublishedQuotes(state.status,state.market);
 const priceCheck=applyCandidatePriceAudit(reviewed.status,reviewed.market,state.opportunityIndex,new Date());
 state.status=priceCheck.status;state.market=priceCheck.market;state.candidateAudit=priceCheck.audit;
 if((state.status?.integrityReviewed||state.candidateAudit?.mismatch)&&state.opportunityIndex?.marketGeneratedAt===state.market.generatedAt){
  state.opportunityIndex={...state.opportunityIndex,coverage:{...state.opportunityIndex.coverage,priceUsable:state.status.coverage.usable}};
 }
 state.researchIndex=r[4].status==='fulfilled'&&r[4].value?.schema===1?r[4].value:null;state.researchStatus=r[5].status==='fulfilled'&&r[5].value?.schema===1?r[5].value:null;state.researchCache.clear();state.researchCurrent=null;state.researchError=null;state.researchLoading=false;
 state.assessment=assessData(state.status,state.market,state.calendar,new Date());state.horizonDue=new Date(Date.now()+8*3600000).toISOString().slice(0,10);attachHorizonResearch();detailReader.clear();state.detail=null;saved();
 let reconciliationError=null;
 if(!state.storeError&&state.assessment.canJudge)try{await local.reconcile({...state.market,expectedThrough:state.assessment.expectedThrough},{expectedThrough:state.assessment.expectedThrough});saved()}catch(error){
  if(local?.mode==='local'){saved();reconciliationError=error.message}else state.storeError=error.message;
 }
 if(state.stock){const symbol=state.stock,selection=state.selection,s=bySymbol(symbol);if(s){
  const [priceResult,researchResult]=await Promise.allSettled([detail(s),researchDetail(s)]);
  if(epoch===state.epoch&&selection===state.selection&&symbol===state.stock){state.detail=priceResult.status==='fulfilled'?priceResult.value:null;state.researchCurrent=researchResult.status==='fulfilled'?researchResult.value:null;state.researchError=researchResult.status==='rejected'?researchResult.reason.message:null}
 }}
 if(epoch!==state.epoch)return;renderKeepingNote();
 if(reconciliationError)notice('电脑研究状态暂未更新：'+reconciliationError+'；已有记录仍可查看和导出。',true);
 else if(announce)notice(state.assessment.canJudge?'已读取最新发布文件；不是实时扫描。':'读取完成，但'+state.assessment.title+'；不能据此判断没有机会。',!state.assessment.canJudge);
}
function showEvidence(key){const {view:s,visible,a,e}=archiveView();if(!s)return;$('#evidenceContent').innerHTML='<div class="eyebrow">EXPLAIN / DATE · FORMULA · SOURCE</div><h2>'+esc({pullback:'回调依据',compression:'收窄依据',breakout:'突破为什么仍待确认'}[key])+'</h2><p>数据截止 '+esc(s.dataThrough)+'</p><h3>支持证据</h3>'+e.support.map(f=>'<p><b>'+esc(f.title)+'</b><br>'+esc(f.text)+'<br><small>日期 '+esc(f.date)+'<br>计算 '+esc(f.formula)+'<br>来源 '+esc(f.source||source(s))+'</small></p>').join('')+'<h3>疑点</h3><p class="warning">'+esc(e.doubt)+'</p><h3>确认条件</h3><p>'+esc(e.confirmation)+'</p><h3>失效条件</h3><p>'+esc(e.invalidation)+'</p><small>规则解释不是AI预测，也不是收益保证。</small>';if(!$('#evidenceDialog').open)$('#evidenceDialog').showModal()}
async function probeMarketPublication(assessment){
 const time=Date.now(),inputs=buyReminderInputs();
 const indexPending=assessment.canJudge&&(state.opportunityIndex?.marketGeneratedAt!==state.market.generatedAt
  ||state.opportunityIndex?.priceDataThrough!==assessment.expectedThrough);
 const batchPending=assessment.batchMismatch||indexPending;
 const feedPending=assessment.canJudge&&!buyPanel.current(inputs);
 const interval=assessment.canJudge&&!batchPending&&!feedPending?300_000:60_000;
 const watching=()=>state.page==='home'||Boolean(reminderContext());
 if(!watching()||document.visibilityState!=='visible'||marketProbeRunning||time-lastMarketProbe<interval)return;
 marketProbeRunning=true;
 lastMarketProbe=time;
 const epoch=state.epoch;
 const stillOpen=()=>epoch===state.epoch&&watching()&&document.visibilityState==='visible';
 try{
  const fresh=await readJSON('data/status.json');
  if(!stillOpen())return;
  if(fresh?.schema!==1)throw Error('invalid publication status');
  const readable=['ok','partial'].includes(fresh.state),stamp=Date.parse(fresh.generatedAt);
  if(readable&&(!Number.isFinite(stamp)||stamp>time+5000))throw Error('invalid publication time');
  if(readable&&assessment.expectedThrough&&fresh.dataThrough!==assessment.expectedThrough){
   if(waitingForClosingData(assessment)&&fresh.dataThrough===assessment.dataThrough)return;
   throw Error('unmatched close date');
  }
  const changed=fresh.generatedAt!==state.status?.generatedAt||fresh.dataThrough!==state.status?.dataThrough
   ||readable!==['ok','partial'].includes(state.status?.state);
  const localFailure=!assessment.canJudge&&!waitingForClosingData(assessment)&&readable;
  const key=[fresh.state,fresh.generatedAt,fresh.dataThrough].join('|'),repeat=marketReload.key===key;
  if(changed||batchPending||localFailure){
   if(repeat&&time-marketReload.at<300_000)return;
   if(repeat&&marketReload.attempts>=2&&!localFailure)return;
   marketReload={key,attempts:repeat?marketReload.attempts+1:1,at:time};
   await refresh(false);
  }else if(feedPending){
   const feed=await readJSON('data/buy-reminders.json');
   if(!stillOpen())return;
   if(!buyPanel.readable(feed))throw Error('invalid reminder ledger');
   state.buyReminderFeed=feed;state.buyProbeError=null;updateBuyPanel();
  }
 }catch{
  if(stillOpen()){
   state.buyProbeError='最新提醒文件暂时无法核对';
   updateBuyPanel();
  }
 }finally{marketProbeRunning=false}
}
function recheck(){
 if(!state.status)return;
 const next=assessData(state.status,state.market,state.calendar,new Date());
 const horizonDay=new Date(Date.now()+8*3600000).toISOString().slice(0,10),dueChanged=horizonDay!==state.horizonDue;
 state.horizonDue=horizonDay;
 const changed=dueChanged||JSON.stringify([next.state,next.expectedThrough,next.canJudge])!==
  JSON.stringify([state.assessment?.state,state.assessment?.expectedThrough,state.assessment?.canJudge]);
 state.assessment=next;
 if(dueChanged){
  attachHorizonResearch();detailReader.clear();
  if(state.detail?.horizonResearch)state.detail={...state.detail,horizonResearch:currentHorizonResearch(state.detail.horizonResearch)};
 }
 if(changed)renderKeepingNote();
 else updateBuyPanel();
 void probeMarketPublication(next);
}
window.addEventListener('focus',recheck);document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')recheck()});setInterval(recheck,60000);
function download(name,text,type='application/json'){const url=URL.createObjectURL(new Blob([text],{type})),a=document.createElement('a');a.href=url;a.download=name;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000)}
async function change(fn,text){
 if(local?.mode==='local'&&localWriteBusy){notice('正在等待电脑确认上一条保存，请稍候。');return null}
 localWriteBusy=true;
 try{
  if(state.storeError)throw Error(state.storeError);
  const result=await fn();saved();render();notice(typeof text==='function'?text(result):text);return result;
 }catch(error){
  if(error.code==='local_conflict')saved();
  notice('保存失败：'+error.message+'；没有确认保存成功，请先同步并核对记录。',true);return null;
 }finally{localWriteBusy=false;renderLocalStatus()}
}
bindCandleInspector();
bindChartViewport();
$('#stockChartFocus').addEventListener('close',event=>{
 const body=event.currentTarget.querySelector('.stock-chart-focus-body'),chart=body.firstElementChild,slot=$('#dailyKlineSlot');
 if(chart&&slot&&!slot.querySelector('[data-stock-chart]')){
  slot.prepend(chart);
  restoreChartViewports(slot);
  $('[data-expand-chart]')?.focus({preventScroll:true});
 }
 body.replaceChildren();
});
// Only public review records can have a permanent address. Private notes stay in the local store.
function clearDepartedReviewLink(){
 const here=readPublicReviewLink(new URL(location.href));
 if(!here || (state.page===here.page && (here.page!=='dossier'||state.reminderId===here.id)))return;
 const url=new URL(location.href);
 url.searchParams.delete('stock');url.searchParams.delete('reminder');url.hash='';
 history.replaceState(null,'',url);
}
function focusReviewTarget(route){
 const id=route.page==='home'?'buyReminderVerdict':route.page==='validation'?'reminderEvidence':'dossierBuyReminder';
 const target=document.getElementById(id);
 if(target){target.focus({preventScroll:true});target.scrollIntoView({block:'start'});}
}
async function showPublicReview(route){
 if(route.page==='dossier' && route.symbol){
  state.horizon='short';
  const opening=open(route.symbol,null,route.id);
  focusReviewTarget(route);
  await opening;
  return;
 }
 ++state.selection;
 state.page=route.page;state.recordId=null;state.reminderId=route.id||null;
 if(route.page==='dossier')state.stock=null;
 render();focusReviewTarget(route);
}
function navigatePublicReview(url){
 const route=readPublicReviewLink(url);
 if(!route)return;
 if(location.href!==url.href){
  if(state.page==='home'&&!readPublicReviewLink(new URL(location.href)))history.replaceState({...history.state,allenReviewOrigin:true},'',location.href);
  history.pushState({allenPublicReview:true},'',url);
 }
 return showPublicReview(route);
}
window.addEventListener('popstate',event=>{
 const route=readPublicReviewLink(new URL(location.href));
 if(route)void showPublicReview(route);
 else if(event.state?.allenReviewOrigin)void showPublicReview({page:'home'});
});

document.addEventListener('click',async event=>{
 const b=event.target.closest('button,[data-marker]');if(!b)return;const d=b.dataset;
 if(b.hasAttribute('data-local-sync')){b.disabled=true;try{await syncLocalRecords(true)}finally{b.disabled=false}return}
 if(b.hasAttribute('data-local-more')){localLimit+=12;render();return}
 if(b.hasAttribute('data-local-backup')){
  if(local?.mode!=='local')return;
  b.disabled=true;
  try{await local.backup();renderKeepingDrafts();notice('电脑记录已创建备份。')}
  catch(error){notice('备份未确认完成：'+error.message,true)}
  finally{b.disabled=false;renderLocalStatus()}return;
 }
 if(b.hasAttribute('data-local-import-browser')){
  if(local?.mode!=='local')return;
  try{
   const browser=createPersonalStore(),data=browser.read();
   if(!['watchlist','research','notes','portfolio'].some(key=>data[key].length)){
    notice('当前网址在本浏览器没有旧记录。原网站的数据请先导出备份，再选择文件合并导入。');return;
   }
   await change(()=>local.importJSON(browser.exportJSON(),{mode:'merge'}),'本浏览器已有记录已合并到电脑，原浏览器记录仍保留。');
  }catch(error){notice('浏览器记录未能导入：'+error.message,true)}return;
 }
 if(b.hasAttribute('data-reminder-evidence')){await navigatePublicReview(publicReviewLink(location.href,'validation'));return}
 if(b.hasAttribute('data-reminder-home')){await navigatePublicReview(publicReviewLink(location.href,'home'));return}
 if(d.openReminder&&d.stock){await navigatePublicReview(publicReviewLink(location.href,'dossier',d.stock,d.openReminder));return}
 if(d.ackReminder){buyPanel.acknowledge(d.ackReminder);updateBuyPanel();return}
 if(b.hasAttribute('data-buy-history-more')){buyPanel.moreHistory();updateBuyPanel();return}
 if(d.horizon&&Object.hasOwn(HORIZONS,d.horizon)){state.horizon=d.horizon;state.horizonLimit=6;renderHorizonArea(b.id);return}
 if(d.horizonContext&&Object.hasOwn(HORIZONS,d.horizonContext))state.horizon=d.horizonContext;
 if(b.hasAttribute('data-horizon-reset')){state.horizonMinimum=70;state.horizonStage='all';state.horizonWatch=false;state.horizonQuery='';state.horizonLimit=6;renderHorizonArea();return}
 if(b.hasAttribute('data-horizon-more')){state.horizonLimit+=12;renderHorizonArea();return}
 if(d.horizonScore){showHorizonScore(d.horizonScore);return}
 if(d.archiveHorizon&&Object.hasOwn(HORIZONS,d.archiveHorizon)){showHorizonScore(null,d.archiveHorizon);return}
 if(b.hasAttribute('data-close-chart')){$('#stockChartFocus').close();return}
 if(b.hasAttribute('data-expand-chart')){expandedStockChart();return}
 if(d.dailyPeriod&&Object.hasOwn(chartPeriods,d.dailyPeriod)){
  if(state.chartPeriod!==d.dailyPeriod){state.chartPeriod=d.dailyPeriod;renderKeepingNote();$('[data-daily-period="'+d.dailyPeriod+'"]')?.focus({preventScroll:true});}
  return;
 }
 if(b.hasAttribute('data-close')){$('#evidenceDialog').close();return}if(d.marker){showEvidence(d.marker);return}
 if(b.hasAttribute('data-refresh')){b.disabled=true;void liveNews.refresh(true);try{await refresh()}catch(error){notice('读取失败：'+error.message,true)}finally{b.disabled=false}return}
 if(d.researchId){saved();const r=state.saved.research.find(r=>r.id===d.researchId);if(r)await open(r.symbol,r.id);return}
 if(d.stock){await open(d.stock,null,d.openReminder||null);return}if(d.time){state.later=d.time==='later';render();return}
 if(b.hasAttribute('data-save-research')){
  recheck();const s=norm(state.detail);
  if(!s||!Array.isArray(s.history)||s.history.length<60||!quality(s).canJudge){notice('当前行情档案未完整加载或数据不可判断，研究未保存。',true);return}
  const snapshot={...s,dataThrough:s.dataThrough,generatedAt:new Date().toISOString(),strategyVersion:s.profile?.strategy?.version||s.levels?.version||'range20-t1-review-1',publishedAt:state.market.generatedAt};
  const info=selectResearchView({latest:currentResearch(),symbol:s.symbol,now:new Date()});if(info.bundle)snapshot.research=info.bundle;
  if(snapshot.horizonResearch)snapshot.horizonResearch=currentHorizonResearch(snapshot.horizonResearch);
  const r=await change(()=>local.addResearch(snapshot),x=>'原始研究已保存，独立编号 '+x.id+(info.bundle?'；包含当时已取得的公司资料。':'；财报公告未取得完整资料包；保留价格与已生成的周期评分，资料仍待核验。'));
  if(r){state.recordId=r.id;state.later=false;render()}return;
 }
 if(b.hasAttribute('data-attach-research')){
  recheck();const r=record(),s=norm(state.detail),view=researchView();
  if(!r||!state.later||!view.canAttach||!view.bundle||!s||!Array.isArray(s.history)||s.history.length<60||!quality(s).canJudge){notice('当前资料或行情不完整，未追加；原始记录未变。',true);return}
  await change(()=>local.appendEvent(r.id,{type:'note',note:'追加公司、财报与公告资料快照 '+view.bundle.bundleId,dataThrough:s.dataThrough,snapshot:{...s,research:view.bundle}}),'当前资料已追加，最初判断保持不变。');return;
 }
 if(d.watch){await change(()=>local.addWatch(bySymbol(d.watch)||d.watch),local?.mode==='local'?'已加入电脑上的股票池。':'已加入此浏览器的股票池。');return}
 if(d.removeWatch){await change(()=>local.removeWatch(d.removeWatch),'已移出股票池，独立研究保留。');return}
 if(d.removeHolding){await change(()=>local.removeHolding(d.removeHolding),'已移除所选持仓。');return}
 if(b.id==='exportBackup'){try{download('Allen-backup-'+new Date().toISOString().slice(0,10)+'.json',local.exportJSON());notice('个人备份已生成下载，未上传。')}catch(error){notice('导出失败：'+error.message,true)}return}
 if(b.hasAttribute('data-download-study')){if(buildStudyView(state.study).state==='invalid'){notice('摘要当前未核验，未生成下载。',true);return}download('Allen-five-session-summary.json',JSON.stringify(state.study,null,2));notice('已下载冻结摘要，不包含原逐日样本，不能据此声称完整复现。');return}
 if(b.hasAttribute('data-download-brief')){download('Allen-brief.txt',brief(),'text/plain;charset=utf-8');notice('已生成本地简报，未自动发送。');return}
 if(d.healthPage){state.healthPage=Number(d.healthPage);const target=$('#healthResults');if(target)target.innerHTML=healthRows();return}
 if(d.tool){state.tool=d.tool;state.page='tools';render();$('#toolContent')?.scrollIntoView({block:'start'});return}
 if(d.page){state.reminderId=null;state.page=['home','map','dossier','library','validation','tools',...(local?.mode==='local'?['local']:[])].includes(d.page)?d.page:'home';render()}
});
document.addEventListener('keydown',e=>{if(['Enter',' '].includes(e.key)&&e.target.matches('g[data-marker]')){e.preventDefault();showEvidence(e.target.dataset.marker)}});
document.addEventListener('compositionstart',e=>{if(e.target.id==='horizonQuery')horizonComposing=true});
document.addEventListener('compositionend',e=>{if(e.target.id==='horizonQuery'){horizonComposing=false;state.horizonQuery=e.target.value;state.horizonLimit=6;renderHorizonArea('horizonQuery')}});
document.addEventListener('input',e=>{
 if(e.target.form?.id==='feeForm'){
  feeDraft[e.target.name]=e.target.value;
  if(feeBaseline){feeBaseline=null;$('#feeResult').replaceChildren()}
  return;
 }
 if(e.target.id==='feeScenarioSell'){
  feeScenarioPrice=e.target.value;
  $('#feeScenarioResult').innerHTML=feeScenarioResult();
  return;
 }
 if(e.target.id==='horizonQuery'){state.horizonQuery=e.target.value;state.horizonLimit=6;if(!e.isComposing&&!horizonComposing)renderHorizonArea('horizonQuery');return}if(e.target.id==='searchInput'){state.search=e.target.value;$('#searchResults').innerHTML=searchResults()}if(e.target.id==='healthSearch'){state.healthQuery=e.target.value;state.healthPage=1;$('#healthResults').innerHTML=healthRows()}});
document.addEventListener('change',async e=>{if(['horizonMin','horizonStage','horizonWatch'].includes(e.target.id)){if(e.target.id==='horizonMin')state.horizonMinimum=Number(e.target.value);if(e.target.id==='horizonStage')state.horizonStage=e.target.value;if(e.target.id==='horizonWatch')state.horizonWatch=e.target.checked;state.horizonLimit=6;renderHorizonArea(e.target.id);return}if(e.target.id==='studyCost'){state.studyCostBps=Number(e.target.value);render();return}if(e.target.id==='studyGroup'){state.studyGroup=e.target.value;render();return}if(e.target.id==='healthReason'){state.healthReason=e.target.value;state.healthPage=1;$('#healthResults').innerHTML=healthRows();return}if(e.target.id!=='importBackup')return;const f=e.target.files?.[0];if(!f)return;if(f.size>8*1024*1024){notice('导入失败：超过8MiB，请保留原备份。',true);return}try{await change(()=>f.text().then(text=>local.importJSON(text,{mode:'merge'})),'备份已合并，原始条件没有覆盖。')}catch(error){notice('导入失败：'+error.message,true)}});
document.addEventListener('submit',async e=>{
 if(e.target.id==='noteForm'){e.preventDefault();const text=$('#noteText').value.trim();if(!text){notice('请先填写笔记。',true);return}const r=record();await change(()=>r?local.appendEvent(r.id,{type:'note',note:text}):local.addNote(state.stock,text),'笔记已追加，原始条件未改变。');return}
 if(e.target.id==='holdingForm'){e.preventDefault();const f=new FormData(e.target),symbol=String(f.get('symbol')).trim().toUpperCase(),quantity=Number(f.get('quantity')),cost=Number(f.get('cost'));if(!/^\d{6}\.(SS|SZ)$/.test(symbol)||!Number.isInteger(quantity)||quantity<=0||!finite(cost)||cost<=0){notice('请填写正确代码、正整数股数和正成本。',true);return}await change(()=>local.setHolding({symbol,name:bySymbol(symbol)?.name||symbol,quantity,cost}),'实际持仓记录已保存，不是仓位建议。');return}
 if(e.target.id==='feeForm'){
  e.preventDefault();
  const values=new FormData(e.target),inputs={};
  for(const [name] of feeFields){
   const value=String(values.get(name)??'').trim();
   feeDraft[name]=value;
   if(!value){notice('请填写每一项价格、股数和费率。',true);return}
   inputs[name]=Number(value);
  }
  const result=calculateStockFees(inputs);
  if(!result){notice('请填写正价格、正整数股数和可计算的非负费率。',true);return}
  feeBaseline={inputs,result};
  $('#feeResult').innerHTML=feeResults();
 }
});
window.addEventListener('storage',event=>{
 if(buyPanel.ownsKey(event.key))updateBuyPanel();
});
try{local=await connectPersonalStore();saved()}catch(error){state.storeError=error.message;local={read(){throw error}}}
renderLocalStatus();
if(local?.mode==='local'){
 const poll=()=>{if(document.visibilityState!=='hidden')void syncLocalRecords()};
 window.addEventListener('focus',poll);document.addEventListener('visibilitychange',poll);setInterval(poll,60000);
}
liveNews.start();
const requestedStock=new URLSearchParams(location.search).get('stock');
const landingReview=readPublicReviewLink(new URL(location.href));
if(landingReview){
 state.page=landingReview.page;state.stock=landingReview.symbol||null;state.reminderId=landingReview.id||null;
}else if(location.hash==='#dossier' && /^\d{6}\.(SS|SZ)$/.test(requestedStock??'')){
 state.page='dossier';
 state.stock=requestedStock;
}
if(state.page==='home')syncHomeBatch(prepareHome());
refresh(false).then(()=>{
 if(landingReview && state.page===landingReview.page && (state.page!=='dossier'||state.reminderId===landingReview.id))focusReviewTarget(landingReview);
 if(requestedStock&&state.stock===requestedStock&&!bySymbol(requestedStock))notice('当前股票池未覆盖这个代码，无法打开研究档案。',true);
}).catch(error=>{
 const problem=empty('无法完成判断',error.message);
 if(state.page==='home'){
  const host=prepareHome();
  host.dataset.homeMarketState='unverified';
  homeAtlas?.dispose?.refresh?.();
  $('#homeDecisions').innerHTML=problem;
 }else $('#app').innerHTML=problem;
 notice('数据初始化失败，无法完成判断。',true);
});
