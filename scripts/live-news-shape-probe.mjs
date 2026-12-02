const host = 'https://www.cninfo.com.cn';
const endpoint = host + '/new/hisAnnouncement/query';
const headers = { Accept:'application/json', 'User-Agent':'Mozilla/5.0 AllenPublicResearch/1',
  Referer:host+'/new/commonUrl/pageOfSearch?url=disclosure/list/search',
  'Content-Type':'application/x-www-form-urlencoded; charset=UTF-8', Origin:host, 'X-Requested-With':'XMLHttpRequest' };
const day = ms => new Date(ms + 28_800_000).toISOString().slice(0,10);
const now = Date.now(), period = day(now-86_400_000)+'~'+day(now);
const dirRes = await fetch(host+'/new/data/szse_stock.json',{headers:{Accept:'application/json','User-Agent':headers['User-Agent']},signal:AbortSignal.timeout(6000)});
const stocks = (await dirRes.json()).stockList;
const lookup = new Map(stocks.map(s => [s.code,s.orgId]));
const options = [
  { label:'combined_recent', stock:'', column:'', page:'1', size:'30' },
  { label:'Shanghai_observed', stock:'688525', column:'sse', page:'1', size:'30' },
  { label:'Shenzhen_observed', stock:'301310', column:'szse', page:'1', size:'30' },
  { label:'Shanghai_priority_example', stock:'600276', column:'sse', page:'1', size:'30' },
  { label:'Shenzhen_priority_example', stock:'000858', column:'szse', page:'1', size:'30' },
  { label:'Shanghai_latest_plate', stock:'', column:'sse', plate:'shmb;shkcb;', page:'1', size:'30' },
  { label:'Shenzhen_latest_plate', stock:'', column:'szse', plate:'szmb;szcy;', page:'1', size:'30' },
];
const results = [];
let next = 0;
async function worker() {
  while (next < options.length) {
    const option = options[next++];
    try {
      const orgId = lookup.get(option.stock);
      const response = await fetch(endpoint,{method:'POST',headers,signal:AbortSignal.timeout(7000),
        body:new URLSearchParams({ pageNum:option.page,pageSize:option.size, column:option.column,tabName:'fulltext',
          plate:option.plate??'',stock:orgId?option.stock+','+orgId:'',searchkey:'',secid:'',category:'',
          trade:'',seDate:period,sortName:'',sortType:'',isHLtitle:'false' })});
      const data = await response.json();
      const items = data.announcements ?? [];
      const histogram = Object.create(null);
      for (const { secCode } of items) histogram[secCode] = (histogram[secCode]??0)+1;
      results.push({ label:option.label, http:response.status, querySymbol:option.stock||null, issuerPresent:Boolean(orgId),
        announcementsType:Array.isArray(data.announcements)?'array':typeof data.announcements, total:data.totalRecordNum, hasMore:data.hasMore,
        totalPages:data.totalpages, rows:items.length, symbolCounts:histogram, targetCount:items.filter(x=>x.secCode===option.stock&&x.orgId===orgId).length,
        samplePublicIds:items.slice(0,3).map(x=>x.announcementId) });
    } catch (error) {
      results.push({ label:option.label, error:error?.cause?.code||error.name });
    }
  }
}
await Promise.all([worker(),worker(),worker()]);
console.log('LIVE_NEWS_QUERY_VARIANTS='+JSON.stringify({period,results}));
