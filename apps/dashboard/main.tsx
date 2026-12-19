import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Activity, GitBranch, History, LayoutDashboard, Menu, Radio, RefreshCw, ScanSearch, Settings2, Sunrise, Wrench, X } from 'lucide-react';
import type { Settings, Snapshot } from '../../packages/shared/types.ts';
import { Agents, Recovery } from './Operations.tsx';
import { Overview } from './Overview.tsx';
import { Preferences } from './Settings.tsx';
import { Report } from './Report.tsx';
import { Empty } from './ui.tsx';
import './style.css';

const Findings = lazy(async () => ({ default: (await import('./Findings.tsx')).Findings }));
const pages = [
  { id: 'overview', name: 'Overview', icon: LayoutDashboard },
  { id: 'agents', name: 'Live Agent Monitor', icon: Activity },
  { id: 'investigation', name: 'Test Investigation', icon: ScanSearch },
  { id: 'repair', name: 'Repair Center', icon: Wrench },
  { id: 'recovery', name: 'Workflow Recovery', icon: History },
  { id: 'report', name: 'Morning Report', icon: Sunrise },
  { id: 'settings', name: 'Settings', icon: Settings2 },
];

function useSnapshot() {
  const [data, setData] = useState<Snapshot>();
  const [connection, setConnection] = useState('Connecting');
  useEffect(() => {
    const initial = new AbortController();
    fetch('/api/state', { signal: initial.signal, cache: 'no-store' }).then(async response => {
      if (!response.ok) throw new Error('State unavailable');
      const snapshot: Snapshot = await response.json();
      setData(current => current ?? snapshot);
    }).catch(() => { if (!initial.signal.aborted) setConnection('Reconnecting'); });
    const source = new EventSource('/api/events');
    source.onmessage = event => {
      initial.abort();
      setData(JSON.parse(event.data));
      setConnection('Live updates');
    };
    source.onerror = () => setConnection('Reconnecting');
    return () => { initial.abort(); source.close(); };
  }, []);
  function onSaved(settings: Settings) {
    setData(current => current && { ...current, settings });
  }
  return { data, connection, onSaved };
}

function Content({ data, page, selected, onSaved }: Readonly<{
  data: Snapshot; page: string; selected?: string; onSaved: (settings: Settings) => void;
}>) {
  switch (page) {
    case 'agents': return <Agents data={data} key={data.run?.id}/>;
    case 'investigation': case 'repair': return <Findings data={data} repair={page === 'repair'} selected={selected}/>;
    case 'recovery': return <Recovery data={data} key={data.run?.id}/>;
    case 'report': return <Report data={data}/>;
    case 'settings': return <Preferences settings={data.settings} onSaved={onSaved}/>;
    default: return <Overview data={data}/>;
  }
}

function App() {
  const [hash, setHash] = useState(location.hash);
  const dialog = useRef<HTMLDialogElement>(null);
  const [route, selected] = hash.slice(1).split('/');
  const page = pages.find(p => p.id === route) ?? pages[0];
  const { data, connection, onSaved } = useSnapshot();
  const target = page.id === 'settings' ? data?.settings : data?.run?.settings ?? data?.settings;
  useEffect(() => {
    function navigate() {
      setHash(location.hash);
      window.scrollTo(0, 0);
    }
    window.addEventListener('hashchange', navigate);
    return () => window.removeEventListener('hashchange', navigate);
  }, []);
  useEffect(() => { document.title = `${page.name} · FlakeGuard AI`; }, [page]);
  const navigation = <div className="sidebar">
    <div className="brand"><img src="/shield.svg" width="33" height="37" alt=""/><span>FlakeGuard <b>AI</b></span></div>
    <p className="tagline">Autonomous Night Shift<br/>Command Center</p>
    <nav>
      <div className="kicker">Workspace</div>
      {pages.map(({ id, name, icon: Icon }) => <a key={id} href={`#${id}`} aria-current={page.id === id ? 'page' : undefined}
        onClick={() => dialog.current?.close()}><Icon size={18}/>{name}</a>)}
    </nav>
    <div className="connection" role="status"><i className={connection === 'Live updates' ? 'green' : 'yellow'}/>{connection}<Radio size={17}/></div>
  </div>;
  return <>
    <aside>{navigation}</aside>
    <dialog ref={dialog} aria-label="Navigation">{navigation}<button className="close icon-button" aria-label="Close menu" onClick={() => dialog.current?.close()}><X/></button></dialog>
    <main>
      <header className="topbar">
        <div className="flex gap-3 items-center">
          <button className="menu icon-button" aria-label="Open menu" onClick={() => dialog.current?.showModal()}><Menu/></button>
          <h1>{page.name}</h1>
        </div>
        {target && <div className="target"><span>{target.repository}</span><span><GitBranch size={15}/>{target.branch}</span></div>}
      </header>
      {connection === 'Reconnecting' && data && <div className="warning mb-4">Live updates interrupted. Showing the last snapshot while reconnecting.</div>}
      {!data && connection === 'Reconnecting' && <Empty icon={Radio} name="Can't reach the shift service">Reconnecting to the dashboard API.<br/>
        <button className="button mt-4" onClick={() => location.reload()}><RefreshCw size={15}/>Retry</button></Empty>}
      {!data && connection === 'Connecting' && <p role="status" className="quiet">Connecting to the shift service…</p>}
      {data && <Suspense fallback={<p className="quiet">Loading view…</p>}>
        <Content data={data} page={page.id} selected={selected} onSaved={onSaved}/>
      </Suspense>}
    </main>
  </>;
}

createRoot(document.getElementById('root')!).render(<App/>);
