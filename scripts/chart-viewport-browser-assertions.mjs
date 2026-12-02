import assert from 'node:assert/strict';

async function range(chart) {
 return chart.evaluate(el => ({start:Number(el.dataset.chartStart),end:Number(el.dataset.chartEnd)}));
}

async function waitForRange(chart, expected) {
 const page = chart.page();
 await page.waitForFunction(({selector,start,end}) => {
  const chart = document.querySelector(selector);
  return chart && Number(chart.dataset.chartStart) === start && Number(chart.dataset.chartEnd) === end;
 }, {...expected,selector:await chart.evaluate(el => '[data-stock-chart="'+CSS.escape(el.dataset.stockChart)+'"]')});
}

async function plotGeometry(plot) {
 await plot.scrollIntoViewIfNeeded();
 return plot.evaluate(el => {
  const figure = el.querySelector('[data-candle-inspector]'), svg = figure.querySelector('svg');
  const p = svg.createSVGPoint(), m = svg.getScreenCTM();
  const x = n => {p.x = n;return p.matrixTransform(m).x;};
  p.y = Number(figure.dataset.bottom) - 17;
  return {left:x(Number(figure.dataset.left)),right:x(Number(figure.dataset.right)),y:p.matrixTransform(m).y};
 });
}

export async function assertStockChartGestures(page, selector, {touch = false} = {}) {
 const chart = page.locator(selector+' [data-stock-chart]');
 const plot = chart.locator('.stock-chart-plot');
 const widthOf = value => value.end - value.start;
 const latest = await range(chart);
 assert.equal(widthOf(latest), 60);
 assert.ok(latest.start > 0, 'fixture needs older daily history');

 const scale = chart.locator('[data-chart-action="zoom-in"]');
 await (touch ? scale.tap() : scale.click());
 await waitForRange(chart,{start:latest.end-Math.round(60*.78),end:latest.end});
 const reset = chart.locator('[data-chart-range="60"]');
 await (touch ? reset.tap() : reset.click());
 await waitForRange(chart,latest);

 const {left,right,y} = await plotGeometry(plot);
 const x = fraction => left + (right-left) * fraction;
 if (touch) {
  const cdp = await page.context().newCDPSession(page);
  const point = (id,fraction) => ({id,x:x(fraction),y});
  const dispatch = (type,touchPoints) => cdp.send('Input.dispatchTouchEvent',{type,touchPoints});
  try {
   await dispatch('touchStart',[point(1,.3)]);
   await dispatch('touchMove',[point(1,.44)]);
   await dispatch('touchMove',[point(1,.61)]);
   await dispatch('touchEnd',[]);
   await page.waitForFunction(({selector,latest})=>Number(document.querySelector(selector)?.dataset.chartStart)<latest,
    {selector:selector+' [data-stock-chart]',latest:latest.start});
   const moved = await range(chart);
   assert.ok(moved.start < latest.start, 'swipe reveals earlier loaded sessions');
   assert.equal(widthOf(moved),60);

   await dispatch('touchStart',[point(1,.40),point(2,.60)]);
   await dispatch('touchMove',[point(1,.30),point(2,.70)]);
   await dispatch('touchMove',[point(1,.25),point(2,.75)]);
   await dispatch('touchEnd',[]);
   await page.waitForFunction(s=>Number(document.querySelector(s)?.dataset.chartEnd)-Number(document.querySelector(s)?.dataset.chartStart)<60,
    selector+' [data-stock-chart]');
   const pinched = await range(chart);
   assert.ok(widthOf(pinched)>=8 && widthOf(pinched)<60);

   await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
   await plot.scrollIntoViewIfNeeded();
   const held = await plot.evaluate(el => {
    const figure = el.querySelector('[data-candle-inspector]'), svg = figure.querySelector('svg');
    const points = [...figure.querySelectorAll('[data-candle-point]')], current = figure.querySelector('[data-candle-date]').textContent;
    const p = svg.createSVGPoint(), matrix = svg.getScreenCTM();
    p.y = Number(figure.dataset.bottom) - 17;
    for (const fraction of [.55,.72,.38]) {
     const candle = points[Math.floor((points.length-1) * fraction)];
     if (!candle || candle.dataset.dateLabel === current) continue;
     p.x = Number(candle.dataset.x);
     const {x,y} = p.matrixTransform(matrix), element = document.elementFromPoint(x,y);
     if (element?.closest('svg') === svg && !element.closest('[data-marker]')) return {x,y,date:candle.dataset.dateLabel};
    }
    return null;
   });
   assert.ok(held,'long press needs a visible unselected candle after zoom settles');
   const trace = await page.evaluateHandle(() => {
    const entries = [], controller = new AbortController();
    for (const type of ['pointerdown','pointerup','pointercancel','touchstart','touchend','touchcancel','contextmenu']) {
     document.addEventListener(type,event => {
      const element = event.target;
      entries.push({type, pointerId:event.pointerId, pointerType:event.pointerType,
       plot:element instanceof Element && Boolean(element.closest('.stock-chart-plot')),
       tag:element instanceof Element ? element.tagName : null});
     },{capture:true,signal:controller.signal});
    }
    return {entries,stop:() => controller.abort()};
   });
   await dispatch('touchStart',[{id:1,x:held.x,y:held.y}]);
   try {
    await page.waitForFunction(({selector,date}) => {
     const label = document.querySelector(selector+' [data-candle-date]');
     return label && !label.hidden && label.textContent===date;
    },{selector,date:held.date},{timeout:3000});
   } catch (error) {
    const entries = await trace.evaluate(record => record.entries);
    const actual = await chart.locator('[data-candle-date]').evaluate(label => ({date:label.textContent,hidden:label.hidden}));
    throw Error('Held candle mismatch '+JSON.stringify({expected:held, actual, entries}),{cause:error});
   } finally {
    await trace.evaluate(record => record.stop());
    await trace.dispose();
   }
   await dispatch('touchEnd',[]);
   const cursor = chart.locator('[data-candle-cursor]');
   assert.equal(await cursor.getAttribute('visibility'),'visible');
   assert.match(await chart.locator('[data-candle-date]').innerText(),/^\d{4}-\d{2}-\d{2}$/);
  } finally {await cdp.detach();}
 } else {
  await page.mouse.move(x(.33),y);
  await page.mouse.down();
  await page.mouse.move(x(.67),y,{steps:7});
  await page.mouse.up();
  await page.waitForFunction(({selector,latest})=>Number(document.querySelector(selector)?.dataset.chartStart)<latest,
   {selector:selector+' [data-stock-chart]',latest:latest.start});
  assert.equal(widthOf(await range(chart)),60);
 }
 await (touch ? reset.tap() : reset.click());
 await waitForRange(chart,latest);
}
