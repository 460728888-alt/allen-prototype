import fs from 'node:fs';
import {validMinute} from '../intraday-engine.js';
const evidence=JSON.parse(fs.readFileSync('minute-evidence/tapes.json','utf8'));
const names={'600036.SS':'招商银行','600519.SS':'贵州茅台','000001.SZ':'平安银行','002594.SZ':'比亚迪','300750.SZ':'宁德时代','688981.SS':'中芯国际'};
const rows=evidence.rows.filter(r=>names[r.symbol]&&r.provider==='tencent'&&r.bars.length>=60&&r.bars.every(validMinute)).map(r=>({
 symbol:r.symbol,name:names[r.symbol],provider:r.provider,bars:r.bars,
}));
if(rows.length<3)throw Error('Not enough independently fetched public minute samples');
const out={schema:1,mode:'historical_replay',collection:evidence.result.sourceCheckedAt,rows};
fs.writeFileSync('data/intraday-replay.json',JSON.stringify(out)+'\n');
console.log('PUBLISHED_MINUTE_SAMPLE '+JSON.stringify({stocks:rows.length,bars:rows.reduce((n,r)=>n+r.bars.length,0),collection:out.collection}));
