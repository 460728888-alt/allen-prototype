const form = document.querySelector('#forecast');
const status = document.querySelector('#status');
const result = document.querySelector('#result');
const button = form.querySelector('button');

form.addEventListener('submit', async event => {
  event.preventDefault();
  const symbol = new FormData(form).get('symbol');
  button.disabled = true;
  result.replaceChildren();
  status.textContent = '正在本机计算…';
  try {
    const response = await fetch('./workstation/chronos?symbol=' + encodeURIComponent(symbol));
    if (response.status === 404) throw Error('本机尚无该股票的日线档案。');
    if (response.status === 429) throw Error('本机正在运行另一个预测，请稍后重试。');
    if (!response.ok) throw Error('本机模型暂不可用。');
    const forecast = await response.json();
    status.textContent = forecast.symbol + ' · 数据截止 ' + forecast.dataThrough + ' · ' + forecast.model;
    for (const row of forecast.horizons) {
      const item = document.createElement('li');
      item.textContent = row.days + ' 日中位数 ' + row.medianPrice + ' 元，分位区间 ' + row.lowPrice + '–' + row.highPrice + ' 元';
      result.append(item);
    }
  } catch (error) {
    status.textContent = error.message;
  } finally {
    button.disabled = false;
  }
});
