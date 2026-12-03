import {builderDataURL} from '../local-paths.js';
import { appendFileSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { calendarExpectation } from '../lib/data-contract.js';
import { loadMarketCalendar } from '../lib/market-calendar.js';
import { assessData, isCurrentResearchBatch } from '../personal-domain.js';
import { selectHorizonView, HORIZONS } from '../opportunity-index.js';
import { reviewPublishedQuotes } from '../source-integrity-review.js';
import { applyCandidatePriceAudit } from '../candidate-price-review.js';

// Scheduled retries can skip a batch that the actual homepage can already evaluate.
export function marketRefreshReadiness({
  status, market, calendar, officialCalendar, opportunities, researchStatus, researchIndex
}, now = new Date()) {
  const official = calendarExpectation(officialCalendar, now);
  const published = calendarExpectation(calendar, now);
  const expected = official.expected;
  const needs = reason => ({ needed: true, reason, expected });
  if (!official.verified || !published.verified || published.expected !== expected) {
    return needs('calendar_unverified');
  }

  if (status?.schema !== 1 || market?.schema !== 1 || status.expectedThrough !== expected ||
      status.dataThrough !== expected || market.dataThrough !== expected) {
    return needs('price_date_not_current');
  }
  const reviewed = reviewPublishedQuotes(status, market);
  const checked = applyCandidatePriceAudit(reviewed.status, reviewed.market, opportunities, now);
  const assessment = assessData(checked.status, checked.market, calendar, now);
  if (!assessment.canJudge || !(assessment.coverage.usable > 0) ||
      Date.parse(status.generatedAt) > now.getTime() + 5000) {
    return needs('price_batch_not_ready');
  }

  const longDataCurrent = researchStatus?.schema === 1 && researchIndex?.schema === 1 &&
    isCurrentResearchBatch(researchStatus, researchIndex) &&
    researchIndex.priceDataThrough === expected &&
    opportunities?.researchGeneratedAt === researchIndex.generatedAt &&
    Date.parse(researchIndex.generatedAt) <= now.getTime() + 5000;
  if (!longDataCurrent) return needs('research_batch_not_ready');

  const view = selectHorizonView(opportunities, {
    market: checked.market, assessment, longDataCurrent, now, limit: 1
  });
  const required = Object.keys(HORIZONS);
  if (view.state === 'unavailable' ||
      !required.every(period => view.overview.some(row => row.id === period && row.scored > 0))) {
    return needs('periods_not_ready');
  }
  return { needed: false, reason: 'complete_current_batch', expected };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const read = file => JSON.parse(readFileSync(new URL(file, builderDataURL()), 'utf8'));
  let result;
  try {
    result = marketRefreshReadiness({
      status: read('status.json'),
      market: read('market.json'),
      calendar: read('calendar.json'),
      officialCalendar: loadMarketCalendar(),
      opportunities: read('opportunities.json'),
      researchStatus: read('research-status.json'),
      researchIndex: read('research-index.json')
    });
  } catch {
    result = { needed: true, reason: 'public_batch_unreadable', expected: null };
  }
  console.log('PUBLIC_REFRESH_READINESS=' + JSON.stringify(result));
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, 'needed=' + result.needed + '\n');
}
