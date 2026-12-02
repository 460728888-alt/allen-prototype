import test from 'node:test';
import assert from 'node:assert/strict';
import {calculateStockFees} from './stock-fees.js';

const trade={buy:10,sell:9.5,qty:1000,commission:3,minimum:5,stamp:5,transfer:0.1};
const near=(actual,expected)=>assert.ok(Math.abs(actual-expected)<1e-8,`${actual} ≈ ${expected}`);

test('preserves both minimum commissions, sell-only tax and two-sided transfer fees',()=>{
 const baseline=calculateStockFees(trade);
 near(baseline.commission,10);
 near(baseline.tax,4.75);
 near(baseline.transfer,0.195);
 near(baseline.total,14.945);
 near(baseline.net,-514.945);
 const gap=calculateStockFees({...trade,sell:9});
 near(gap.net,-1014.69);
 near(gap.net-baseline.net,-499.745);
});

test('break-even covers the active commission tier and has zero net profit',()=>{
 for(const qty of [500,5000]){
  const values={...trade,qty};
  const {breakEven}=calculateStockFees(values);
  assert.ok(breakEven>values.buy);
  near(calculateStockFees({...values,sell:breakEven}).net,0);
  assert.ok(calculateStockFees({...values,sell:breakEven-0.01}).net<0);
 }
});

test('explicitly zero fees leave the purchase price as break-even',()=>{
 const result=calculateStockFees({...trade,commission:0,minimum:0,stamp:0,transfer:0});
 assert.equal(result.net,-500);
 assert.equal(result.total,0);
 assert.equal(result.breakEven,10);
});

test('missing fees, invalid quantities and overflow produce no estimate',()=>{
 for(const changed of [{transfer:undefined},{commission:-1},{qty:0},{qty:0.5},{qty:Infinity},{sell:0},{buy:1e308}]){
  assert.equal(calculateStockFees({...trade,...changed}),null);
 }
});

test('a sell fee consuming all proceeds leaves break-even undefined',()=>{
 const result=calculateStockFees({...trade,stamp:10000});
 assert.ok(result.net<0);
 assert.equal(result.breakEven,null);
});
