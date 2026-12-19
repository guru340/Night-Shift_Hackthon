import { useState } from 'react';
import { ArrowRight, GitCompareArrows, ScanSearch, ShieldCheck, Wrench } from 'lucide-react';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import type { Attempt, Batch, Finding, Snapshot } from '../../packages/shared/types.ts';
import { duration, executions, passRate, title } from './data.ts';
import { Detail, Empty, External, Panel, Status } from './ui.tsx';

type Timeline = ReturnType<typeof executions>;
function RunChart({ runs }: Readonly<{ runs: Timeline }>) {
  const points = runs.map(run => ({ run: run.run, [run.status]: run.duration }));
  return <div className="chart">
    <ResponsiveContainer width="100%" height="100%">
      <BarChart data={points} margin={{ top: 5, right: 6, bottom: 2, left: -10 }}>
        <CartesianGrid vertical={false} stroke="#2b2b34"/>
        <XAxis dataKey="run" axisLine={false} tickLine={false} tickMargin={9}/>
        <YAxis unit="ms" axisLine={false} tickLine={false} tickMargin={5}/>
        <Tooltip cursor={{ fill: '#ffffff08' }} contentStyle={{ background: '#15151b', borderColor: '#393943', borderRadius: 8 }} labelFormatter={value => `Run ${value}`} />
        <Bar dataKey="Passed" unit=" ms" stackId="runs" fill="#22c55e" maxBarSize={38} radius={4} isAnimationActive={false}/>
        <Bar dataKey="Failed" unit=" ms" stackId="runs" fill="#ef4444" maxBarSize={38} radius={4} isAnimationActive={false}/>
      </BarChart>
    </ResponsiveContainer>
  </div>;
}

function Investigation({ finding }: Readonly<{ finding: Finding }>) {
  const { diagnosis, before, test } = finding;
  const runs = executions(before, test);
  const observed = runs.filter(r => r.status !== 'Unknown').length;
  const failed = runs.filter(r => r.status === 'Failed').length;
  const [index, setIndex] = useState<number>();
  const active = runs[index ?? -1] ?? runs.find(r => r.trace) ?? runs.at(-1);
  return <>
    <div className="split">
      <Panel name="Failure frequency" extra={<Status value={finding.classification}/>}>
        <div className="panel-body">
          <div className="frequency">{observed ? `${Math.round(100 * failed / observed)}%` : '—'} <span>{failed} failures in {observed} observed runs</span></div>
          {observed > 0 && <RunChart runs={runs}/>}
          <p className="hint">Execution time by run · before repair</p>
        </div>
      </Panel>
      <Panel name="Diagnosis">
        <div className="panel-body stack-small">
          {diagnosis ? <><p>{diagnosis.hypothesis}</p>
            <Detail label="Confidence">{title(diagnosis.confidence)}</Detail><Detail label="Risk">{title(diagnosis.risk)}</Detail>
            <Detail label="Strategy">{title(diagnosis.strategy)}</Detail><p>{diagnosis.solution}</p>
          </> : <p className="hint">No diagnosis has been recorded for this test.</p>}
        </div>
      </Panel>
    </div>
    <Panel name="Run history" extra={<span className="hint">Select a run to inspect its trace</span>}>
      <div className="panel-body stack-small">
        <div className="flex flex-wrap gap-2">
          {runs.map((r,i) => <button className="run-button" aria-pressed={active === r} key={r.run} onClick={() => setIndex(i)}>
            #{r.run} <Status value={r.status}/> {duration(r.duration)}
          </button>)}
        </div>
        {active ? <>
          <h3>Run {active.run} · Stack trace</h3>
          {active.trace ? <pre className="trace">{active.trace}</pre> : <p className="hint">This run has no stack trace.</p>}
          <Detail label="Conditions"><code>{active.batch.conditions || 'Not recorded'}</code></Detail>
        </> : <p className="hint">Waiting for reproduction results.</p>}
      </div>
    </Panel>
  </>;
}

function suiteResult(batch?: Batch) {
  if (!batch) return 'Not recorded';
  if (!batch.ok || batch.error) return batch.error ?? 'Incomplete';
  const passed = batch.results.filter(r => r.passed).length;
  const coverage = batch.coverage == null ? 'No coverage' : `${batch.coverage.toFixed(2)}% coverage`;
  return `${passed}/${batch.results.length} passed · ${coverage}`;
}

function Trust({ finding, attempt }: Readonly<{ finding: Finding; attempt: Attempt }>) {
  const { gate, pr, commit } = attempt;
  const mismatch = pr && commit && pr.sha !== commit;
  const status = mismatch ? 'UNAVAILABLE' : gate?.status ?? 'UNAVAILABLE';
  return <Panel name="Why should I trust this fix?" extra={<ShieldCheck size={19} className="accent"/>}>
    <div className="panel-body stack-small">
      {finding.diagnosis && <p>{finding.diagnosis.hypothesis} {finding.diagnosis.solution}</p>}
      {finding.diagnosis?.evidence.map(line => <code key={line}>{line}</code>)}
      <Detail label="Local verification">{attempt.localVerified ? 'Passed' : 'Not verified'}</Detail>
      <Detail label="SonarQube gate"><Status value={status}/></Detail>
      {mismatch && <p className="error">The pull request head does not match this commit.</p>}
      {gate?.reason && <p>{gate.reason}</p>}
      {gate?.issues.map(issue => <p className="error" key={issue}>{issue}</p>)}
      {gate?.url && <External url={gate.url}>View SonarQube analysis</External>}
    </div>
  </Panel>;
}

function Repair({ finding }: Readonly<{ finding: Finding }>) {
  const [number, setNumber] = useState<number>();
  const attempt = finding.attempts.find(a => a.number === number) ?? finding.attempts.at(-1);
  if (!attempt) return <Empty name="No repair attempted" icon={Wrench}>Inspect the test diagnosis and review notes before making changes.</Empty>;
  const { pr } = attempt;
  return <>
    <Panel name="Repair attempts" extra={<select aria-label="Repair attempt" value={attempt.number} onChange={e => setNumber(Number(e.target.value))}>
      {finding.attempts.map(a => <option key={a.number} value={a.number}>Attempt {a.number} of {finding.attempts.length}</option>)}
    </select>}>
      <div className="panel-body stack-small">
        <Detail label="Branch"><code>{attempt.branch}</code></Detail>
        {attempt.commit && <Detail label="Commit"><code>{attempt.commit}</code></Detail>}
        <Detail label="Pull request">{pr ? <External url={pr.url}>#{pr.number} · {attempt.ready ? 'Ready for review' : 'Draft'}</External> : 'Not published'}</Detail>
        {attempt.error && <p className="error">{attempt.error}</p>}
      </div>
    </Panel>
    <section className="panel comparison">
      <div className="split">
        <div><h3>Original</h3><pre>{attempt.original ?? 'Original source not available.'}</pre></div>
        <div><h3>Repaired</h3><pre>{attempt.repaired ?? 'No repaired source recorded.'}</pre></div>
      </div>
      {attempt.diff && <details><summary><GitCompareArrows size={17}/>Unified diff</summary><pre>{attempt.diff}</pre></details>}
    </section>
    <div className="split">
      <Panel name="Verification results">
        <div className="panel-body stack-small">
          <Detail label="Before">{passRate([finding], false)}</Detail>
          <Detail label="After">{passRate([{ ...finding, attempts: [attempt] }], true)}</Detail>
          <Detail label="Baseline suite">{suiteResult(finding.baseline)}</Detail>
          <Detail label="Repaired suite">{suiteResult(attempt.suite)}</Detail>
          {executions(attempt.after, finding.test).map(run => <details key={run.run}>
            <summary>Run {run.run} · {run.status} · {duration(run.duration)}</summary>
            <pre>{run.trace || run.batch.conditions || 'No trace recorded.'}</pre>
          </details>)}
        </div>
      </Panel>
      <Trust finding={finding} attempt={attempt}/>
    </div>
  </>;
}

export function Findings({ data, repair, selected }: Readonly<{ data: Snapshot; repair: boolean; selected?: string }>) {
  const { findings } = data;
  const preferred = repair ? findings.find(f => f.attempts.length) : findings.find(f => f.classification === 'flaky');
  const finding = findings.find(f => f.id === selected) ?? preferred ?? findings[0];
  if (!finding) return repair ?
    <Empty icon={Wrench} name="No repairs to review">When a repair is attempted, compare the original source, proposed change and verification evidence here.</Empty> :
    <Empty icon={ScanSearch} name="No tests to investigate">The Scout agent will list discovered tests here as reproduction results arrive.</Empty>;
  const id = encodeURIComponent(finding.id);
  return <div className="stack">
    <section className="panel panel-body stack-small">
      <div className="flex flex-wrap items-center gap-3 justify-between">
        <label className="kicker" htmlFor="test">Test · {findings.length} findings</label>
        <a className="link" href={`#${repair ? 'investigation' : 'repair'}/${id}`}>{repair ? 'Test investigation' : 'Repair center'} <ArrowRight size={15}/></a>
      </div>
      <select id="test" className="test-select" value={finding.id} onChange={e => {
        location.hash = `${repair ? 'repair' : 'investigation'}/${encodeURIComponent(e.target.value)}`;
      }}>
        {findings.map(f => <option key={f.id} value={f.id}>{f.test} · {title(f.classification)}</option>)}
      </select>
      <code>{(data.run?.settings ?? data.settings).repository} @ {finding.sha.slice(0, 8)} / {finding.file}</code>
      <div className="flex items-center gap-2 flex-wrap"><Status value={finding.status}/>{repair && finding.trust && <Status value={finding.trust}/>}</div>
      {finding.review && <p className="warning">Review: {finding.review}</p>}
    </section>
    {repair ? <Repair key={finding.id} finding={finding}/> : <Investigation key={finding.id} finding={finding}/>}
  </div>;
}
