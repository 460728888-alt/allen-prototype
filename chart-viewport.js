import {inspectChartAt, restoreCandleSelections} from './chart-inspector.js';
import {renderStockChart} from './stock-chart.js';

const contexts = new Map(), observed = new Set(), gestures = new Map();
const frames = new WeakSet(), suppressedClicks = new WeakMap();
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
const escapes = {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'};
const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char => escapes[char]);
const ranges = {
  daily:[[20,'近20根'],[60,'近60根'],[120,'近120根'],[Infinity,'全部']],
  minute:[[30,'近30根'],[60,'近60根'],[Infinity,'全部']]
};
const rangeKey = count => count === Infinity ? 'all' : String(count);

export function stockChartWindow(total, requested, start = Infinity) {
  const count = clamp(Math.round(requested), Math.min(total, 8), total);
  const first = clamp(Math.round(start), 0, total - count);
  return {start:first, end:first + count};
}

export function zoomStockChartWindow(total, view, count, anchor = .5, target = anchor) {
  const {start,end} = stockChartWindow(total, count);
  const width = end - start;
  return stockChartWindow(total, width, view.start + (view.end - view.start) * anchor - width * target);
}

function candleKey(row) {
  return row?.date ? row.date + (row.time ? 'T' + row.time : '') : null;
}

function restoreWindow(rows, previous, requested) {
  if (!previous || previous.follow) return stockChartWindow(rows.length, requested);
  const {start,end} = previous.view;
  const firstKey = candleKey(previous.rows[start]), lastKey = candleKey(previous.rows[end - 1]);
  const first = firstKey ? rows.findIndex(row => candleKey(row) === firstKey) : -1;
  const last = lastKey ? rows.findIndex(row => candleKey(row) === lastKey) : -1;
  return stockChartWindow(rows.length, requested, first >= 0 ? first : last >= 0 ? last - (end - start) + 1 : start);
}

function renderPlot(context) {
  const {view,rows,options,width,showAverages} = context;
  return renderStockChart(rows.slice(view.start, view.end), {
    ...options, width, allRows:rows, start:view.start, showAverages,
    forecast:view.end === rows.length ? options.forecast : null
  });
}

function windowLabel(context) {
  return '显示 ' + (context.view.end - context.view.start) + '／' + context.rows.length + ' 根';
}

const isRange = (context, count) => context.follow &&
  context.view.end - context.view.start === Math.min(count, context.rows.length) && context.requested === count;

export function chartViewport(rows, {key, kind = 'daily', ...options}) {
  const previous = contexts.get(key);
  const initial = kind === 'minute' ? 80 : 60;
  const period = kind === 'minute' ? 'minute' : ['week','month'].includes(options.period) ? options.period : 'day';
  const heading = {day:'日K线',week:'周K线',month:'月K线',minute:'1分钟K线'}[period];
  const requested = previous?.requested ?? initial;
  const view = restoreWindow(rows, previous, requested);
  const context = {
    rows, options:{...options,key,kind}, view, requested, follow:!previous || previous.follow || view.end === rows.length,
    width:previous?.width ?? 740,
    showAverages:previous?.showAverages ?? (options.showAverages ?? kind === 'daily')
  };
  contexts.delete(key);
  contexts.set(key, context);
  if (contexts.size > 60) contexts.delete(contexts.keys().next().value);
  const choices = ranges[kind].map(([count,label]) => '<button type="button" data-chart-range="' +
    rangeKey(count) + '" aria-pressed="' + isRange(context,count) + '">' +
    label + '</button>').join('');
  return '<section class="stock-chart-workbench" data-stock-chart="' + escapeHtml(key) + '" data-chart-kind="' + kind +
    '" data-chart-period="' + period + '" data-chart-start="' + view.start + '" data-chart-end="' + view.end + '">' +
    '<div class="stock-chart-toolbar"><div class="stock-chart-heading"><strong>' +
    heading + '</strong><small class="stock-chart-window" data-chart-window>' +
    windowLabel(context) + '</small></div><div class="stock-chart-controls"><div class="stock-chart-ranges" role="group" aria-label="显示范围">' +
    choices + '</div><div class="stock-chart-navigation" role="group" aria-label="图表操作">' +
    (kind === 'daily' && period === 'day' ? '<button type="button" data-chart-action="averages" aria-pressed="' +
      context.showAverages + '">均线</button>' : '') +
    '<button type="button" data-chart-action="zoom-out" aria-label="缩小图表">−</button>' +
    '<button type="button" data-chart-action="zoom-in" aria-label="放大图表">+</button>' +
    '<button type="button" data-chart-action="latest">返回最新</button></div></div></div>' +
    '<div class="stock-chart-plot" style="touch-action:pan-y">' + renderPlot(context) + '</div></section>';
}

function contextFor(plot) {
  return contexts.get(plot.closest('[data-stock-chart]')?.dataset.stockChart);
}

function refreshControls(shell, context) {
  const {start,end} = context.view, size = end - start;
  shell.dataset.chartStart = start;
  shell.dataset.chartEnd = end;
  shell.querySelector('[data-chart-window]').textContent = windowLabel(context);
  for (const button of shell.querySelectorAll('[data-chart-range]')) {
    const value = button.dataset.chartRange;
    button.setAttribute('aria-pressed', String(isRange(context, value === 'all' ? Infinity : Number(value))));
  }
  shell.querySelector('[data-chart-action="averages"]')?.setAttribute('aria-pressed', String(context.showAverages));
  shell.querySelector('[data-chart-action="zoom-in"]').disabled = size <= 8;
  shell.querySelector('[data-chart-action="zoom-out"]').disabled = size >= context.rows.length;
  shell.querySelector('[data-chart-action="latest"]').disabled = context.follow;
}

function paint(plot) {
  if (!plot.isConnected) return;
  const context = contextFor(plot);
  if (!context) return;
  const active = document.activeElement;
  const restoreFocus = plot.contains(active);
  const marker = restoreFocus ? active.dataset.marker : null;
  plot.innerHTML = renderPlot(context);
  restoreCandleSelections(plot);
  refreshControls(plot.closest('[data-stock-chart]'), context);
  if (restoreFocus) {
    const target = marker && [...plot.querySelectorAll('[data-marker]')].find(x => x.dataset.marker === marker);
    (target || plot.querySelector('svg[data-candle-focus]'))?.focus({preventScroll:true});
  }
}

function queuePaint(plot) {
  if (frames.has(plot)) return;
  frames.add(plot);
  requestAnimationFrame(() => {
    frames.delete(plot);
    paint(plot);
  });
}

function measure(plot) {
  const context = contextFor(plot), width = Math.round(plot.getBoundingClientRect().width);
  if (context && width > 0 && Math.abs(width - context.width) > 1) {
    context.width = width;
    paint(plot);
  }
}

let observer;
export function restoreChartViewports(root = document) {
  if (!observer && typeof ResizeObserver === 'function') {
    observer = new ResizeObserver(entries => entries.forEach(({target}) => measure(target)));
  }
  for (const plot of observed) if (!plot.isConnected) {
    observer?.unobserve(plot);
    observed.delete(plot);
  }
  for (const shell of root.querySelectorAll('[data-stock-chart]')) {
    const plot = shell.querySelector('.stock-chart-plot'), context = contextFor(plot);
    if (!context) continue;
    refreshControls(shell, context);
    measure(plot);
    restoreCandleSelections(plot);
    if (!observed.has(plot)) {
      observed.add(plot);
      observer?.observe(plot);
    }
  }
}

export function clearChartViewport(key) { contexts.delete(key); }

function applyWindow(plot, view, {requested = view.end - view.start, follow} = {}) {
  const context = contextFor(plot);
  if (!context) return;
  const changed = view.start !== context.view.start || view.end !== context.view.end;
  context.requested = requested;
  context.follow = follow ?? view.end === context.rows.length;
  context.view = view;
  if (changed) queuePaint(plot);
  else refreshControls(plot.closest('[data-stock-chart]'), context);
}

function zoom(plot, factor, anchor) {
  const context = contextFor(plot);
  if (!context) return;
  const {view,rows,follow} = context;
  const current = view.end - view.start;
  const next = zoomStockChartWindow(rows.length, view, Math.round(current * factor), anchor ?? (follow ? 1 : .5));
  if (next.start !== view.start || next.end !== view.end) applyWindow(plot,next);
}

function action(plot, id) {
  const context = contextFor(plot);
  if (!context) return;
  const {rows,view,requested} = context;
  if (id === 'zoom-in' || id === 'zoom-out') zoom(plot, id === 'zoom-in' ? .78 : 1.28);
  else if (id === 'latest') applyWindow(plot, stockChartWindow(rows.length, requested), {requested,follow:true});
  else if (id === 'earliest') applyWindow(plot, stockChartWindow(rows.length, view.end - view.start, 0), {requested});
  else if (id === 'averages') {
    context.showAverages = !context.showAverages;
    queuePaint(plot);
  }
}

const coords = event => ({x:event.clientX,y:event.clientY});
const distance = (a,b) => Math.hypot(a.x - b.x, a.y - b.y);
const midpoint = (a,b) => (a.x + b.x) / 2;
const horizontal = (box,x) => clamp((x - box.left) / box.width, 0, 1);
const plotFor = (event) => event.target instanceof Element && event.target.closest('.stock-chart-plot');
const stageFor = (plot) => plot.querySelector('[data-candle-inspector]');
function chartBox(plot) {
  const figure = stageFor(plot), svg = figure?.querySelector('svg');
  const matrix = svg?.getScreenCTM();
  if (!matrix) return plot.getBoundingClientRect();
  const left = Number(figure.dataset.left) * matrix.a + matrix.e;
  const right = Number(figure.dataset.right) * matrix.a + matrix.e;
  return right > left ? {left,width:right - left} : plot.getBoundingClientRect();
}
function inspect(plot, position) {
  const figure = stageFor(plot);
  if (figure) inspectChartAt(figure,{clientX:position.x,clientY:position.y});
}
function capture(plot, id) {
  try { plot.setPointerCapture(id); } catch { /* Pointer may already have ended. */ }
}

function pointerDown(event) {
  const plot = plotFor(event);
  if (!plot || event.button !== 0) return;
  suppressedClicks.delete(plot);
  if (!event.target.closest('svg')) return;
  const context = contextFor(plot);
  if (!context || context.rows.length < 2) return;
  let gesture = gestures.get(plot);
  if (gesture && event.pointerType === 'touch' && event.isPrimary) {
    clearTimeout(gesture.timer);
    gestures.delete(plot);
    gesture = null;
  }
  if (!gesture) {
    gesture = {plot, points:new Map(), origin:coords(event), view:context.view, mode:'pending',
      pointerType:event.pointerType, box:chartBox(plot), marker:Boolean(event.target.closest('[data-marker]'))};
    gestures.set(plot,gesture);
    if (event.pointerType === 'touch' && !gesture.marker) {
      gesture.timer = setTimeout(() => {
        if (!plot.isConnected || gestures.get(plot) !== gesture || gesture.mode !== 'pending') return;
        gesture.mode = 'inspect';
        capture(plot,event.pointerId);
        inspect(plot,gesture.origin);
      }, 380);
    }
  }
  if (gesture.pointerType !== event.pointerType) return;
  gesture.points.set(event.pointerId, coords(event));
  if (gesture.points.size === 2 && event.pointerType === 'touch') {
    clearTimeout(gesture.timer);
    const [a,b] = gesture.points.values();
    gesture.mode = 'pinch';
    gesture.view = context.view;
    gesture.box = chartBox(plot);
    gesture.spread = Math.max(18,distance(a,b));
    gesture.anchor = horizontal(gesture.box,midpoint(a,b));
    for (const id of gesture.points.keys()) capture(plot,id);
  }
}

function gestureFor(event) {
  for (const [plot,gesture] of gestures) {
    if (plot.isConnected && gesture.points.has(event.pointerId)) return gesture;
    if (!plot.isConnected) {
      clearTimeout(gesture.timer);
      gestures.delete(plot);
    }
  }
  return null;
}

function pointerMove(event) {
  const gesture = gestureFor(event), point = coords(event);
  if (!gesture) {
    const plot = plotFor(event);
    if (plot && event.pointerType === 'mouse' && event.buttons === 0 && event.target.closest('svg') &&
        !event.target.closest('[data-marker]')) inspect(plot,point);
    return;
  }
  const {plot,view,box,origin} = gesture, context = contextFor(plot);
  if (!context || box.width <= 0) return;
  gesture.points.set(event.pointerId,point);
  if (gesture.mode === 'pinch' && gesture.points.size >= 2) {
    const [a,b] = gesture.points.values(), count = view.end - view.start;
    const next = count * gesture.spread / Math.max(18,distance(a,b));
    applyWindow(plot,zoomStockChartWindow(context.rows.length, view, next, gesture.anchor, horizontal(box,midpoint(a,b))));
    return;
  }
  if (gesture.mode === 'inspect') { inspect(plot,point); return; }
  const shift = point.x - origin.x, vertical = point.y - origin.y;
  if (gesture.mode === 'pending' && Math.hypot(shift,vertical) >= 8) {
    clearTimeout(gesture.timer);
    if (Math.abs(shift) <= Math.abs(vertical) * 1.25) { gesture.mode = 'vertical'; return; }
    gesture.mode = 'pan';
    capture(plot,event.pointerId);
  }
  if (gesture.mode === 'pan') {
    const count = view.end - view.start;
    applyWindow(plot,stockChartWindow(context.rows.length,count,view.start - shift / box.width * count),{requested:context.requested});
  }
}

function pointerEnd(event) {
  const gesture = gestureFor(event);
  if (!gesture) return;
  const {plot,mode} = gesture;
  gesture.points.delete(event.pointerId);
  clearTimeout(gesture.timer);
  if (['pan','pinch','inspect','ending'].includes(mode)) {
    suppressedClicks.set(plot,performance.now() + 500);
    if (gesture.points.size) gesture.mode = 'ending';
  }
  if (!gesture.points.size) gestures.delete(plot);
}

let bound = false;
export function bindChartViewport() {
  if (bound) return;
  bound = true;
  document.addEventListener('pointerdown',pointerDown);
  document.addEventListener('pointermove',pointerMove);
  document.addEventListener('pointerup',pointerEnd);
  document.addEventListener('pointercancel',pointerEnd);
  document.addEventListener('contextmenu',event => {
    const plot = plotFor(event);
    if (plot && gestures.get(plot)?.pointerType === 'touch') event.preventDefault();
  });
  document.addEventListener('click',event => {
    if (!(event.target instanceof Element)) return;
    const plot = plotFor(event);
    if (plot && (suppressedClicks.get(plot) ?? 0) > performance.now()) {
      suppressedClicks.delete(plot);
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    const button = event.target.closest('button[data-chart-action],button[data-chart-range]');
    const chartPlot = button?.closest('[data-stock-chart]')?.querySelector('.stock-chart-plot');
    const context = chartPlot && contextFor(chartPlot);
    if (!context) return;
    if (button.dataset.chartAction) action(chartPlot,button.dataset.chartAction);
    else {
      const count = button.dataset.chartRange === 'all' ? Infinity : Number(button.dataset.chartRange);
      applyWindow(chartPlot,stockChartWindow(context.rows.length,count),{requested:count,follow:true});
    }
  },true);
  document.addEventListener('wheel',event => {
    const plot = plotFor(event);
    if (!plot || !contextFor(plot) || !(event.ctrlKey || event.metaKey)) return;
    event.preventDefault();
    zoom(plot,event.deltaY < 0 ? .84 : 1.19,horizontal(chartBox(plot),event.clientX));
  },{passive:false});
  document.addEventListener('keydown',event => {
    const keys = {'+':'zoom-in','=':'zoom-in','-':'zoom-out',Home:'earliest',End:'latest'};
    if (!(event.target instanceof Element) || !event.target.matches('svg[data-candle-focus]') || !keys[event.key]) return;
    const plot = plotFor(event);
    if (!plot) return;
    event.preventDefault();
    action(plot,keys[event.key]);
  });
  if (typeof ResizeObserver !== 'function') window.addEventListener('resize',() => {
    for (const plot of observed) if (plot.isConnected) measure(plot);
  });
}
