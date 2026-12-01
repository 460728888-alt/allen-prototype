function quoteDate(value) {
  return value?.dataThrough || value?.data?.dataThrough || null;
}

function isDay(value) {
  return typeof value === 'string'
    && /^\d{4}-\d{2}-\d{2}$/.test(value)
    && Number.isFinite(Date.parse(value))
    && new Date(value).toISOString().slice(0, 10) === value;
}

export function latestResearchSnapshot(record) {
  let latest = record.original;
  let date = record.dataThrough;
  let savedAt = -Infinity;
  for (const event of record.events) {
    const snapshot = event.snapshot;
    const eventDate = quoteDate(snapshot);
    const eventTime = Date.parse(event.at);
    if (snapshot?.symbol !== record.symbol || !isDay(eventDate) || !Number.isFinite(eventTime)) continue;
    if (event.dataThrough !== undefined && event.dataThrough !== eventDate) continue;
    if (eventDate > date || (eventDate === date && eventTime >= savedAt)) {
      latest = snapshot;
      date = eventDate;
      savedAt = eventTime;
    }
  }
  return latest;
}

export function createStockDetailReader(readJSON) {
  let cache = new Map();
  return {
    clear() {
      cache = new Map();
    },
    async read(stock) {
      const path = stock.detailPath;
      if (!/^data\/stocks\/[0-9]{6}\.(SS|SZ)\.json$/.test(path || '')) return stock;
      const expectedDate = quoteDate(stock);
      const key = JSON.stringify([stock.symbol, path, expectedDate, stock.generatedAt ?? null]);
      const releaseCache = cache;
      if (releaseCache.has(key)) return releaseCache.get(key);
      const data = await readJSON(path);
      if (data?.symbol !== stock.symbol || quoteDate(data) !== expectedDate
          || (stock.generatedAt && data.generatedAt !== stock.generatedAt)) {
        throw new Error('个股与列表快照不一致，暂停混合判断');
      }
      const detail = {...data, dataThrough: expectedDate};
      releaseCache.set(key, detail);
      return detail;
    },
  };
}
