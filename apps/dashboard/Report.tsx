import { ArrowRight, Download, Sunrise } from 'lucide-react';
import type { Snapshot } from '../../packages/shared/types.ts';
import { duration, passRate, stamp } from './data.ts';
import { Landscape } from './Landscape.tsx';
import { Detail, Panel, Status } from './ui.tsx';

export function Report({ data }: Readonly<{ data: Snapshot }>) {
  const { metrics, run, findings, events } = data;
  const reviews = findings.filter(f => f.review);
  const failures = events.filter(e => e.error || e.status === 'failed');
  const recoveries = events.filter(e => e.status === 'recovered');
  const repaired = findings.filter(f => f.attempts.length);
  const end = run?.ended ? stamp(run.ended) : run?.status;
  return <div className="stack">
    <section className="panel hero report-hero">
      <Landscape sunrise/>
      <div className="hero-content">
        <span className="kicker accent"><Sunrise size={18}/>Sunrise summary</span>
        <h2>Good morning<span className="accent">_</span></h2>
        <p>{run ? `> ${stamp(run.started)} → ${end}` : '> Waiting for the first shift.'}</p>
      </div>
    </section>
    <div className="flex gap-3 justify-between flex-wrap items-center">
      <div className="flex items-center gap-3"><h2>Shift summary</h2>{run && <Status value={run.status}/>}</div>
      <div className="flex items-center flex-wrap gap-2">
        {['html', 'markdown', 'json'].map(format => <a key={format} className="button" aria-disabled={!run}
          href={run ? `/api/report/${format}` : undefined} download><Download size={15}/>{format === 'markdown' ? 'MD' : format.toUpperCase()}</a>)}
      </div>
    </div>
    <div className="split">
      <Panel name="Test outcomes">
        <div className="panel-body stack-small">
          <Detail label="Test executions">{metrics.executions}</Detail><Detail label="Flaky tests">{metrics.flaky}</Detail>
          <Detail label="Verified fixes">{metrics.verified}</Detail><Detail label="Pull requests">{metrics.prs}</Detail>
          <Detail label="Quality gate"><Status value={metrics.gate}/></Detail>
        </div>
      </Panel>
      <Panel name="Repair impact">
        <div className="panel-body stack-small">
          <Detail label="Before repair">{passRate(repaired, false)}</Detail><Detail label="Latest attempt">{passRate(repaired, true)}</Detail>
          <p className="hint">Observed runs for tests with a repair attempt.</p>
          <Detail label="Recovered workflows">{recoveries.length}</Detail>
          <Detail label="Last recovery time">{duration(recoveries.at(-1)?.duration)}</Detail>
        </div>
      </Panel>
    </div>
    <div className="split">
      <Panel name={`Failed operations · ${failures.length}`}>
        <div className="panel-body stack-small scroll-list">
          {!failures.length && <p className="hint">No failed operations recorded.</p>}
          {failures.map(e => <div key={`${e.timestamp}-${e.jobId}-${e.action}`}>
            <strong>{e.agent} · {e.stage}</strong><p className="error">{e.error ?? e.status}</p>
          </div>)}
        </div>
      </Panel>
      <Panel name={`Pending reviews · ${metrics.reviews}`}>
        <div className="panel-body stack-small scroll-list">
          {!reviews.length && <p className="hint">No tests flagged for review.</p>}
          {reviews.map(f => <div key={f.id}><a className="link" href={`#investigation/${encodeURIComponent(f.id)}`}>{f.test}</a><p>{f.review}</p></div>)}
        </div>
      </Panel>
    </div>
    <section className="panel summary-card next-action"><h2><ArrowRight/>Next action</h2><p>{data.nextAction}</p></section>
  </div>;
}
