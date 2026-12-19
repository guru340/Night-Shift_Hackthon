import { BadgeCheck, GitPullRequest, Radar, ScanSearch, Sunrise, Wrench } from 'lucide-react';
import type { Batch, Finding, Snapshot } from '../../packages/shared/types.ts';

export type ShiftEvent = Snapshot['events'][number];
export const agents = [
  { name: 'Scout', role: 'Discover tests and reproduce failures', icon: Radar, color: 'blue' },
  { name: 'Investigation', role: 'Identify the likely root cause', icon: ScanSearch, color: 'purple' },
  { name: 'Repair', role: 'Prepare a targeted test change', icon: Wrench, color: 'yellow' },
  { name: 'Verification', role: 'Rerun tests and check coverage', icon: BadgeCheck, color: 'green' },
  { name: 'Pull Request', role: 'Publish changes and check the gate', icon: GitPullRequest, color: 'cyan' },
  { name: 'Morning Report', role: 'Summarize outcomes and handoffs', icon: Sunrise, color: 'orange' },
];

export const title = (text: string) => text.toLowerCase().replaceAll(/[-_]/g, ' ').replace(/^./, c => c.toUpperCase());
export function tone(status: string) {
  switch (status.toLowerCase()) {
    case 'completed': case 'passing': case 'passed': case 'recovered': case 'verified': case 'ready': return 'green';
    case 'flaky': case 'pending': case 'interrupted': case 'review': return 'yellow';
    case 'error': case 'failed': case 'failing': return 'red';
    case 'running': case 'active': case 'checkpoint': return 'blue';
    default: return 'neutral';
  }
}

export function clock(ms: number) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map(n => String(n).padStart(2, '0')).join(':');
}

export function duration(ms?: number) {
  if (ms === undefined) return '—';
  if (ms < 1000) return `${ms} ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(1)} s`;
  return clock(ms);
}

export function stamp(iso?: string) {
  if (!iso) return '—';
  return new Date(iso).toLocaleString('en-GB', {
    day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit',
  });
}

export const checkpoint = (events: ShiftEvent[]) => events.findLast(e => e.status === 'checkpoint' && e.checkpoint);
export const latest = (events: ShiftEvent[]) => events.findLast(e => e.status !== 'checkpoint');
export function agentState(data: Snapshot, name: string) {
  const events = data.events.filter(e => e.agent === name);
  const last = latest(events);
  const ended = data.run?.ended && last?.status === 'running';
  const status = ended ? 'interrupted' : last?.status ?? 'idle';
  return { events, last, status, saved: checkpoint(events) };
}

export function executions(batches: Batch[], test: string) {
  return batches.map((batch, index) => {
    const result = batch.results.find(r => r.test === test);
    const outcome = result?.passed ? 'Passed' : 'Failed';
    const status = result ? outcome : 'Unknown';
    return { run: index + 1, status, duration: result?.duration, trace: result?.trace || batch.error, batch };
  });
}

export function passRate(findings: Finding[], after: boolean) {
  const results = findings.flatMap(f => executions(after ? f.attempts.at(-1)?.after ?? [] : f.before, f.test))
    .filter(result => result.status !== 'Unknown');
  if (!results.length) return '—';
  const passed = results.filter(r => r.status === 'Passed').length;
  return `${passed}/${results.length} passed (${Math.round(100 * passed / results.length)}%)`;
}
