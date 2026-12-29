import { useId, useRef, useState } from 'react';
import { useModalFocusTrap } from '../../hooks/useModalFocusTrap';
import type { TaskJournalItem } from '../../utils/taskJournalStore';
import { fromTimeZoneDateTimeInput, toTimeZoneDateTimeInput } from '../../utils/timeZoneDate';
import { SystemDateInput } from '../ui/SystemDateInput';

interface Props {
  task: TaskJournalItem;
  timeZoneId: string;
  busy: boolean;
  blockConflicts: boolean;
  onMove: (dueAt: string) => void;
  onClose: () => void;
}

export function TaskCalendarMoveDialog({ task, timeZoneId, busy, blockConflicts, onMove, onClose }: Props) {
  const initial = toTimeZoneDateTimeInput(task.dueAt, timeZoneId);
  const [value, setValue] = useState(initial);
  const title = useId();
  const field = useId();
  const form = useRef<HTMLFormElement>(null);
  const handleKeys = useModalFocusTrap(form, true, () => { if (!busy) onClose(); }, form);
  const instant = value ? fromTimeZoneDateTimeInput(value, timeZoneId) : '';
  const valid = Boolean(instant) && toTimeZoneDateTimeInput(instant, timeZoneId) === value;
  const canSubmit = valid && value !== initial && !busy;

  // Shift wall-clock values, then validate the result in the selected time zone.
  const shift = (minutes: number) => {
    const next = new Date((value || initial) + ':00Z');
    next.setUTCMinutes(next.getUTCMinutes() + minutes);
    if (next.getUTCFullYear() >= 1000 && next.getUTCFullYear() <= 9999) {
      setValue(next.toISOString().slice(0, 16));
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/40 p-3">
      <form ref={form} role="dialog" aria-modal="true" aria-labelledby={title} aria-busy={busy} tabIndex={-1}
        className="max-h-full w-full max-w-sm space-y-3 overflow-auto rounded-2xl bg-white p-4 shadow-xl outline-none"
        onKeyDown={event => {
          const container = event.currentTarget;
          if (!container.contains(event.target as Node)) return;
          if (event.key === 'Escape' && container.querySelector('[aria-expanded="true"]')) return;
          // У SystemDateInput нативный input скрыт. При обходе фокуса используем видимую кнопку.
          if (event.key === 'Tab') {
            const controls = container.querySelectorAll<HTMLElement>('[tabindex="0"], button:not(:disabled)');
            const first = controls[0];
            const last = controls[controls.length - 1];
            if (!first || (event.shiftKey ? event.target === first || event.target === container : event.target === last)) {
              event.preventDefault();
              (event.shiftKey ? last ?? container : first ?? container).focus();
            }
            return;
          }
          handleKeys(event);
        }}
        onSubmit={event => {
          event.preventDefault();
          if (!canSubmit) return;
          event.currentTarget.focus();
          onMove(instant);
        }}>
        <div>
          <h3 id={title} className="font-semibold text-slate-900">Перенос задачи</h3>
          <p className="mt-1 break-words text-sm text-slate-600">{task.title}</p>
        </div>
        <div>
          <label className="mb-1 block text-sm font-medium text-slate-700" htmlFor={field}>Новый срок · {timeZoneId}</label>
          <SystemDateInput id={field} type="datetime-local" required commitOnBlur disabled={busy} aria-label="Новый срок"
            value={value} onChange={event => setValue(event.target.value)} />
        </div>
        <div className="grid grid-cols-2 gap-2">
          {([[-1440, 'На день раньше'], [1440, 'На день позже'], [-15, 'На 15 минут раньше'], [15, 'На 15 минут позже']] as const)
            .map(([minutes, label]) => (
              <button key={minutes} type="button" disabled={busy} onClick={() => shift(minutes)}
                className="rounded-lg border border-slate-200 px-1 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50">
                {label}
              </button>
            ))}
        </div>
        {!valid ? <p role="alert" className="text-sm text-rose-700">Укажите существующее время в выбранном часовом поясе.</p> : null}
        <p className="text-xs text-slate-500" role="status">
          {busy ? 'Проверяем занятость и сохраняем срок…' : blockConflicts
            ? 'Если у исполнителя занято это время, перенос будет отменён.'
            : 'Если время занято, задача будет перенесена с предупреждением.'}
        </p>
        <div className="flex justify-end gap-2">
          <button type="button" disabled={busy} onClick={onClose} className="rounded-lg border px-3 py-2 text-sm">Отмена</button>
          <button type="submit" disabled={!canSubmit} className="rounded-lg bg-blue-600 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50">Перенести</button>
        </div>
      </form>
    </div>
  );
}
