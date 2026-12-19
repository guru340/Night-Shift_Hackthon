import { useState } from 'react';
import { Activity, Clock3, DatabaseBackup, RotateCcw } from 'lucide-react';
import type { Snapshot } from '../../packages/shared/types.ts';
import { agents, agentState, checkpoint, duration, latest, stamp, title, type ShiftEvent } from './data.ts';
import { Detail, Empty, Panel, Status, Tile } from './ui.tsx';

function EventList({ events }: Readonly<{ events: ShiftEvent[] }>) {
  const [limit, setLimit] = useState(30);
  if (!events.length) return <div className="quiet">No matching events yet.</div>;
  return <div>
    {events.slice(-limit).reverse().map((e, i) => <details className="log-item" key={`${e.timestamp}-${events.length-i}`}>
      <summary><time>{stamp(e.timestamp)}</time><strong>{e.agent}</strong><span>{title(e.action)}</span><Status value={e.status}/></summary>
      <div className="log-body">
        <Detail label="Job"><code>{e.jobId}</code></Detail><Detail label="Stage">{title(e.stage)}</Detail>
        <Detail label="Attempt">{e.attempt}</Detail><Detail label="Duration">{duration(e.duration)}</Detail>
        {e.checkpoint && <Detail label="Checkpoint"><code>{e.checkpoint}</code></Detail>}
        {e.error && <p className="error">{e.error}</p>}
      </div>
    </details>)}
    {events.length > limit && <button className="link m-5" onClick={() => setLimit(limit + 30)}>Show older events</button>}
  </div>;
}

export function Agents({ data }: Readonly<{ data: Snapshot }>) {
  const [filter, setFilter] = useState('');
  const visible = data.events.filter(e => !filter || e.agent === filter);
  return <div className="stack">
    <div className="agent-grid">
      {agents.map(({ name, role, color, icon }) => {
        const { last, status, saved, events } = agentState(data, name);
        const retries = events.filter(e => e.jobId === last?.jobId && e.stage === last?.stage && e.status === 'running').length - 1;
        return <section className="panel agent-card" key={name}>
          <div className="flex items-center justify-between gap-2 flex-wrap"><h2><Tile icon={icon} color={color}/>{name}</h2><Status value={status}/></div>
          <p>{role}</p>
          <Detail label={status === 'running' ? 'Current job' : 'Last job'}><code>{last?.jobId ?? '—'}</code></Detail>
          <Detail label="Last activity">{last ? title(last.action) : '—'}</Detail>
          <Detail label="Duration">{duration(last?.duration)}</Detail>
          <Detail label="Retries">{last ? Math.max(last.attempt - 1, retries, 0) : '—'}</Detail>
          <Detail label="Checkpoint"><code>{saved?.checkpoint ?? '—'}</code></Detail>
          {last?.error && <p className="error">{last.error}</p>}
        </section>;
      })}
    </div>
    <Panel name="Event log" extra={<select aria-label="Filter events by agent" value={filter} onChange={e => setFilter(e.target.value)}>
      <option value="">All agents</option>
      {Array.from(new Set(data.events.map(e => e.agent))).map(name => <option key={name}>{name}</option>)}
    </select>}>
      <EventList events={visible}/>
    </Panel>
  </div>;
}

const stages = [
  ['discover'], ['reproduce'], ['investigate'], ['repair'], ['verify'], ['publish', 'report'],
];

export function Recovery({ data }: Readonly<{ data: Snapshot }>) {
  const [job, setJob] = useState('');
  const jobs = Array.from(new Set(data.events.map(e => e.jobId)));
  const events = data.events.filter(e => !job || e.jobId === job);
  const saved = checkpoint(events);
  const history = events.filter(e => ['failed', 'interrupted', 'recovered'].includes(e.status));
  const resumed = history.filter(e => e.status === 'recovered');
  return <div className="stack">
    <Panel name="Workflow stages" extra={<select aria-label="Filter workflow by job" value={job} onChange={e => setJob(e.target.value)}>
      <option value="">All jobs</option>{jobs.map(id => <option key={id}>{id}</option>)}
    </select>}>
      <div className="stages">
        {stages.map((group, i) => {
          const matches = events.filter(e => group.includes(e.stage));
          const last = latest(matches);
          const status = data.run?.ended && last?.status === 'running' ? 'interrupted' : last?.status ?? 'waiting';
          return <div key={group[0]}>
            <span className="kicker">0{i+1}</span><strong>{group.map(title).join(' + ')}</strong><Status value={status}/>
            <code>{duration(last?.duration)}</code>
          </div>;
        })}
      </div>
    </Panel>
    <div className="split">
      <section className="panel summary-card"><h2><DatabaseBackup/>Latest checkpoint</h2>
        {saved ? <><span>{title(saved.stage)} · {stamp(saved.timestamp)}</span><code>{saved.checkpoint}</code></> : <p>No saved checkpoint for this selection.</p>}
      </section>
      <section className="panel summary-card"><h2><RotateCcw/>Recoveries · {resumed.length}</h2>
        <Detail label="Last recovered">{stamp(resumed.at(-1)?.timestamp)}</Detail>
        <Detail label="Time since checkpoint"><span className="flex items-center gap-2"><Clock3 size={15}/>{duration(resumed.at(-1)?.duration)}</span></Detail>
      </section>
    </div>
    {history.length ? <Panel name="Interruptions and recovery"><EventList events={history}/></Panel> :
      <Empty name="No interruptions recorded" icon={Activity}>Failures and resumed workflows will appear here with their timing and checkpoint details.</Empty>}
  </div>;
}
