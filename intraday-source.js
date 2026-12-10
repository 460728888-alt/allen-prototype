import {chinaMinute, terminalMinute, timeAt, validMinute} from './intraday-engine.js';

export function minuteEndpoints(symbol,includeBeijing=false) {
  const beijing=includeBeijing&&/^920\d{3}\.BJ$/.test(symbol);
  if(!beijing&&!/^(?:6\d{5}\.SS|[03]\d{5}\.SZ)$/.test(symbol))throw Error('Unsupported A-share symbol');
  const sh=symbol.endsWith('.SS'), code=symbol.slice(0,6), raw=(beijing?'bj':sh?'sh':'sz')+code;
  const em=new URLSearchParams({fields1:'f1,f2,f3,f4,f5,f6,f7,f8,f9,f10,f11,f12,f13',
    fields2:'f51,f52,f53,f54,f55,f56,f57,f58',ut:'7eea3edcaed734bea9cbfc24409ed989',ndays:'5',iscr:'0',secid:(sh?'1.':'0.')+code});
  const tx=new URLSearchParams({param:raw+',m1,,320'});
  return {symbol,code,raw,tencent:'https://proxy.finance.qq.com/ifzqgtimg/appstock/app/kline/mkline?'+tx,
    eastmoney:'https://push2his.eastmoney.com/api/qt/stock/trends2/get?'+em};
}
function number(input){
  if(typeof input!=='number'&&(typeof input!=='string'||!input.trim()))return null;
  const n=Number(input);return Number.isFinite(n)?n:null;
}
export function parseMinutePayload(body, endpoint, provider, receipt) {
  if(!Number.isFinite(receipt))throw Error('missing_receipt_time');
  const seen=new Set(),bars=[],excluded={outsideContinuous:0,invalid:0,unfinished:0};
  let rows,conversion=1;
  if(provider==='tencent'){
    if(body?.code!==0||!Array.isArray(body?.data?.[endpoint.raw]?.m1))throw Error('tencent_identity_or_interval_unverified');
    rows=body.data[endpoint.raw].m1;
    conversion=/^68[89]/.test(endpoint.symbol)?1:100;
  }else if(provider==='eastmoney'){
    const d=body?.data,expected=endpoint.symbol.endsWith('.SS')?1:0;
    if(body?.rc!==0||d?.code!==endpoint.code||Number(d?.market)!==expected||!Array.isArray(d?.trends))throw Error('eastmoney_identity_or_interval_unverified');
    rows=d.trends.map(x=>typeof x==='string'?x.split(','):null);
    conversion=100;
  }else throw Error('unsupported_provider');
  if(rows.length>1500)throw Error('intraday_source_row_budget');
  for(const row of rows){
    if(!Array.isArray(row)||row.length<6){excluded.invalid++;continue;}
    const raw=String(row[0]),compact=provider==='tencent'?/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(raw)
      : /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})$/.exec(raw);
    if(!compact||+compact[4]>23||+compact[5]>59){excluded.invalid++;continue;}
    const date=compact[1]+'-'+compact[2]+'-'+compact[3],minute=+compact[4]*60+ +compact[5];
    if(terminalMinute(minute)<0){excluded.outsideContinuous++;continue;}
    const end=timeAt(date,minute);
    if(!Number.isFinite(end)){excluded.invalid++;continue;}
    if(seen.has(end))throw Error('duplicate_minute_end');
    seen.add(end);
    if(end+3000>receipt){excluded.unfinished++;continue;}
    const [open,close,high,low,volume]=row.slice(1,6).map(number),bar={date,minute,end,open,close,high,low,
      volume:volume===null?null:volume*conversion};
    if(!validMinute(bar)){excluded.invalid++;continue;}
    bars.push(bar);
  }
  bars.sort((a,b)=>a.end-b.end);
  return {provider,symbol:endpoint.symbol,receipt,receiptChina:chinaMinute(receipt),
    listed:rows.length,excluded,bars,first:bars[0]?.end??null,last:bars.at(-1)?.end??null};
}
