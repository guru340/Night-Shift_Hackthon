import { useState, type FormEvent } from 'react';
import { Check, Save } from 'lucide-react';
import type { Settings } from '../../packages/shared/types.ts';
import { Panel } from './ui.tsx';

const limits = [
  { key: 'repetitions', label: 'Test repetitions', min: 2, max: 100 },
  { key: 'attempts', label: 'Attempts per repair', min: 1, max: 3 },
  { key: 'maxRepairs', label: 'Repairs per shift', min: 0, max: 100 },
] as const;

function parse(form: FormData): Settings {
  const text = (key: string) => String(form.get(key)).trim();
  const timezone = text('timezone');
  try { new Intl.DateTimeFormat('en', { timeZone: timezone }); }
  catch { throw new Error('Enter a valid IANA time zone, such as Europe/London.'); }
  if (text('start') === text('end')) throw new Error('Start and end times must differ.');
  return {
    repository: text('repository'), branch: text('branch'), start: text('start'), end: text('end'), timezone,
    repetitions: Number(text('repetitions')), attempts: Number(text('attempts')), maxRepairs: Number(text('maxRepairs')),
    dryRun: form.has('dryRun'), notify: form.has('notify'),
  };
}

export function Preferences({ settings, onSaved }: Readonly<{ settings: Settings; onSaved: (value: Settings) => void }>) {
  const [state, setState] = useState<'idle' | 'pending' | 'saved' | 'error'>('idle');
  const [error, setError] = useState('');
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setState('pending');
    try {
      const body = parse(new FormData(event.currentTarget));
      const response = await fetch('/api/settings', {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      const value = await response.json();
      if (!response.ok) throw new Error(typeof value.error === 'string' ? value.error : 'Check the repository, branch and schedule.');
      onSaved(value);
      setState('saved');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not save settings.');
      setState('error');
    }
  }
  return <form className="settings stack" onSubmit={submit} onChange={() => setState('idle')}>
    <fieldset className="stack" disabled={state === 'pending'}>
      <Panel name="Repository">
        <div className="panel-body split">
          <label>Repository<input name="repository" required defaultValue={settings.repository} maxLength={150} placeholder="owner/repository"/></label>
          <label>Base branch<input name="branch" required defaultValue={settings.branch} maxLength={120}/></label>
        </div>
      </Panel>
      <Panel name="Shift schedule">
        <div className="panel-body form-grid">
          <label>Start time<input name="start" required type="time" defaultValue={settings.start}/></label>
          <label>End time<input name="end" required type="time" defaultValue={settings.end}/></label>
          <label>Time zone<input name="timezone" required defaultValue={settings.timezone} placeholder="Asia/Kolkata"/></label>
        </div>
      </Panel>
      <Panel name="Execution limits">
        <div className="panel-body form-grid">
          {limits.map(({ key, label, min, max }) => <label key={key}>{label}
            <input name={key} type="number" required min={min} max={max} defaultValue={settings[key]}/>
            <span className="hint">{min} – {max}</span>
          </label>)}
        </div>
      </Panel>
      <section className="panel panel-body stack-small">
        <label className="switch"><span>Dry run<small>Prevent publishing changes to GitHub.</small></span><input type="checkbox" role="switch" name="dryRun" defaultChecked={settings.dryRun}/></label>
        <label className="switch"><span>Notifications<small>Use the notification channel configured on the server.</small></span><input type="checkbox" role="switch" name="notify" defaultChecked={settings.notify}/></label>
      </section>
    </fieldset>
    <div className="flex flex-wrap items-center gap-4 justify-end">
      {state === 'error' && <p className="error" role="alert">{error}</p>}
      {state === 'saved' && <p className="success" role="status"><Check size={16}/>Settings saved for future shifts.</p>}
      <button type="button" className="button" disabled={state === 'pending'} onClick={() => setState('idle')}>Reset</button>
      <button type="submit" className="button primary" disabled={state === 'pending'}><Save size={16}/>{state === 'pending' ? 'Saving…' : 'Save settings'}</button>
    </div>
  </form>;
}
