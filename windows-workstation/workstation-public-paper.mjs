import {createHash} from 'node:crypto';
import {paperReport} from './workstation-paper.mjs';

// This source reads only the separately validated 50,000-yuan simulation ledger.
const report = await paperReport();
if (!report || report.initialCents !== 5000000) throw Error('Simulation unavailable');
const demo = {
  kind: 'allen-paper-demo-v1', session: report.session, state: report.state,
  asOf: report.closedAt ?? report.markedAt ?? report.openedAt,
  initialCents: report.initialCents, cashCents: report.cashCents, feesCents: report.feesCents,
  marketValueCents: report.marketValueCents, equityCents: report.equityCents, pnlCents: report.pnlCents,
  positions: report.positions.map(p => ({
    symbol: p.symbol, name: p.name, shares: p.shares, askCents: p.askCents,
    grossCents: p.grossCents, feeCents: p.feeCents, priceCents: p.mark?.priceCents ?? null,
    quoteAt: p.mark?.quoteAt ?? null
  }))
};
const content = JSON.stringify(demo, null, 2) + '\n';
if (process.argv[2] === '--sync-check') {
  const url = 'https://raw.githubusercontent.com/460728888-alt/allen-prototype/main/paper-demo.json?t=' + Date.now();
  const response = await fetch(url,{cache:'no-store', signal:AbortSignal.timeout(10000)});
  if (!response.ok) throw Error('Published simulation unavailable: ' + response.status);
  const bytes = Buffer.from(await response.arrayBuffer());
  const old = JSON.parse(bytes.toString('utf8'));
  if (old.kind !== demo.kind || old.session !== demo.session) throw Error('Simulation session mismatch');
  const stable = p => [p.symbol,p.name,p.shares,p.askCents,p.feeCents];
  if (old.positions.some(p => !demo.positions.some(q => JSON.stringify(stable(q)) === JSON.stringify(stable(p))))) throw Error('Published fills disagree');
  const changed = demo.positions.length !== old.positions.length || demo.state !== old.state;
  if ((old.state === 'closed' && changed) || (changed && Date.parse(old.asOf) > Date.parse(demo.asOf))) throw Error('Cannot regress public ledger');
  const sha = createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex');
  console.log(JSON.stringify(changed ? {changed,sha,content} : {changed}));
} else if (process.argv[2] === '--snapshot') {
  process.stdout.write(content);
} else throw Error('Use --snapshot or --sync-check');
