import { readdir, readFile, stat, statfs } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { calendarExpectation } from './allen-prototype/allen-prototype-main/lib/data-contract.js';

export async function activeData(root) {
  try {
    const pointer = JSON.parse(await readFile(join(root,'workstation-private','market-release.json'), 'utf8'));
    if (!/^\d{8}T\d{12}Z$/.test(pointer.release)) throw Error('Invalid market release');
    return join(root, 'workstation-private', 'market-releases', pointer.release, 'data');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return join(root, 'allen-prototype', 'allen-prototype-main', 'data');
  }
}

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
      return {path, name, size:info.size, modifiedAt: info.mtime.toISOString(), time: info.mtimeMs};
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

export function insufficientReasons(stocks) {
  const counts = new Map();
  for (const stock of stocks || []) {
    if (stock.data?.state !== 'insufficient') continue;
    const reasons = Array.isArray(stock.data.reasons) ? stock.data.reasons.filter(r => typeof r === 'string' && r.trim()) : [];
    for (const reason of new Set(reasons.length ? reasons : ['原因待核查'])) counts.set(reason,(counts.get(reason) || 0) + 1);
  }
  return Array.from(counts, ([reason,count]) => ({reason,count})).sort((a,b) => b.count - a.count);
}

async function directionStudy(privateDir, status, version) {
  if (!status?.generatedAt) return null;
  const folder=join(privateDir,'model-audits');
  const key=createHash('sha256').update(status.generatedAt).digest('hex');
  const [study,ledger,names]=await Promise.all([
    readJson(join(folder,'direction-'+version+'-'+key+'.json')),
    readJson(join(folder,'forward-'+version+'-'+status.dataThrough+'.json')),
    readdir(folder).catch(()=>[]),
  ]);
  if (study?.version!==version || study?.batch!==status.generatedAt || study?.origin!==status.dataThrough) return null;
  const prefix='forward-'+version+'-';
  const files=names.filter(n=>n.startsWith(prefix) && /^\d{4}-\d{2}-\d{2}\.scored\.json$/.test(n.slice(prefix.length)));
  const scores=await Promise.all(files.map(n=>readJson(join(folder,n))));
  const live={batches:0,hits:0,rows:0,unscored:0,benchmarkHits:0};
  const liveRanking={origins:0,primary:0,control:0};
  for (const s of scores) {
    if(s?.modelVersion!==version || !Number.isInteger(s.nonflat) || !Number.isInteger(s.hits)) continue;
    live.batches++;live.rows+=s.nonflat;live.hits+=s.hits;live.unscored+=s.unscored;live.benchmarkHits+=s.benchmarkHits;
    if(Number.isFinite(s.ranking?.primary)&&Number.isFinite(s.ranking?.control)){
      liveRanking.origins++;liveRanking.primary+=s.ranking.primary;liveRanking.control+=s.ranking.control;
    }
  }
  if(liveRanking.origins)live.ranking={origins:liveRanking.origins,primary:liveRanking.primary/liveRanking.origins,control:liveRanking.control/liveRanking.origins};
  const period=({start,end,hits,rows,majorityHits})=>({start,end,hits,rows,majorityHits});
  const frozen=ledger?.version===version?{stocks:ledger.stocks,asOf:ledger.asOf,due:ledger.due,origin:ledger.origin}:null;
  if(version!=='breadth-calibrated-v1') {
    const preview=f=>({start:f.start,end:f.end,...f.methods.ensemble});
    const paired=(study.transitionComparison||study.filingComparison)
      ?await readJson(join(folder,'direction-'+version+'-'+key+'.generalization.json')):null;
    const ordering=['conditional-stock-rank-v1','purged-lambdarank-v1'].includes(version)?await readJson(join(folder,'direction-'+version+'-'+key+'.ordering.json')):null;
    return {methods:study.methods,priorHits:study.priorHits,interval:study.interval,
      periods:study.holdouts.map(preview),folds:study.folds.map(preview),archived:study.archived,
      requested:study.requested,historyFrom:study.historyFrom,historyDates:study.historyDates,
      stockMarginCoverage:study.stockMarginCurrent??null,sourceEnds:study.sourceEnds,live,frozen,
      ...(study.filingComparison?{filingComparison:study.filingComparison,filingData:study.filingData}:{}),
      ...(study.transitionComparison?{transitionComparison:study.transitionComparison}:{}),
      ...(ordering?.version===version&&ordering.batch===status.generatedAt?{ordering}:{}),
      ...(study.futuresData?{futuresData:{first:study.futuresData.first,last:study.futuresData.last,sessions:study.futuresData.sessions}}:{}),
      ...(paired?.version===version&&paired.batch===status.generatedAt?{historicalPrecision:paired}:{})};
  }
  return {matched:study.matched,originalHits:study.v2Hits,originalMajority:study.v2MajorityHits,
    archived:study.archived,requested:study.requested,periods:[study.winterTest,study.archiveTest].map(period),
    folds:study.folds.map(period),live,
    frozen};
}

async function pairedDirectionScores(privateDir,prefix='paired-five-') {
  const folder=join(privateDir,'model-audits');
  const names=(await readdir(folder).catch(()=>[])).filter(n=>n.startsWith(prefix) && /^\d{4}-\d{2}-\d{2}\.json$/.test(n.slice(prefix.length)));
  const reports=await Promise.all(names.map(n=>readJson(join(folder,n))));
  const result={batches:0,rows:0,up:0,flat:0,unpaired:0,hits:{}};
  for(const report of reports){
    if(!report?.methods||!Number.isInteger(report.rows))continue;
    result.batches++;result.rows+=report.rows;result.up+=report.up;result.flat+=report.flat;
    result.unpaired+=report.unpaired;
    for(const [name,m] of Object.entries(report.methods))result.hits[name]=(result.hits[name]||0)+m.hits;
  }
  return result;
}

export async function workstationHealth(root, now = new Date()) {
  const data = await activeData(root);
  const privateDir = join(root, 'workstation-private');
  const [calendar, status, market, news, backup, audit, lightgbmAudit, attempt, proof, sync, renewal, entry, entryBanner, forward, settled] = await Promise.all([
    readJson(join(data, 'calendar.json')),
    readJson(join(data, 'status.json')),
    readJson(join(data, 'market.json')),
    readJson(join(root,'allen-prototype','allen-prototype-main','data','local-news.json')),
    newestFile(join(privateDir, 'backups'), /^\d{4}-\d{2}-\d{2}_\d{6}\.zip$/),
    newestFile(join(privateDir, 'model-audits'), /^chronos-\d+T\d+Z\.json$/),
    newestFile(join(privateDir, 'model-audits'), /^lightgbm-\d+T\d+Z\.summary\.json$/),
    readJson(join(privateDir, 'market-attempt.json')),
    readJson(join(privateDir, 'backup-verification.json')),
    readJson(join(privateDir, 'reminder-sync-status.json')),
    readJson(join(privateDir, 'exchange-calendar-status.json')),
    readJson(join(privateDir, 'entry-monitor-status.json')),
    readJson(join(privateDir, 'entry-banner-state.json')),
    newestFile(join(privateDir,'model-audits'),/^forward-five-v2-\d{4}-\d{2}-\d{2}\.json$/),
    newestFile(join(privateDir,'model-audits'),/^forward-five-v2-\d{4}-\d{2}-\d{2}\.scored\.json$/),
  ]);
  const expected = calendarExpectation(calendar, now);
  const auditData = audit ? await readJson(audit.path) : null;
  const lightgbmData = lightgbmAudit ? await readJson(lightgbmAudit.path) : null;
  const frozen=forward?await readJson(forward.path):null;
  const realized=settled?await readJson(settled.path):null;
  const coverage = status?.coverage || {};
  const disk = await statfs(privateDir);
  const stalled = attempt?.state === 'building' && now.getTime() - Date.parse(attempt.updatedAt) > 20 * 60 * 1000;
  const [breadth,crossmarket,margin,stockMargin,adaptive,peer,flow,online,sequence,regime,dist,fund,hit,exposure,filing,transition,pathStudy,curveStudy,rankStudy,trendStudy,boostStudy,voteStudy]=await Promise.all(['breadth-calibrated-v1','crossmarket-nested-v1',
    'crossmarket-margin-v1','stock-margin-nested-v1','crossmarket-adaptive-v1','price-peer-regime-v1','index-session-pressure-v1','online-two-horizon-v1','temporal-stock-market-v1',
    'macro-regime-pooling-v1','macro-return-distribution-v1','domestic-fund-leadership-v1','macro-direction-selection-v1','fixed-market-exposure-v1','filing-calibration-v1','breadth-transition-v1','breadth-path-mixture-v1','if-curve-breadth-v1','conditional-stock-rank-v1','index-trend-rank-v1','purged-lambdarank-v1','matured-market-vote-v1'].map(v=>directionStudy(privateDir,status,v)));
  const [early,earlyCoverage]=await Promise.all(['.json','.coverage.json'].map(suffix=>
    readJson(join(privateDir,'model-audits','historical-breadth-path-mixture-v1'+suffix))));
  const challenge=await readJson(join(privateDir,'model-audits','historical-if-curve-breadth-v1.json'));
  const calendarVersion='calendar-breadth-bag-v1';
  const [calendarStudy, transfer, neuralProgress, calendarForward]=await Promise.all([
    directionStudy(privateDir,status,calendarVersion),
    readJson(join(privateDir,'model-audits','transfer-'+calendarVersion+'.json')),
    readJson(join(privateDir,'model-audits','neural-breadth-shrink-v1','status.json')),
    pairedDirectionScores(privateDir,'paired-calendar-five-'),
  ]);
  const transferSummary=transfer?.version===calendarVersion?Object.entries(transfer.cohorts).map(([name,c])=>({
    name,precision:c.precision,from:c.years[0].start,through:c.years.at(-1).end,pending:transfer.pendingOrigins,
  })):null;
  const [bolt,peerDisclosure]=await Promise.all(['chronos-bolt-direction-v1','peer-disclosure-bag-v1'].map(
    model=>readJson(join(privateDir,'model-audits',model,'status.json'))));
  const boltProgress=bolt?.model==='chronos-bolt-direction-v1'?{
    state:bolt.state,completed:bolt.completedRefits,total:bolt.totalRefits,
    recent:bolt.scores?.recent?.complete===bolt.scores?.recent?.planned?bolt.scores?.recent?.precision:null,
    additional:bolt.scores?.additional?.complete===bolt.scores?.additional?.planned?bolt.scores?.additional?.precision:null,
  }:null;
  const peerProgress=peerDisclosure?.model==='peer-disclosure-bag-v1'?{
    state:peerDisclosure.state,completed:peerDisclosure.completedPasses,folds:peerDisclosure.foldsPerPass,
    currentFold:peerDisclosure.currentFold??null,common:peerDisclosure.scores?.common??null,recent:peerDisclosure.scores?.recent??null,
  }:null;
  const [cadence,vintage]=await Promise.all([
    readJson(join(privateDir,'model-audits','calendar-refit-frequency-v1','status.json')),
    readJson(join(privateDir,'model-audits','vintage-etf-2013','summary.json')),
  ]);
  const cadenceSummary=cadence?.model==='calendar-refit-frequency-v1'?{
    state:cadence.state,completed:cadence.completedDates??0,total:cadence.totalDates??null,groups:cadence.groups??null,
  }:null;
  const vintageSummary=vintage?.[calendarVersion]&&vintage?.['neural-breadth-shrink-v1']?
    [calendarVersion,'neural-breadth-shrink-v1'].map(model=>({model,...vintage[model]})):null;
  const disclosedSummary=(await Promise.all([calendarVersion,'neural-breadth-shrink-v1','calendar-daily'].map(async model=>{
    const report=await readJson(join(privateDir,'model-audits','disclosed-universe-study',model,'results.json'));
    return report?.precision?.rows&&report.completeDates===report.requestedDates?
      {model,precision:report.precision,dates:report.completeDates,coverage:report.coverage}:null;
  }))).filter(Boolean);
  const recovered=await readJson(join(privateDir,'direction-history','missing-price-reconciliation','receipt.json'));
  const recoveryDesign=await readJson(join(privateDir,'direction-history','missing-price-reconciliation','design-v2.json'));
  const recoverySummary=recovered?.outcomes&&recoveryDesign?.missing?{
    enrolled:recoveryDesign.missing.length,
    accepted:recoveryDesign.missing.filter(s=>recovered.outcomes[s]?.accepted).length,
    controls:recoveryDesign.controls.length,passed:recoveryDesign.controls.filter(s=>recovered.outcomes[s]?.accepted).length,
  }:null;
  const factorRecovery=await readJson(join(privateDir,'direction-history','missing-price-reconciliation','sina-multiplicative','receipt-v2.json'));
  const factorSummary=factorRecovery?.outcomes&&recoveryDesign?.missing?{
    enrolled:recoveryDesign.missing.length,accepted:recoveryDesign.missing.filter(s=>factorRecovery.outcomes[s]?.accepted).length,
    controls:recoveryDesign.controls.length,passed:recoveryDesign.controls.filter(s=>factorRecovery.outcomes[s]?.accepted).length,
  }:null;
  const recoveredModels=(await Promise.all([calendarVersion,'neural-breadth-shrink-v1'].map(async model=>{
    const r=await readJson(join(privateDir,'model-audits','reconciled-multiplicative-universe',model,'results.json'));
    return r?.completed===r?.requested&&r?.scores?.all?.rows?{model,dates:r.completed,added:r.addedStocks,
      precision:r.scores.all,newEquities:r.scores.recovered??null}:null;
  }))).filter(Boolean);
  const expandedTransfer=await readJson(join(privateDir,'model-audits','reconciled-etf-transfer','results.json'));
  const stableTransfer=await readJson(join(privateDir,'model-audits','stable-peer-etf-transfer','results.json'));
  const researchForward=await Promise.all(['paired-disclosure-five-','paired-neural-five-','paired-stable-peer-five-'].map(prefix=>pairedDirectionScores(privateDir,prefix)));
  const temporalComparisons=(await Promise.all(['market-analog-pressure-v1','temporal-multihorizon-breadth-v1'].map(async model=>{
    const groups=await Promise.all(['common','recent','annual'].map(async group=>{
      const r=await readJson(join(privateDir,'model-audits',model,group+'-results.json'));
      return Number.isInteger(r?.hits)&&r.rows>0?{group,rows:r.rows,hits:r.hits,netHits:r.netHits}:null;
    }));
    return {model,groups:groups.filter(Boolean)};
  }))).filter(r=>r.groups.length);
  const joint=await readJson(join(privateDir,'model-audits','joint-model-validation','results.json'));
  const jointValidation=joint?.windows===18&&joint.models?.rank?.hits?{
    windows:joint.windows,origins:joint.origins,rows:joint.rows,models:joint.models,
  }:null;
  const stableDir=join(privateDir,'model-audits','stable-peer-disclosure-v2');
  const [stableCommon,stableRecent,stableRuntime]=await Promise.all(['common-results.json','recent-results.json','cross-runtime.json'].map(f=>readJson(join(stableDir,f))));
  const stablePeer=stableCommon?.control?.rows||stableRecent?.control?.rows?{
    common:stableCommon?.control??null,recent:stableRecent?.control??null,crossRuntime:Object.keys(stableRuntime?.folds??{}).length,
  }:null;
  const freshStudies=await Promise.all(['conditional-stock-rank-v1','index-trend-rank-v1','purged-lambdarank-v1','matured-market-vote-v1',calendarVersion].map(async version=>{
    const r=await readJson(join(privateDir,'model-audits','historical-'+version+'.json'));
    if(r?.version!==version)return null;
    return {version,from:r.years[0].start,through:r.years.at(-1).end,origins:r.origins,stocks:r.distinctScoredStocks,
      precision:r.precision,ranking:r.ranking,up:r.years.reduce((sum,p)=>sum+p.methods.ensemble.up,0)};
  }));
  const recentModels=['purged-lambdarank-v1','matured-market-vote-v1'];
  const recent=await Promise.all(recentModels.map(v=>readJson(join(privateDir,'model-audits','recent-seams-'+v+'.json'))));
  const recentComparison=recent.every((r,i)=>r?.version===recentModels[i])&&recent[0].batch===recent[1].batch
    ? recent[0].years.flatMap((period,i)=>{
      const other=recent[1].years[i],control=period.methods.rank_control;
      if(other?.start!==period.start||other.end!==period.end||other.methods.rank_control.rows!==control.rows||
         other.methods.rank_control.up!==control.up||other.methods.rank_control.hits!==control.hits)return [];
      return [{from:period.start,through:period.end,rows:control.rows,up:control.up,control:control.hits,
        boost:period.methods.ensemble.hits,vote:other.methods.ensemble.hits}];
    }):[];
  return {
    checkedAt: now.toISOString(),
    directionStudy:breadth,crossmarketStudy:crossmarket,marginStudy:margin,stockMarginStudy:stockMargin,adaptiveStudy:adaptive,
    peerStudy:peer,flowStudy:flow,onlineStudy:online,sequenceStudy:sequence,pairedDirectionScores:await pairedDirectionScores(privateDir),
    regimeStudy:regime,distributionStudy:dist,fundStudy:fund,hitStudy:hit,exposureStudy:exposure,expandedDirectionScores:await pairedDirectionScores(privateDir,'paired-expanded-five-'),
    macroDirectionScores:await pairedDirectionScores(privateDir,'paired-macro-five-'),
    filingStudy:filing,filingDirectionScores:await pairedDirectionScores(privateDir,'paired-filing-five-'),
    transitionStudy:transition,transitionDirectionScores:await pairedDirectionScores(privateDir,'paired-transition-five-'),
    pathStudy,pathDirectionScores:await pairedDirectionScores(privateDir,'paired-path-five-'),
    curveStudy,curveDirectionScores:await pairedDirectionScores(privateDir,'paired-if-five-'),
    rankStudy,trendStudy,boostStudy,voteStudy,calendarStudy,calendarForward,transferSummary,boltProgress,peerProgress,cadenceSummary,vintageSummary,disclosedSummary,
    recoverySummary,factorSummary,recoveredModels,expandedTransfer:expandedTransfer?.cohorts??null,stableTransfer:stableTransfer?.cohorts??null,
    researchForward,temporalComparisons,jointValidation,stablePeer,
    neuralProgress:neuralProgress?.model==='neural-breadth-shrink-v1'?{
      state:neuralProgress.state,completedRefits:neuralProgress.completedRefits,totalRefits:neuralProgress.totalRefits,
      fullWindows:neuralProgress.fullWindows,plannedWindows:neuralProgress.plannedWindows,score:neuralProgress.fullWindowScores,
    }:null,
    freshStudies:freshStudies.filter(Boolean),recentComparison,
    learnedForward:await pairedDirectionScores(privateDir,'paired-learned-five-'),
    boostDirectionScores:await pairedDirectionScores(privateDir,'paired-boost-five-'),voteDirectionScores:await pairedDirectionScores(privateDir,'paired-vote-five-'),
    rankDirectionScores:await pairedDirectionScores(privateDir,'paired-rank-five-'),trendDirectionScores:await pairedDirectionScores(privateDir,'paired-trend-five-'),
    curveChallenge:challenge?.version==='if-curve-breadth-v1'?{bounds:challenge.bounds,origins:challenge.origins,precision:challenge.precision,
      years:challenge.years.map(p=>({start:p.start,end:p.end,primary:p.methods.ensemble,control:p.methods.previous_breadth}))}:null,
    earlyPathStudy:early?.version==='breadth-path-mixture-v1'?{batch:early.batch,archived:early.archived,later:earlyCoverage?.verifiedLater??early.later,
      unresolved:earlyCoverage?(earlyCoverage.unverified.length+earlyCoverage.missingEarly.length):early.unresolved,origins:early.origins,precision:early.precision,
      years:early.years.map(p=>({start:p.start,end:p.end,primary:p.methods.ensemble,control:p.methods.transition_control}))}:null,
    forwardStudy:frozen?{origin:frozen.origin,due:frozen.due,stocks:frozen.stocks,asOf:frozen.asOf,
      latestScore:realized?{due:realized.due,scored:realized.scored,unscored:realized.unscored,
        hits:realized.hits,nonflat:realized.nonflat}:null}:null,
    entryMonitor:entry ? {checkedAt:entry.checkedAt,phase:entry.phase,state:entry.state,candidates:entry.candidates,
      quoteFailures:entry.quoteFailures,banner:entryBanner?.banner||null,recent:(entry.recent||[]).map(e=>({firstSeen:e.firstSeen,title:e.title,body:e.body}))} : null,
    freeBytes:disk.bavail * disk.bsize,
    publicReminders: {
      state:sync?.state === 'match' && (!expected.verified || sync.expectedThrough !== expected.expected)
        ? 'calendar_unavailable' : sync?.state ?? null,
      checkedAt:sync?.checkedAt ?? null, validUntil:sync?.validUntil ?? null,
      publicProducer:sync?.publicProducer ?? null, publicAsOf:sync?.publicAsOf ?? null,
      publicValidUntil:sync?.publicValidUntil ?? null, publicReadyCount:sync?.publicReadyCount ?? null,
      publisherConfigured:await stat(join(privateDir,'reminder-publisher.dpapi')).then(f => f.isFile(),() => false),
    },
    calendar: {
      verified: expected.verified === true,
      expectedThrough: expected.expected || null,
      sessionState: expected.sessionState || null,
      validThrough: calendar?.validThrough || null,
      renewal: renewal ? {state:renewal.state, year:renewal.target, checkedOn:renewal.checkedOn} : null,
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
      insufficientReasons:marketBatchMatches(status,market) ? insufficientReasons(market.stocks) : [],
      closingCheck: status?.closingCheck || null,
      lastBuild: attempt ? {state:stalled ? 'stalled' : attempt.state, step:attempt.step, expected:attempt.expected} : null,
    },
    news: {
      state: news?.state || 'unavailable',
      generatedAt: news?.generatedAt || null,
      events: Array.isArray(news?.events) ? news.events.length : null,
    },
    backup: {lastModifiedAt: backup?.modifiedAt || null,
      verifiedAt: backup && proof?.archive === backup.name && proof.bytes === backup.size &&
        Math.abs(backup.time - proof.modifiedMs) < 2 ? proof.verifiedAt : null},
    lightgbmAudit: lightgbmData ? {
      currentBatch: lightgbmData.market_generated_at === market?.generatedAt,
      createdAt: lightgbmData.created_at,
      dataThrough: lightgbmData.data_through,
      stocks: lightgbmData.stock_count,
      observations: lightgbmData.test_rows,
      modelError: lightgbmData.model_mae_percentage_points,
      legacyError:lightgbmData.legacy_mae_percentage_points,
      directionRows:lightgbmData.direction_rows, directionHits:lightgbmData.direction_hits,
      oldHits:lightgbmData.legacy_direction_hits, majorityHits:lightgbmData.majority_direction_hits,
      cashFolds:lightgbmData.folds?.filter(f=>f.weight===0).length, foldCount:lightgbmData.folds?.length,
      baselineError: lightgbmData.zero_return_mae_percentage_points,
    } : null,
    audit: auditData ? {
      currentBatch: auditData.market_generated_at === market?.generatedAt,
      stocks: auditData.stock_count, intervalCoverage: auditData.interval_coverage,
      model: auditData.model,
      createdAt: auditData.created_at,
      dataThrough: auditData.snapshot_data_through,
      observations: auditData.observations,
      modelError: auditData.model_mae_pct_of_origin,
      fiveDay:auditData.five_day_research,
      baselineError: auditData.baseline_mae_pct_of_origin,
    } : null,
  };
}
