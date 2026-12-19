import { useEffect, useState } from 'react';
import { ArrowRight, BadgeCheck, CircleAlert, Clock3, DatabaseBackup, FlaskConical, GitPullRequest, ListChecks, MoonStar, ShieldCheck, Timer } from 'lucide-react';
import type { Snapshot } from '../../packages/shared/types.ts';
import { agents, agentState, checkpoint, clock, duration, stamp, title } from './data.ts';
import { Landscape } from './Landscape.tsx';
import { Panel, Status, Tile } from './ui.tsx';

function Elapsed({ start, end }: Readonly<{ start: string; end?: string }>) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (end) return;
    const interval = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(interval);
  }, [end]);
  return <>{clock((end ? Date.parse(end) : now) - Date.parse(start))}</>;
}

const metrics = [
  { label: 'Test executions', key: 'executions', icon: FlaskConical, color: 'blue', page: 'investigation' },
  { label: 'Flaky tests', key: 'flaky', icon: CircleAlert, color: 'yellow', page: 'investigation' },
  { label: 'Verified fixes', key: 'verified', icon: BadgeCheck, color: 'green', page: 'repair' },
  { label: 'Pull requests', key: 'prs', icon: GitPullRequest, color: 'purple', page: 'repair' },
  { label: 'Pending reviews', key: 'reviews', icon: ListChecks, color: 'orange', page: 'report' },
] as const;

function Hero({ data }: Readonly<{ data: Snapshot }>) {
  const { run } = data;
  const settings = run?.settings ?? data.settings;
  return <section className="panel hero">
    <Landscape />
    <div className="hero-content">
      <div className="flex items-center gap-3 flex-wrap">
        <span className="kicker accent"><MoonStar size={17}/>Night shift</span>
        <Status value={run?.status ?? 'Standby'} />
        {settings.dryRun && <span className="tag">Dry run</span>}
      </div>
      {run ? <div className="elapsed"><strong><Elapsed start={run.started} end={run.ended}/></strong> elapsed</div> :
        <h2>Waiting for the next shift</h2>}
      <div className="hero-meta">
        {run ? <><span><Clock3/>Started {stamp(run.started)}</span><span><Timer/>{run.ended ? 'Ended' : 'Deadline'} {stamp(run.ended ?? run.deadline)}</span></> :
          <span><Clock3/>{settings.start} – {settings.end} · {settings.timezone}</span>}
      </div>
    </div>
  </section>;
}

export function Overview({ data }: Readonly<{ data: Snapshot }>) {
  const saved = checkpoint(data.events);
  const rows = agents.map(agent => ({ ...agent, ...agentState(data, agent.name) }));
  const active = rows.filter(row => row.status === 'running').length;
  return <div className="stack">
    <Hero data={data}/>
    <div className="metrics">
      {metrics.map(({ label, key, icon, color, page }) => <a className="panel metric" href={`#${page}`} key={key}>
        <div><span>{label}</span><strong>{data.metrics[key].toLocaleString()}</strong></div>
        <Tile color={color} icon={icon}/>
      </a>)}
    </div>
    <div className="overview-grid">
      <Panel name="Agent activity" extra={<a className="link" href="#agents">Live monitor <ArrowRight size={15}/></a>}>
        <div className="agent-caption"><span>{active} of {agents.length} active</span><span>Last duration</span><span>Status</span></div>
        {rows.map(({ name, icon, color, last, status }) => <div className="agent-line" key={name}>
          <div className="flex items-center gap-3"><Tile icon={icon} color={color}/><strong>{name}</strong></div>
          <code>{duration(last?.duration)}</code><Status value={status}/>
        </div>)}
      </Panel>
      <div className="stack overview-side">
        <section className="panel summary-card">
          <h2><ShieldCheck/>Quality gate</h2>
          <div className="flex gap-3 items-center justify-between flex-wrap"><span>SonarQube Cloud</span><Status value={data.metrics.gate}/></div>
        </section>
        <section className="panel summary-card">
          <h2><DatabaseBackup/>Latest checkpoint</h2>
          {saved ? <><div>{title(saved.stage)} · {stamp(saved.timestamp)}</div><code className="truncate" title={saved.checkpoint ?? ''}>{saved.checkpoint}</code></> :
            <p>No checkpoints saved yet.</p>}
          <a className="link" href="#recovery">Workflow recovery <ArrowRight size={15}/></a>
        </section>
        <section className="panel summary-card next-action">
          <h2><ArrowRight/>Next action</h2><p>{data.nextAction}</p>
          {data.run?.ended && <a className="link" href="#report">Morning report <ArrowRight size={15}/></a>}
        </section>
      </div>
    </div>
  </div>;
}
