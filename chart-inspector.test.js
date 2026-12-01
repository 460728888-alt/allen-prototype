import test from 'node:test';
import assert from 'node:assert/strict';
import {candlePoint} from './chart-inspector.js';

test('candle labels do not invent missing prices, volume or dates',()=>{
 const point=candlePoint({date:'2026-11-30',time:'14:57',close:12.34,volume:null,open:null,high:null,low:undefined},8,0);
 assert.match(point,/data-date-label="2026-11-30 14:57"/);
 for(const field of ['open','high','low','volume'])assert.match(point,new RegExp('data-'+field+'=""'));
 assert.match(point,/data-close="12.34"/);
 const zero=candlePoint({date:'2026-12-01',time:'25:00',volume:0},8,1);
 assert.match(zero,/data-date-label="2026-12-01"/);
 assert.match(zero,/data-volume="0"/);
 assert.match(candlePoint({date:'2026-02-31'},8,2),/data-date-label="日期未取得"/);
});
