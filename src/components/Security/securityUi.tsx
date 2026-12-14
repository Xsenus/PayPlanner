import type { ReactNode } from 'react';
import { Loader2 } from 'lucide-react';
import { SystemCheckbox } from '../ui/SystemCheckbox';

export const card = 'min-w-0 rounded-xl border border-slate-200 bg-white p-3';
export const input = 'min-h-9 min-w-0 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm font-normal text-slate-900 focus:ring-2 focus:ring-blue-500 disabled:opacity-60';
const button = 'inline-flex min-h-9 items-center justify-center gap-1.5 rounded-lg border px-3 py-1.5 text-sm font-semibold focus-visible:ring-2 focus-visible:ring-blue-500 disabled:cursor-not-allowed disabled:opacity-50';
export const primary = button + ' border-blue-700 bg-blue-700 text-white hover:bg-blue-800';
export const secondary = button + ' border-slate-200 bg-white text-slate-700 hover:bg-slate-50';
export const danger = button + ' border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100';
export const hint = 'text-xs leading-5 text-slate-600';
export const field = 'grid min-w-0 gap-1 text-sm font-medium text-slate-700';

export function Toggle({ checked, onChange, disabled, children }: {
  checked: boolean; onChange: (next: boolean) => void; disabled?: boolean; children: ReactNode;
}) {
  return <label className="flex min-w-0 items-start gap-2 py-1 text-sm text-slate-800">
    <SystemCheckbox className="mt-0.5" checked={checked} disabled={disabled} onChange={event => onChange(event.target.checked)} />
    <span>{children}</span>
  </label>;
}

export function ErrorBox({ children, retry }: { children: ReactNode; retry?: () => void }) {
  return <div role="alert" className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
    <span>{children}</span>
    {retry && <button type="button" onClick={retry} className="font-semibold underline">Повторить загрузку</button>}
  </div>;
}

export function Progress({ label }: { label: string }) {
  return <div role="status" className="flex items-center gap-2 p-3 text-sm text-slate-600">
    <Loader2 aria-hidden className="h-4 w-4 animate-spin" />{label}
  </div>;
}
