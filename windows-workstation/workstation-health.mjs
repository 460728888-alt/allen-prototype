import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { calendarExpectation } from './allen-prototype/allen-prototype-main/lib/data-contract.js';

async function readJson(path) {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch {
    return null;
  }
}

async function newestFile(directory, pattern) {
  try {
    const names = (await readdir(directory)).filter(name => pattern.test(name));
    const files = await Promise.all(names.map(async name => {
      const path = join(directory, name);
      const info = await stat(path);
      return {path, modifiedAt: info.mtime.toISOString(), time: info.mtimeMs};
    }));
    return files.sort((a, b) => b.time - a.time)[0] || null;
  } catch {
    return null;
  }
}

export function marketBatchMatches(status, market) {
  return status?.schema === 1 && market?.schema === 1 &&
    ['ok', 'partial'].includes(status.state) &&
    typeof status.generatedAt === 'string' && status.generatedAt === market.generatedAt &&
    typeof status.dataThrough === 'string' && status.dataThrough === market.dataThrough;
}

export async function workstationHealth(root, now = new Date()) {
  const data = join(root, 'allen-prototype', 'allen-prototype-main', 'data');
  const privateDir = join(root, 'workstation-private');
  const [calendar, status, market, news, backup, audit, lightgbmAudit] = await Promise.all([
    readJson(join(data, 'calendar.json')),
    readJson(join(data, 'status.json')),
    readJson(join(data, 'market.json')),
    readJson(join(data, 'local-news.json')),
    newestFile(join(privateDir, 'backups'), /^\d{4}-\d{2}-\d{2}_\d{6}\.zip$/),
    newestFile(join(privateDir, 'model-audits'), /^chronos-\d+T\d+Z\.json$/),
    newestFile(join(privateDir, 'model-audits'), /^lightgbm-\d+T\d+Z\.summary\.json$/),
  ]);
  const expected = calendarExpectation(calendar, now);
  const auditData = audit ? await readJson(audit.path) : null;
  const lightgbmData = lightgbmAudit ? await readJson(lightgbmAudit.path) : null;
  const coverage = status?.coverage || {};
  return {
    checkedAt: now.toISOString(),
    calendar: {
      verified: expected.verified === true,
      expectedThrough: expected.expected || null,
      sessionState: expected.sessionState || null,
      validThrough: calendar?.validThrough || null,
    },
    market: {
      state: status?.state || 'unavailable',
      dataThrough: status?.dataThrough || null,
      generatedAt: status?.generatedAt || null,
      batchConsistent: marketBatchMatches(status, market),
      current: expected.verified === true && marketBatchMatches(status, market)
        && status?.dataThrough === expected.expected,
      requested: Number.isFinite(coverage.requested) ? coverage.requested : null,
      usable: Number.isFinite(coverage.usable) ? coverage.usable : null,
      insufficient: Number.isFinite(coverage.insufficient) ? coverage.insufficient : null,
    },
    news: {
      state: news?.state || 'unavailable',
      generatedAt: news?.generatedAt || null,
      events: Array.isArray(news?.events) ? news.events.length : null,
    },
    backup: {lastModifiedAt: backup?.modifiedAt || null},
    lightgbmAudit: lightgbmData ? {
      createdAt: lightgbmData.created_at,
      dataThrough: lightgbmData.data_through,
      stocks: lightgbmData.stock_count,
      observations: lightgbmData.test_rows,
      modelError: lightgbmData.model_mae_percentage_points,
      baselineError: lightgbmData.zero_return_mae_percentage_points,
    } : null,
    audit: auditData ? {
      model: auditData.model,
      createdAt: auditData.created_at,
      dataThrough: auditData.snapshot_data_through,
      observations: auditData.observations,
      modelError: auditData.model_mae_pct_of_origin,
      baselineError: auditData.baseline_mae_pct_of_origin,
    } : null,
  };
}
