import {candlePoint,inspectableCandles} from './chart-inspector.js';

const escape=value=>String(value??'').replace(/[<>&"']/g,c=>({'<':'&lt;','>':'&gt;','&':'&amp;','"':'&quot;',"'":'&#39;'})[c]);
const positive=value=>typeof value==='number'&&Number.isFinite(value)&&value>0;
const usableDate=row=>typeof row?.date==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(row.date)&&Number.isFinite(Date.parse(row.date))&&new Date(row.date).toISOString().slice(0,10)===row.date;
const usableTime=row=>typeof row?.time==='string'&&/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(row.time);
const at=value=>Math.round(value*100)/100;
const money=value=>value.toFixed(2);
const clamp=(value,lo,hi)=>Math.min(hi,Math.max(lo,value));
const windows=[5,10,20];

function observedRow(row){
 if(!row||row.missingSession||(row.complete===false&&row.partialPeriod!==true)||!usableDate(row)||!positive(row.close))return null;
 const prices=[row.open,row.high,row.low,row.close].filter(positive);
 if((positive(row.high)&&prices.some(value=>value>row.high))||
    (positive(row.low)&&prices.some(value=>value<row.low)))return null;
 return row;
}

function axisStep(range,target){
 const distance=range/target,power=10**Math.floor(Math.log10(distance));
 return [1,2,2.5,5,10].find(value=>value*power>=distance)*power;
}

function volumeLabel(value){
 const group=value>=1e8?1e8:value>=1e4?1e4:1;
 const label=group===1e8?'亿':group===1e4?'万':'';
 return Number((value/group).toFixed(group===1?0:1))+label;
}

function candleClass(row){
 if(!positive(row.open)||row.close===row.open)return 'flat';
 return row.close>row.open?'up':'down';
}

function selectedDateTicks(rows,x,kind,width){
 const count=Math.min(rows.length,width<460?4:6);
 const ticks=[];
 for(let i=0;i<count;i++){
  const index=count>1?Math.round(i*(rows.length-1)/(count-1)):0,row=rows[index];
  if(!usableDate(row))continue;
  const label=kind==='minute'&&usableTime(row)?row.time:row.date.slice(5);
  ticks.push({index,x:at(x(index)),label});
 }
 return ticks;
}

function averageLines(rows,visible,start,x,y){
 return windows.map(period=>{
  let path='',started=false;
  for(let i=0;i<visible.length;i++){
   const end=start+i+1;
   const segment=end>=period?rows.slice(end-period,end):[];
   if(!visible[i]||segment.length!==period||!segment.every(observedRow)){started=false;continue;}
   const mean=segment.reduce((sum,row)=>sum+row.close,0)/period;
   path+=(started?'L':'M')+at(x(i))+' '+at(y(mean))+' ';
   started=true;
  }
  return path;
 });
}

function forecastRange(forecast,atLatest,kind){
 const range=forecast?.range;
 return kind==='minute'&&atLatest&&Array.isArray(range)&&range.length===2&&range.every(positive)&&range[0]<=range[1]
  ?{low:range[0],high:range[1],mid:positive(forecast.mid)&&forecast.mid>=range[0]&&forecast.mid<=range[1]?forecast.mid:null}:null;
}

export function renderStockChart(rows,{key,kind='daily',width=760,allRows=rows,start=0,forecast=null,references=[],markers=[],showAverages=true}={}){
 if(!Array.isArray(rows)||!rows.length)return '<p class="stock-chart-empty" role="status">暂时没有可画的 K 线。</p>';
 const w=clamp(Math.round(positive(width)?width:760),270,1500);
 const h=w<540?278:w<900?348:366;
 const left=8,right=w-66,top=27,priceBottom=h-94,volumeTop=priceBottom+28,bottom=h-14;
 const valid=rows.map(observedRow);
 const atLatest=start+rows.length===allRows.length,band=forecastRange(forecast,atLatest&&Boolean(valid.at(-1)),kind);
 const observedRight=band?right-clamp((right-left)*.22,62,138):right;
 const delta=(observedRight-left)/rows.length;
 const x=index=>left+delta*(index+.5),candleWidth=at(clamp(delta*.63,.7,20));
 const prices=valid.flatMap(row=>row?[row.low,row.high,row.open,row.close].filter(positive):[]);
 if(band)prices.push(band.low,band.high);
 const floor=prices.length?Math.min(...prices):0,ceiling=prices.length?Math.max(...prices):0;
 const pad=Math.max(.01,(ceiling-floor)*.065,ceiling*.002);
 const step=axisStep(ceiling-floor+pad*2,w<460?4:5);
 const lo=Math.max(0,Math.floor((floor-pad)/step)*step),hi=Math.ceil((ceiling+pad)/step)*step;
 const y=value=>priceBottom-(value-lo)/(hi-lo)*(priceBottom-top);
 const ticks=selectedDateTicks(rows,x,kind,w);
 const maxVolume=Math.max(0,...valid.map(row=>positive(row?.volume)?row.volume:0));
 const volumeY=value=>bottom-(value/maxVolume)*(bottom-volumeTop);
 const last=atLatest?valid.at(-1):null,lastY=last?y(last.close):null;
 const showMA=kind==='daily'&&showAverages;
 const paths=showMA?averageLines(allRows,valid,start,x,y):[];
 const title=kind==='minute'?'已完成 1 分钟 K 线、成交量':'历史价格 K 线、成交量';
 let html='<svg class="price-chart stock-chart-svg" width="'+w+'" height="'+h+'" viewBox="0 0 '+w+' '+h+
  '" role="group" tabindex="0" data-candle-focus aria-label="'+title+'。可用左右方向键查看具体时间。">';
 html+='<rect class="stock-volume-background" x="'+left+'" y="'+(priceBottom+16)+'" width="'+(right-left)+'" height="'+(bottom-priceBottom-16)+'"/>';
 const priceTicks=prices.length?Math.round((hi-lo)/step):0;
 for(let i=0;i<=priceTicks&&prices.length;i++){
  const p=lo+i*step,py=at(y(p));
  html+='<line class="stock-grid-line" x1="'+left+'" x2="'+right+'" y1="'+py+'" y2="'+py+'"/>';
  if(lastY===null||Math.abs(py-lastY)>13)html+='<text class="stock-axis-label" x="'+(right+6)+'" y="'+(py+4)+'">'+money(p)+'</text>';
 }
 for(const tick of ticks){
  html+='<line class="stock-grid-line stock-grid-time" x1="'+tick.x+'" x2="'+tick.x+'" y1="'+top+'" y2="'+bottom+'"/>';
 }
 html+='<line class="stock-axis-rule" x1="'+right+'" x2="'+right+'" y1="'+top+'" y2="'+bottom+'"/>'+
  '<line class="stock-axis-rule" x1="'+left+'" x2="'+right+'" y1="'+bottom+'" y2="'+bottom+'"/>';
 if(maxVolume>0){
  for(const value of [maxVolume,maxVolume/2]){
   const py=at(volumeY(value));
   html+='<line class="stock-grid-line" x1="'+left+'" x2="'+right+'" y1="'+py+'" y2="'+py+'"/>'+
     '<text class="stock-axis-label" x="'+(right+6)+'" y="'+(py+4)+'">'+volumeLabel(value)+'</text>';
  }
 }
 html+='<text class="stock-volume-title" x="'+(left+4)+'" y="'+(volumeTop-4)+'">成交量</text>';
 if(!prices.length)html+='<text class="stock-volume-title" text-anchor="middle" x="'+((left+right)/2)+'" y="'+((top+priceBottom)/2)+'">当前窗口缺少可绘制行情</text>';
 if(band){
  const bandX=at(observedRight+3),bandW=at(right-bandX);
  const highY=at(y(band.high)),lowY=at(y(band.low));
  html+='<line class="stock-forecast-seam" x1="'+observedRight+'" x2="'+observedRight+'" y1="'+top+'" y2="'+bottom+'"/>'+
   '<rect class="forecast-range" data-forecast-band x="'+bandX+'" y="'+highY+'" width="'+bandW+'" height="'+Math.max(.6,lowY-highY)+'"/>'+
   '<text class="stock-forecast-label" x="'+(bandX+5)+'" y="15">预判区间</text>';
  if(band.mid!==null){
   const py=at(y(band.mid));
   html+='<line class="forecast-mid" x1="'+bandX+'" x2="'+right+'" y1="'+py+'" y2="'+py+'"/>';
  }
 }
 const plottedReferences=references.filter(item=>positive(item?.value)&&item.value>=lo&&item.value<=hi&&prices.length);
 for(const reference of plottedReferences){
  const py=at(y(reference.value)),type=reference.kind==='risk'?'risk':'level';
  html+='<line class="stock-reference stock-reference-'+type+'" x1="'+left+'" x2="'+right+'" y1="'+py+'" y2="'+py+'"><title>'+
   escape(reference.label)+' '+money(reference.value)+'</title></line>';
 }
 for(const [i,row] of valid.entries()){
  const center=at(x(i));
  if(!row){
   const original=rows[i];
   html+=candlePoint(usableDate(original)?{date:original.date,time:original.time}:{},center,start+i);
   continue;
  }
  const kind=candleClass(row),closeY=at(y(row.close));
  if(positive(row.open)&&positive(row.high)&&positive(row.low)){
   const openY=at(y(row.open));
   html+='<g class="stock-candle stock-'+kind+(row.partialPeriod?' stock-partial':'')+'" data-observed-candle data-candle-index="'+(start+i)+'">'+
    '<line x1="'+center+'" x2="'+center+'" y1="'+at(y(row.high))+'" y2="'+at(y(row.low))+'"/>'+
    '<rect x="'+at(center-candleWidth/2)+'" y="'+Math.min(openY,closeY)+'" width="'+candleWidth+'" height="'+at(Math.max(1.2,Math.abs(openY-closeY)))+'"/></g>';
  }else{
   html+='<circle class="stock-candle stock-flat" data-observed-close cx="'+center+'" cy="'+closeY+'" r="2.4"/>';
  }
  if(maxVolume&&positive(row.volume)){
   const vY=at(volumeY(row.volume));
   html+='<rect class="stock-volume stock-'+kind+'" data-volume-bar data-candle-index="'+(start+i)+'" x="'+
    at(center-candleWidth/2)+'" width="'+candleWidth+'" y="'+vY+'" height="'+at(Math.max(.6,bottom-vY))+'"/>';
  }
  html+=candlePoint(row,center,start+i,closeY);
 }
 const clipId='stock-ma-'+keyForClip(key,start,w);
 // Clip averages to the observed price area without changing the candle scale.
 if(paths.some(Boolean))html+='<defs><clipPath id="'+clipId+'"><rect x="'+left+'" y="'+top+'" width="'+
  (observedRight-left)+'" height="'+(priceBottom-top)+'"/></clipPath></defs>';
 for(const [i,path] of paths.entries()){
  if(path)html+='<path class="stock-average stock-ma-'+windows[i]+'" clip-path="url(#'+clipId+')" d="'+path+'"/>';
 }
 if(last){
  const py=at(lastY),badgeY=at(clamp(lastY-9,top-3,priceBottom-14));
  html+='<line class="stock-last-rule" x1="'+left+'" x2="'+right+'" y1="'+py+'" y2="'+py+'"/>'+
   '<rect class="stock-last-badge" data-current-close x="'+(right+1)+'" y="'+badgeY+'" width="63" height="18" rx="3"/>'+
   '<text class="stock-last-label" x="'+(right+6)+'" y="'+(badgeY+13)+'">'+money(last.close)+'</text>';
 }
 for(const marker of markers){
  if(!Number.isInteger(marker?.index)||marker.index<start||marker.index>=start+rows.length)continue;
  const i=marker.index-start,row=valid[i];
  if(!row)continue;
  const cx=at(x(i)),cy=at(y(row.close));
  html+='<g class="marker stock-marker" data-marker="'+escape(marker.key)+'" role="button" tabindex="0" aria-label="查看'+escape(marker.label)+'依据">'+
   '<circle class="stock-marker-hit" cx="'+cx+'" cy="'+cy+'" r="18"/><circle class="stock-marker-dot" cx="'+cx+'" cy="'+cy+'" r="8"/>'+
   '<text x="'+cx+'" y="'+(cy+4)+'" text-anchor="middle">'+escape(marker.number)+'</text></g>';
 }
 const legend=(paths.some(Boolean)?windows.map((period,i)=>paths[i]?'<span class="stock-ma-'+period+'">MA'+period+'</span>':'').join(''):'')+
  plottedReferences.map(reference=>'<span class="stock-reference-key stock-reference-'+(reference.kind==='risk'?'risk':'level')+'">'+
   escape(reference.label)+' '+money(reference.value)+'</span>').join('');
 return (legend?'<div class="stock-chart-legend" aria-label="图表辅助线">'+legend+'</div>':'')+
  inspectableCandles(html+'</svg>',rows,{key,left,right:observedRight,priceRight:right,width:w,top,bottom,priceBottom,ticks,workspace:true});
}

function keyForClip(key,start,width){
 let code=5381;
 for(const char of String(key??''))code=((code<<5)+code)^char.charCodeAt(0);
 return (code>>>0)+'-'+start+'-'+width;
}
