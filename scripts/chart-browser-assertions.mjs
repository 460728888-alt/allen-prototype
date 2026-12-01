import assert from 'node:assert/strict';

export async function inspectCandle(page, selector, index, {axis=false, touch=false}={}) {
 const figure=page.locator(selector+' [data-candle-inspector]');
 const usd=figure.locator(axis?'[data-candle-axis]':'svg');
 await usd.scrollIntoViewIfNeeded();
 const location=await figure.evaluate((element,{index,axis})=>{
  if(!window.candleTapLog){
   window.candleTapLog=[];
   for(const type of ['touchstart','touchend','click'])
    document.addEventListener(type,event=>{
     const target=event.target,point=event.changedTouches?.[0]??event;
     window.candleTapLog.push({type,x:point.clientX,y:point.clientY,target:target.tagName,
      chart:Boolean(target.closest?.('svg[data-candle-focus]')),axis:Boolean(target.closest?.('[data-candle-axis]'))});
    },{capture:true,passive:true});
  }
  window.candleTapLog.length=0;
  const svg=element.querySelector('svg'), railway=element.querySelector('[data-candle-axis]');
  const bar=[...element.querySelectorAll('[data-candle-point]')].at(index);
  const p=svg.createSVGPoint();
  p.x=Number(bar.dataset.x);
  p.y=Number(element.dataset.bottom)-8;
  const {x,y}=p.matrixTransform(svg.getScreenCTM());
  const box=railway.getBoundingClientRect();
  return {x,y:axis?box.y+box.height/2:y,expected:bar.dataset.dateLabel};
 },{index,axis});
 if(touch)await page.touchscreen.tap(location.x,location.y);
 else await page.mouse.click(location.x,location.y);
 try { await assertCandle(page,selector,location.expected); }
 catch(error){console.error('CANDLE_TAP_DIAGNOSTIC',JSON.stringify({location,events:await page.evaluate(()=>window.candleTapLog)}));throw error;}
 return location.expected;
}

export async function assertCandle(page,selector,expected) {
 const figure=page.locator(selector+' [data-candle-inspector]');
 const date=figure.locator('[data-candle-date]'), summary=figure.locator('[data-candle-summary]');
 await date.filter({hasText:expected}).waitFor({state:'visible',timeout:4000});
 assert.equal(await date.innerText(),expected);
 assert.equal(await figure.locator('[data-candle-cursor]').getAttribute('visibility'),'visible');
 const labels=await summary.locator('dt').allTextContents();
 assert.deepEqual(labels,['开盘','最高','最低','收盘','成交量']);
 const axis=await figure.locator('[data-candle-axis]').boundingBox(), bubble=await date.boundingBox();
 assert.ok(bubble.x>=axis.x-1&&bubble.x+bubble.width<=axis.x+axis.width+1,'date is within the axis');
 assert.equal(await page.evaluate(()=>document.characterSet),'UTF-8');
 assert.doesNotMatch(await figure.innerText(),/\uFFFD/);
}
