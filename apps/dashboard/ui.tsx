import type { ReactNode } from 'react';
import { ArrowUpRight, CircleDashed, type LucideIcon } from 'lucide-react';
import { title, tone } from './data.ts';

export function Status({ value }: Readonly<{ value: string }>) {
  return <span className={`status ${tone(value)}`}><i/>{title(value)}</span>;
}

export function Tile({ icon: Icon, color }: Readonly<{ icon: LucideIcon; color: string }>) {
  return <span className={`tile ${color}`}><Icon size={18} /></span>;
}

export function Panel({ name, children, extra, className = '' }: Readonly<{
  name: string; children: ReactNode; extra?: ReactNode; className?: string;
}>) {
  return <section className={`panel ${className}`}>
    <header className="panel-head"><h2>{name}</h2>{extra}</header>{children}
  </section>;
}

export function Empty({ name, children, icon: Icon = CircleDashed }: Readonly<{
  name: string; children: ReactNode; icon?: LucideIcon;
}>) {
  return <section className="panel empty">
    <span className="empty-icon"><Icon size={30}/></span><h2>{name}</h2><p>{children}</p>
  </section>;
}

export function External({ url, children }: Readonly<{ url: string; children: ReactNode }>) {
  if (!url.startsWith('https://')) return <>{children}</>;
  return <a className="link" href={url} target="_blank" rel="noopener noreferrer">{children}<ArrowUpRight size={15}/></a>;
}

export function Detail({ label, children }: Readonly<{ label: string; children: ReactNode }>) {
  return <div className="detail"><span>{label}</span><div>{children}</div></div>;
}
