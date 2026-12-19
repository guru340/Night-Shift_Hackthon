import { join } from 'node:path';
import { writeFileAtomically } from '@future-agi/omega-memory';
import { directory, redact, type Store } from '../persistence/store.ts';
import type { Attempt, Batch, Finding, Gate, Settings, Shift, Snapshot } from '../shared/types.ts';

// Gate results are scoped to one head by Cloud.gate. Never borrow an earlier attempt's result.
function gateOf(attempt?: Attempt): Gate['status'] {
  if (attempt?.commit && attempt.pr && attempt.commit !== attempt.pr.sha) return 'UNAVAILABLE';
  return attempt?.gate?.status ?? 'UNAVAILABLE';
}

function trust(attempt?: Attempt) {
  if (!attempt) return 'Not attempted';
  if (attempt.localVerified !== true) return 'Local verification incomplete';
  switch (gateOf(attempt)) {
    case 'PASSED': return attempt.gate?.issues.length === 0 ? 'Verified' : 'Open Sonar issues';
    case 'PENDING': return 'Gate pending';
    case 'FAILED': return 'Gate failed';
    default: return 'Gate unavailable';
  }
}

function nextAction(run: Shift | undefined, findings: Finding[], metrics: Snapshot['metrics']) {
  if (!run) return 'Start a shift to collect test evidence.';
  if (findings.some(f => f.trust === 'Open Sonar issues' || f.trust === 'Gate failed')) {
    return 'Review Sonar findings before accepting the repair.';
  }
  if (findings.some(f => f.trust === 'Gate pending')) return 'Wait for Sonar analysis of the current PR head, then recheck.';
  if (findings.some(f => f.trust === 'Gate unavailable')) return 'Check Sonar access and analysis availability; local results alone are not verification.';
  if (metrics.reviews) return 'Review flagged tests and their evidence.';
  if (metrics.prs) return 'Review the pull requests and required checks before merging.';
  if (findings.some(f => f.classification !== 'passing')) return 'Inspect the findings and reproduce unresolved failures.';
  if (!run.ended) return 'Check shift progress and the event log.';
  return metrics.executions ? 'Review the recorded results before the next shift.' : 'Check the event log; no test executions were recorded.';
}

function executions(findings: Finding[]) {
  let total = 0;
  const baselines = new Set<string>();
  for (const finding of findings) {
    if (finding.baseline && !baselines.has(finding.sha)) {
      baselines.add(finding.sha);
      total += finding.baseline.results.length;
    }
    for (const batch of finding.before) total += batch.results.length;
    for (const attempt of finding.attempts) {
      for (const batch of attempt.after) total += batch.results.length;
      total += attempt.suite?.results.length ?? 0;
    }
  }
  return total;
}

// Redact values, not the serialized document: quotes and delimiters must survive intact.
function clean(text: string) {
  return redact(text.replace(/https?:\/\/[^\s/]+@/gi, '[redacted]@')
    .replace(/https:\/\/[^\s/]+\/api\/webhooks\/\S+/gi, '[redacted]')
    .replace(/((?:password|secret|token|api[_-]?key)["']?\s*[:=]\s*)["'][^"'\r\n]*["']/gi, '$1[redacted]'));
}

function sanitized<T>(data: T): T {
  return JSON.parse(JSON.stringify(data, (_, value) => typeof value === 'string' ? clean(value) : value));
}

export function snapshot(store: Store, settings: Settings, run?: Shift): Snapshot {
  const events = run ? store.events(run.id) : [];
  const findings = (run ? store.list<Finding>(`findings:${run.id}`) : []).map(f => ({ ...f, trust: trust(f.attempts.at(-1)) }));
  const heads = findings.map(f => f.attempts.at(-1)).filter(a => a?.gate || a?.localVerified);
  const states = new Set(heads.map(gateOf));
  const priority: Gate['status'][] = ['FAILED', 'UNAVAILABLE', 'PENDING', 'PASSED'];
  const prs = new Set(findings.flatMap(f => f.attempts.flatMap(a => a.pr ? [a.pr.number] : [])));
  const metrics: Snapshot['metrics'] = {
    executions: executions(findings), flaky: findings.filter(f => f.classification === 'flaky').length,
    verified: findings.filter(f => f.trust === 'Verified').length, prs: prs.size,
    reviews: findings.filter(f => f.review).length, gate: priority.find(status => states.has(status)) ?? 'UNAVAILABLE',
  };
  return sanitized({ run, events, findings, metrics, settings, nextAction: nextAction(run, findings, metrics) });
}

function results(batches: Batch[], test?: string) {
  const observations = batches.flatMap(b => b.results).filter(r => !test || r.test === test);
  const passed = observations.filter(r => r.passed).length;
  const incomplete = batches.filter(b => !b.ok || b.error || !b.results.length).length;
  const counts = `${observations.length} observed · ${passed} passed · ${observations.length - passed} failed`;
  return incomplete ? `${counts} · ${incomplete} incomplete batches` : counts;
}

function coverage(batch?: Batch) {
  return batch?.coverage == null ? 'unavailable' : `${batch.coverage.toFixed(2)}%`;
}

function suite(batch?: Batch) {
  return batch ? `${results([batch])} · line coverage ${coverage(batch)}` : 'not recorded';
}

function verification(a: Attempt) {
  return `Local: ${a.localVerified ? 'passed' : 'not verified'} · Sonar: ${gateOf(a)}` +
    (a.gate ? ` · ${a.gate.issues.length} reported issues` : '');
}

const safeId = /^[\w-][\w.-]*$/;
function https(value?: string, origin?: string) {
  if (!value || !URL.canParse(value) || /[^\w.:/?&=%-]/.test(value)) return;
  const url = new URL(value);
  if (url.protocol !== 'https:' || (origin && url.origin !== origin) || clean(value) !== value) return;
  return url;
}

function reportLink(run: Shift, finding: Finding) {
  const base = https(process.env.REPORT_BASE_URL);
  if (!base || base.search || !safeId.test(run.id) || !safeId.test(finding.id)) return '';
  const root = base.href.replace(/\/$/, '');
  const reports = root.endsWith('/reports') ? root : `${root}/reports`;
  return `\n\n[Morning report](${reports}/${run.id}/morning.html#${finding.id})`;
}

// A PR is public and may be read by automation. Only publish constrained identifiers,
// measured values and fixed language, never code, traces, comments or provider messages.
export function pullBody(finding: Finding, run: Shift): string {
  const { diagnosis, test, file, sha, baseline, attempts } = finding;
  const selector = /^[\w.$]+#[\w$]+$/.test(test) ? test : 'selector withheld';
  const source = /^src\/test\/java\/[\w$./-]+\.java$/.test(file) ? file : 'path withheld';
  const revision = /^[a-f\d]{7,64}$/i.test(sha) ? sha : 'revision unavailable';
  const confidence = ['low', 'medium', 'high'].includes(diagnosis?.confidence ?? '') ? diagnosis?.confidence : 'unknown';
  const asyncWait = diagnosis?.strategy === 'async';
  const rows = [
    '## FlakeGuard AI · repair evidence', '',
    `\`${selector}\` in \`${source}\` · base \`${revision}\``, '',
    `- Classification: ${finding.classification} · ${trust(attempts.at(-1))}`,
    `- Before: ${results(finding.before, test)}`,
    `- Baseline suite: ${suite(baseline)}`,
    `- Hypothesis: ${asyncWait ? 'a fixed sleep may expire before asynchronous work completes' : 'requires manual investigation'} (confidence: ${confidence}).`,
    `- Risk: ${diagnosis?.risk === 'low' ? 'low' : 'review required'}. ${asyncWait ? 'Inspect the completion signal, timeout and original assertion.' : 'Check the diff and assertion semantics.'}`,
  ];
  for (const a of attempts) {
    rows.push('', `### Attempt ${a.number}`, `- After: ${results(a.after, test)}`, `- Full suite: ${suite(a.suite)}`,
      `- ${verification(a)}`, `- ${trust(a)}${a.error ? ' · an error was recorded' : ''}`);
  }
  rows.push('', '**Uncertainty:** A finite sample cannot prove the flake is gone or establish its root cause. Review the diff and required CI checks.');
  return clean(rows.join('\n') + reportLink(run, finding));
}

function html(text: string) {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

function code(text: string) {
  return '`' + text.replaceAll('`', 'ˋ').replace(/\s+/g, ' ').replaceAll('@', '＠') + '`';
}

type Fact = [string, string];
function facts(f: Finding): Fact[] {
  const rows: Fact[] = [
    ['Status', `${f.status} · ${f.trust}`], ['Source', `${f.file} · ${f.sha}`],
    ['Before', results(f.before, f.test)], ['Baseline suite', suite(f.baseline)],
  ];
  const d = f.diagnosis;
  if (d) rows.push(['Hypothesis', d.hypothesis], ['Assessment', `${d.confidence} confidence · risk: ${d.risk}`], ['Proposed change', d.solution]);
  if (f.review) rows.push(['Review', f.review]);
  for (const a of f.attempts) {
    rows.push([`Attempt ${a.number}`, `${a.branch} · ${a.commit ?? a.pr?.sha ?? 'no commit recorded'}`],
      ['After', results(a.after, f.test)], ['Full suite', suite(a.suite)], ['Verification', verification(a)]);
    if (a.pr) rows.push(['Pull request', `#${a.pr.number} · ${a.ready ? 'ready for review' : 'readiness not confirmed'}`]);
    if (a.gate?.reason) rows.push(['Gate detail', a.gate.reason]);
    for (const issue of a.gate?.issues ?? []) rows.push(['Sonar issue', issue]);
    if (a.error) rows.push(['Error', a.error]);
  }
  return rows;
}

function links(f: Finding): Fact[] {
  const items: Fact[] = [['Evidence JSON', `${f.id}.json`]];
  for (const a of f.attempts) {
    const pr = https(a.pr?.url, 'https://github.com');
    const gate = https(a.gate?.url, 'https://sonarcloud.io');
    if (pr) items.push([`PR #${a.pr?.number}`, pr.href]);
    if (gate) items.push([`Sonar · ${a.number}`, gate.href]);
  }
  return items;
}

function summary({ metrics: m }: Snapshot): Fact[] {
  return [['Executions', String(m.executions)], ['Flaky', String(m.flaky)], ['Verified', String(m.verified)],
    ['PRs', String(m.prs)], ['Reviews', String(m.reviews)], ['Sonar gate', m.gate]];
}

function shiftInfo(run: Shift) {
  return `${run.settings.repository} · ${run.settings.branch} · ${run.mode} · ${run.status} · ${run.id}`;
}

function windowInfo(run: Shift) {
  return `${run.started} → ${run.ended ?? 'no end recorded'} · ${run.settings.timezone} · ${run.settings.dryRun ? 'dry run' : 'live mode'}`;
}

function markdown(view: Snapshot, run: Shift) {
  const lines = ['# FlakeGuard AI · Morning report', '', code(shiftInfo(run)), '', code(windowInfo(run)), '',
    ...summary(view).map(([label, value]) => `- ${label}: ${value}`), '', `**Next action:** ${code(view.nextAction)}`, '',
    '[Full shift JSON](morning.json) · [HTML report](morning.html)'];
  if (!view.findings.length) lines.push('', 'No findings recorded.');
  for (const f of view.findings) {
    lines.push('', `## ${code(f.test)} · ${code(f.classification)}`, '',
      ...facts(f).map(([label, value]) => `- **${label}:** ${code(value)}`), '',
      links(f).map(([label, link]) => `[${label}](${link})`).join(' · '));
  }
  return lines.join('\n') + '\n';
}
