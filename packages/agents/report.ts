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

const style = `
:root{color-scheme:dark;--sun:#FACC15;--line:#2C2C32;--dim:#ACACB7}
*{box-sizing:border-box}body{background:#09090B;color:#F4F4F5;margin:0;font:14px/1.65 ui-monospace,Consolas,monospace;overflow-wrap:anywhere}
main{width:min(1100px,92%);margin:auto;padding:2rem 0 4rem}nav,footer,.row{display:flex;align-items:center;gap:1rem;flex-wrap:wrap}
nav{padding-bottom:1rem;border-bottom:1px solid var(--line)}nav strong{margin-right:auto;letter-spacing:.12em}
a{color:var(--sun);text-underline-offset:.28em}a:hover{color:white}header{position:relative;padding:2rem 0;isolation:isolate}
header:after{content:'';z-index:-1;position:absolute;right:0;bottom:0;width:38%;height:90%;opacity:.95;
background:repeating-linear-gradient(transparent 0 6px,#09090B 6px 10px),radial-gradient(circle at 50% 100%,#FB923C,#FACC15 43%,transparent 43.5%)}
h1{font:700 clamp(2.3rem,6vw,4.6rem)/1.1 system-ui,sans-serif;letter-spacing:-.055em;margin:.6rem 0 1rem}
p{margin:.25rem 0;color:var(--dim)}small,dt{color:var(--dim)}small,dt,nav,b{font-size:.77rem;letter-spacing:.07em;text-transform:uppercase}
small,b,nav strong{color:var(--sun)}.stats{display:grid;grid-template-columns:repeat(6,1fr);background:var(--line);gap:1px;border:1px solid var(--line)}
.stats div,article{background:#111114;padding:1.25rem}dl,dd{margin:0}.stats dd{font-size:clamp(1.05rem,1.6vw,1.55rem);font-weight:bold}
aside{margin:1rem 0 2.5rem;padding:1rem 1.25rem;border-left:3px solid var(--sun);background:#FACC150D}aside b{display:block}
h2{font-size:1.12rem;margin:0}h3{margin:0;font-size:1rem}article{margin:1rem 0;border:1px solid var(--line);border-radius:.5rem}
article dl{display:grid;grid-template-columns:minmax(10rem,18%) 1fr;gap:.6rem 1rem;border-top:1px solid var(--line);padding-top:1rem;margin:1rem 0}
footer{font-size:.85rem}summary{cursor:pointer;color:var(--dim)}details{padding-top:.75rem}li{margin:.55rem 0}
@media(max-width:960px){.stats{grid-template-columns:repeat(3,1fr)}header:after{opacity:.18}}
@media(max-width:600px){article dl{grid-template-columns:1fr;gap:.2rem}.stats{grid-template-columns:repeat(2,1fr)}dd{padding-bottom:.6rem}nav strong{width:100%}}
@media print{body,article,.stats div{background:white;color:black}p,small,b,dt,a,nav strong{color:#333}article{break-inside:avoid}header:after{display:none}}`;

function card(f: Finding) {
  const details = facts(f).map(([key, value]) => `<dt>${html(key)}</dt><dd>${html(value)}</dd>`).join('');
  const downloads = links(f).map(([label, url]) => `<a href="${html(url)}" rel="noreferrer">${html(label)}</a>`).join('');
  return `<article id="${html(f.id)}"><div class="row"><b>${html(f.classification)}</b><h3>${html(f.test)}</h3></div>
    <dl>${details}</dl><footer>${downloads}</footer></article>`;
}

function page(view: Snapshot, run: Shift) {
  const metrics = summary(view).map(([key, value]) => `<div><dt>${key}</dt><dd>${html(value)}</dd></div>`).join('');
  const timeline = view.events.map(e => `<li>${html([e.timestamp, e.agent, e.stage, e.status, e.error].filter(Boolean).join(' · '))}</li>`).join('');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>FlakeGuard AI · Morning report</title><style>${style}</style></head>
<body><main><nav><strong>&gt;_ FlakeGuard AI</strong><a href="morning.md">Markdown</a><a href="morning.json">Shift JSON</a></nav>
<header><small>Night shift / handoff</small><h1>Morning report</h1><p>${html(shiftInfo(run))}</p><p>${html(windowInfo(run))}</p></header>
<dl class="stats">${metrics}</dl><aside><b>Next action</b>${html(view.nextAction)}</aside>
<h2>Findings / ${view.findings.length}</h2>${view.findings.map(card).join('') || '<p>No findings recorded.</p>'}
<details><summary>Event log / ${view.events.length}</summary><ol>${timeline}</ol></details></main></body></html>\n`;
}

export async function writeReports(store: Store, view: Snapshot): Promise<string> {
  const data = sanitized(view);
  const run = data.run;
  if (!run || !safeId.test(run.id)) throw new Error('A valid shift is required to write reports');
  const names = new Set(['morning']);
  for (const { id } of data.findings) {
    if (!safeId.test(id) || names.has(id.toLowerCase())) throw new Error('Invalid or duplicate evidence filename');
    names.add(id.toLowerCase());
  }
  const output = directory(directory(store.root, 'reports'), run.id);
  const write = (file: string, body: string) => writeFileAtomically(join(output, file), body);
  const json = (record: Finding | Snapshot) => JSON.stringify(record, null, 2) + '\n';
  for (const finding of data.findings) await write(`${finding.id}.json`, json(finding));
  await write('morning.json', json(data));
  await write('morning.md', markdown(data, run));
  await write('morning.html', page(data, run));
  return `reports/${run.id}/morning.html`;
}
