const marketSymbol = /^(?:6\d{5}\.SS|[03]\d{5}\.SZ)$/;
const orgPattern = /^[A-Za-z0-9]{2,40}$/;
const idPattern = /^\d{5,24}$/;
const kinds = {
  '03-31': { words: '第一季度报告', category: 'category_yjdbg_szsh;' },
  '06-30': { words: '半年度报告', category: 'category_bndbg_szsh;' },
  '09-30': { words: '第三季度报告', category: 'category_sjdbg_szsh;' },
  '12-31': { words: '年度报告', category: 'category_ndbg_szsh;' },
};
export const officialFilingSymbol = value => typeof value === 'string' && marketSymbol.test(value);
export const validDay = x => typeof x === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(x)
  && Number.isFinite(Date.parse(x)) && new Date(x).toISOString().slice(0, 10) === x;
const versionTime = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)
  && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value ? Date.parse(value) : null;
const cnDay = ms => new Date(ms + 8 * 3600000).toISOString().slice(0, 10);
export const filingKind = reportDate => validDay(reportDate) ? kinds[reportDate.slice(5)] || null : null;

export const safeOfficialPdf = value => {
  if (typeof value !== 'string') return null;
  const match = /^https:\/\/static\.cninfo\.com\.cn\/finalpage\/(\d{4}-\d{2}-\d{2})\/(\d{5,24})\.(?:PDF|pdf)$/.exec(value);
  return match && match[0] === value && validDay(match[1]) ? { url: value, fileDate: match[1], fileId: match[2] } : null;
};

function reportTitle(title, reportDate) {
  const kind = filingKind(reportDate);
  if (!kind || typeof title !== 'string' || title.length > 300) return null;
  const display = title.normalize('NFKC').replace(/<\/?em(?:\s+class=["'][A-Za-z0-9 _-]{1,60}["'])?>/gi, '').trim();
  if (/[<>]/.test(display)) return null;
  const text = display.replace(/\s+/g, '');
  const canonical = text.replace(/\(A股\)$/i, '');
  const names = [kind.words, ...(kind.words.startsWith('第') ? [kind.words.slice(1)] : [])];
  for (const name of names) {
    const suffix = reportDate.slice(0, 4) + '年' + name;
    if (!canonical.endsWith(suffix)) continue;
    const prefix = canonical.slice(0, -suffix.length);
    // Allow a company name or ticker prefix. Block titles referring to other years, summaries, revisions or notices.
    if (!/[0-9]{4}年|摘要|英文|港股|H股|更正|修订|意见|提示|披露|公告|取消|撤回|审议|报告的|关于/i.test(prefix)) return display;
  }
  return null;
}

function sourceTime(raw) {
  const ms = typeof raw === 'number' ? raw : typeof raw === 'string' && /^\d{13}$/.test(raw) ? Number(raw) : null;
  return Number.isSafeInteger(ms) && ms >= Date.UTC(1990, 0, 1) && ms < Date.UTC(2100, 0, 1) ? ms : null;
}

export function officialIssuerDirectory(body, wanted) {
  if (!Array.isArray(body?.stockList) || !body.stockList.length) throw Error('issuer_directory_format');
  const want = new Map(wanted.filter(officialFilingSymbol).map(symbol => [symbol.slice(0, 6), symbol]));
  const issuers = new Map(), conflicts = new Set();
  for (const row of body.stockList) {
    const symbol = want.get(row?.code);
    const id = row?.orgId;
    if (!symbol || typeof id !== 'string' || !orgPattern.test(id)) continue;
    if (id.startsWith('gssh') && !symbol.endsWith('.SS') || id.startsWith('gssz') && !symbol.endsWith('.SZ')) continue;
    if (issuers.has(symbol) && issuers.get(symbol) !== id) conflicts.add(symbol);
    issuers.set(symbol, id);
  }
  for (const symbol of conflicts) issuers.delete(symbol);
  return issuers;
}

export function chooseOfficialFiling(rows, { symbol, orgId, reportDate, noticeDate, observedAt }) {
  if (!officialFilingSymbol(symbol) || typeof orgId !== 'string' || !orgPattern.test(orgId) || !filingKind(reportDate) || !validDay(noticeDate)
    || noticeDate <= reportDate || !Array.isArray(rows) || versionTime(observedAt) === null) return { state: 'failed' };
  const time = versionTime(observedAt), matches = new Map();
  let samePeriodButDifferentDay = false;
  for (const raw of rows) {
    if (raw?.secCode !== symbol.slice(0, 6) || raw.orgId !== orgId || !/^(?:PDF|pdf)$/.test(raw.adjunctType || '')) continue;
    const id = String(raw.announcementId ?? ''), title = reportTitle(raw.announcementTitle, reportDate), ms = sourceTime(raw.announcementTime);
    const path = raw.adjunctUrl;
    const pdf = typeof path === 'string' && path.startsWith('finalpage/') ? safeOfficialPdf('https://static.cninfo.com.cn/' + path) : null;
    if (!idPattern.test(id) || !title || ms === null || ms > time || pdf?.fileId !== id) continue;
    const publishedDay = cnDay(ms);
    if (publishedDay <= reportDate) continue;
    if (publishedDay !== noticeDate) { samePeriodButDifferentDay = true; continue; }
    const candidate = { provider: '巨潮资讯', symbol, reportDate, publishedDay, observedAt,
      id, title, url: pdf.url, edition: 'plain_report_title', matchBasis: 'issuer_period_disclosure_day', bodyChecked: false, numericMatchChecked: false };
    const previous = matches.get(id);
    if (previous && (previous.url !== candidate.url || previous.title !== candidate.title)) return { state: 'ambiguous' };
    matches.set(id, candidate);
  }
  if (matches.size === 1) return { state: 'matched', filing: [...matches.values()][0] };
  return { state: matches.size > 1 ? 'ambiguous' : samePeriodButDifferentDay ? 'date_disagreement' : 'not_matched' };
}

export function cleanOfficialFiling(filing, { report, symbol, cutoff } = {}) {
  if (!filing || !report || !officialFilingSymbol(symbol) || filing.symbol !== symbol || filing.reportDate !== report.reportDate
    || filing.publishedDay !== report.noticeDate || filing.publishedDay <= filing.reportDate
    || filing.provider !== '巨潮资讯' || filing.edition !== 'plain_report_title' || filing.matchBasis !== 'issuer_period_disclosure_day'
    || typeof filing.id !== 'string' || !idPattern.test(filing.id) || filing.bodyChecked !== false || filing.numericMatchChecked !== false
    || !reportTitle(filing.title, filing.reportDate) || safeOfficialPdf(filing.url)?.fileId !== filing.id) return null;
  const observed = versionTime(filing.observedAt);
  if (observed === null || typeof cutoff !== 'number' || !Number.isFinite(cutoff) || observed > cutoff
    || filing.publishedDay > cnDay(observed)) return null;
  return filing;
}
