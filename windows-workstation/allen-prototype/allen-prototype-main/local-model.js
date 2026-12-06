const form = document.querySelector('#forecast');
const status = document.querySelector('#status');
const result = document.querySelector('#result');
const button = form.querySelector('button');

form.addEventListener('submit', async event => {
  event.preventDefault();
  if (button.disabled) return;
  const symbol = new FormData(form).get('symbol');
  const field = form.elements.namedItem('symbol');
  button.disabled = true;
  field.disabled = true;
  result.replaceChildren();
  status.textContent = '正在本机计算…';
  try {
    const url = './workstation/chronos?symbol=' + encodeURIComponent(symbol);
    const deadline = performance.now() + 120000;
    let response;
    for (;;) {
      response = await fetch(url, {cache:'no-store'});
      if (response.status !== 429) break;
      if (performance.now() >= deadline) throw Error('已等待两分钟，模型仍在处理其他预测。请稍后再试。');
      status.textContent = '另一项预测正在运行。' + symbol + ' 将在模型空闲后自动重试…';
      const seconds = Number(response.headers.get('Retry-After')) || 3;
      await new Promise(done => setTimeout(done,Math.max(1, Math.min(10,seconds))*1000));
      status.textContent = '正在等待本机计算 ' + symbol + '…';
    }
    if (response.status === 404) throw Error('本机尚无该股票的日线档案。');
    if (response.status === 422) throw Error('该股票的交易日线未通过完整性或新鲜度检查，已暂停预测。');
    if (!response.ok) throw Error('本机模型暂不可用。');
    const forecast = await response.json();
    status.textContent = forecast.symbol + ' · 数据截止 ' + forecast.dataThrough + ' · ' + forecast.model
      + (forecast.device === 'cuda' ? ' · GPU（CUDA）' : ' · CPU');
    for (const row of forecast.horizons) {
      const item = document.createElement('li');
      item.textContent = row.days + ' 日中位数 ' + row.medianPrice + ' 元，分位区间 ' + row.lowPrice + '–' + row.highPrice + ' 元';
      result.append(item);
    }
  } catch (error) {
    status.textContent = error.message;
  } finally {
    button.disabled = false;
    field.disabled = false;
  }
});
