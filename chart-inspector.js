// Date and prices must come from the same real candle, including in replay.
const escapeText = value => String(value ?? '').replace(/[&<>"']/g, char =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const validDate = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
  && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
const validTime = value => typeof value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
const positive = value => typeof value === 'number' && Number.isFinite(value) && value > 0;
const observed = (field, value) => field === 'volume'
  ? typeof value === 'number' && Number.isFinite(value) && value >= 0 : positive(value);
const fields = [['open', '开盘'], ['high', '最高'], ['low', '最低'], ['close', '收盘'], ['volume', '成交量']];
const selections = new Map();
const numberFormat = new Intl.NumberFormat('zh-CN');
const displayDate = row => validDate(row?.date)
  ? row.date + (validTime(row.time) ? ' ' + row.time : '')
  : '日期未取得';

export function candlePoint(row, x, index) {
  const key = validDate(row.date) ? row.date + (validTime(row.time) ? 'T' + row.time : '') : 'unknown-' + index;
  const values = fields.map(([field]) => ' data-' + field + '="' + (observed(field, row[field]) ? row[field] : '') + '"').join('');
  return '<g data-candle-point data-key="' + key + '" data-date-label="' + displayDate(row) + '" data-x="' + x + '"' + values + '></g>';
}

export function inspectableCandles(svg, rows, {key, left, right, top, bottom}) {
  const cursor = '<g data-candle-cursor visibility="hidden" pointer-events="none" aria-hidden="true">' +
    '<line y1="' + top + '" y2="' + bottom + '"/></g>';
  return '<figure class="candle-inspector" data-candle-inspector data-key="' + escapeText(key) + '" data-left="' +
    left + '" data-right="' + right + '" data-top="' + top + '" data-bottom="' + bottom + '">' +
    svg.replace('</svg>', cursor + '</svg>') +
    '<div class="candle-axis" data-candle-axis><div class="candle-axis-ends"><span>' + displayDate(rows[0]) +
    '</span><span>' + displayDate(rows.at(-1)) + '</span></div><time data-candle-date hidden></time></div>' +
    '<figcaption class="candle-guide"><span>点 K 线或横轴，查看具体日期</span><span class="candle-steps">' +
    '<button type="button" data-candle-step="-1">上一根</button><button type="button" data-candle-step="1">下一根</button>' +
    '</span></figcaption><div class="candle-summary" data-candle-summary aria-live="polite" hidden></div></figure>';
}

const pointsIn = figure => [...figure.querySelectorAll('[data-candle-point]')];
const pointFor = (figure, key) => pointsIn(figure).find(point => point.dataset.key === key);

function positionDate(figure, point) {
  const svg = figure.querySelector('svg'), axis = figure.querySelector('[data-candle-axis]');
  const date = axis.querySelector('[data-candle-date]'), rect = axis.getBoundingClientRect();
  const matrix = svg.getScreenCTM();
  if (!matrix || !rect.width) return;
  const local = svg.createSVGPoint();
  local.x = Number(point.dataset.x);
  local.y = Number(figure.dataset.bottom);
  const {x} = local.matrixTransform(matrix);
  const half = Math.min(rect.width / 2, date.getBoundingClientRect().width / 2 + 2);
  date.style.left = Math.max(half, Math.min(rect.width - half, x - rect.left)) + 'px';
}

function selectPoint(figure, point) {
  const date = figure.querySelector('[data-candle-date]'), summary = figure.querySelector('[data-candle-summary]');
  const axis = figure.querySelector('[data-candle-axis]'), cursor = figure.querySelector('[data-candle-cursor]');
  const points = pointsIn(figure), index = points.indexOf(point);
  figure.querySelector('[data-candle-step="-1"]').disabled = index === 0;
  figure.querySelector('[data-candle-step="1"]').disabled = index === points.length - 1;
  date.hidden = !point;
  summary.hidden = !point;
  cursor.setAttribute('visibility', point ? 'visible' : 'hidden');
  axis.classList.toggle('has-candle-date', Boolean(point));
  if (!point) return;

  date.textContent = point.dataset.dateLabel;
  const key = point.dataset.key;
  if (key.startsWith('unknown-')) date.removeAttribute('datetime');
  else date.dateTime = key;
  positionDate(figure, point);
  const line = cursor.querySelector('line');
  line.setAttribute('x1', point.dataset.x);
  line.setAttribute('x2', point.dataset.x);
  const values = document.createElement('dl');
  for (const [field, label] of fields) {
    const group = document.createElement('div'), dt = document.createElement('dt'), dd = document.createElement('dd');
    const raw = point.dataset[field], value = raw === '' ? null : Number(raw);
    dt.textContent = label;
    dd.textContent = observed(field, value) ? (field === 'volume' ? numberFormat.format(value) : value.toFixed(2)) : '未取得';
    group.append(dt, dd);
    values.append(group);
  }
  summary.replaceChildren(values);
}

function rememberPoint(figure, point) {
  const scope = figure.dataset.key;
  selections.delete(scope);
  selections.set(scope, point.dataset.key);
  if (selections.size > 48) selections.delete(selections.keys().next().value);
  selectPoint(figure, point);
}

export function restoreCandleSelections(root = document) {
  for (const figure of root.querySelectorAll('[data-candle-inspector]')) {
    const scope = figure.dataset.key, wanted = selections.get(scope);
    const point = wanted && !wanted.startsWith('unknown-') ? pointFor(figure, wanted) : null;
    if (!point) selections.delete(scope);
    selectPoint(figure, point);
  }
}
export function clearCandleSelection(key) { selections.delete(key); }

function move(figure, direction) {
  const points = pointsIn(figure), selected = selections.get(figure.dataset.key);
  const at = points.findIndex(point => point.dataset.key === selected);
  const index = at < 0 ? (direction < 0 ? points.length - 1 : 0) :
    Math.max(0, Math.min(points.length - 1, at + direction));
  if (points[index]) rememberPoint(figure, points[index]);
}

function svgCoordinates(svg, event) {
  const matrix = svg.getScreenCTM();
  if (!matrix) return null;
  try {
    const point = svg.createSVGPoint();
    point.x = event.clientX; point.y = event.clientY;
    return point.matrixTransform(matrix.inverse());
  } catch { return null; }
}

function selectAt(figure, event, axis) {
  const svg = figure.querySelector('svg'), at = svgCoordinates(svg, event);
  if (!at || (!axis && (at.x < Number(figure.dataset.left) || at.x > Number(figure.dataset.right)
    || at.y < Number(figure.dataset.top) || at.y > Number(figure.dataset.bottom)))) return;
  let nearest = null, distance = Infinity;
  for (const point of pointsIn(figure)) {
    const delta = Math.abs(Number(point.dataset.x) - at.x);
    if (delta < distance) { nearest = point; distance = delta; }
  }
  if (nearest && selections.get(figure.dataset.key) !== nearest.dataset.key) rememberPoint(figure, nearest);
}

let bound = false;
export function bindCandleInspector() {
  if (bound) return;
  bound = true;
  document.addEventListener('click', event => {
    if (!(event.target instanceof Element)) return;
    const target = event.target, figure = target.closest('[data-candle-inspector]');
    if (!figure || target.closest('[data-marker]')) return;
    const step = target.closest('[data-candle-step]');
    if (step) { move(figure, Number(step.dataset.candleStep)); return; }
    const axis = target.closest('[data-candle-axis]');
    if (axis || target.closest('svg') === figure.querySelector('svg')) selectAt(figure, event, axis);
  });

  // Some WebKit devices deliver the touch events without a click on the horizontal axis.
  let axisTouch = null;
  const withinTap = (start, touch) => touch.identifier === start.identifier &&
    Math.hypot(touch.clientX - start.x, touch.clientY - start.y) <= 10;
  document.addEventListener('touchstart', event => {
    const axis = event.target instanceof Element && event.target.closest('[data-candle-axis]');
    const touch = event.touches.length === 1 ? event.touches[0] : null;
    axisTouch = axis && touch ? {axis, identifier: touch.identifier, x: touch.clientX, y: touch.clientY} : null;
  }, {passive: true});
  document.addEventListener('touchmove', event => {
    if (axisTouch && (event.touches.length !== 1 || !withinTap(axisTouch, event.touches[0]))) axisTouch = null;
  }, {passive: true});
  document.addEventListener('touchcancel', () => { axisTouch = null; }, {passive: true});
  document.addEventListener('touchend', event => {
    const start = axisTouch;
    axisTouch = null;
    if (!start || event.touches.length || event.changedTouches.length !== 1 || !start.axis.isConnected) return;
    const touch = event.changedTouches[0], figure = start.axis.closest('[data-candle-inspector]');
    if (figure && withinTap(start, touch)) selectAt(figure, touch, start.axis);
  }, {passive: true});

  document.addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight'].includes(event.key) || !(event.target instanceof Element) ||
      !event.target.matches('svg[data-candle-focus]')) return;
    const figure = event.target.closest('[data-candle-inspector]');
    if (!figure) return;
    event.preventDefault();
    move(figure, event.key === 'ArrowLeft' ? -1 : 1);
  });

  window.addEventListener('resize', () => {
    for (const figure of document.querySelectorAll('[data-candle-inspector]')) {
      const point = pointFor(figure, selections.get(figure.dataset.key));
      if (point) positionDate(figure, point);
    }
  });
}
