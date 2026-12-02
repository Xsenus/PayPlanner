import { useEffect, useState } from 'react';
import { apiService } from '../../services/api';
import { captureAuthSessionIdentity, isAuthSessionIdentityCurrent } from '../../services/authService';

export function ActNumberPreview({ date, ownerScope, enabled = true }: { date: string; ownerScope: string; enabled?: boolean }) {
  const scope = JSON.stringify([date, ownerScope, enabled]);
  const [preview, setPreview] = useState<{ scope: string; number: string } | null>(null);
  useEffect(() => {
    let cancelled = false;
    if (!enabled || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return;
    try {
      const session = captureAuthSessionIdentity();
      void apiService.getActNextNumber(date).then((value) => {
        if (!cancelled && isAuthSessionIdentityCurrent(session) && value.year === Number(date.slice(0, 4)) && value.nextNumber) {
          setPreview({ scope, number: value.nextNumber });
        }
      }).catch(() => undefined);
    } catch { /* A preview failure leaves saving available. */ }
    return () => { cancelled = true; };
  }, [date, enabled, scope]);
  const number = preview?.scope === scope ? preview.number : null;
  return (
    <span className="flex flex-col gap-1">
      <input aria-label="Номер акта" readOnly value={number ?? 'Присваивается при сохранении'} className="w-full rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 text-sm text-slate-600" />
      {number && <span className="text-xs text-slate-500">Предварительный номер. Итоговый номер присваивается при сохранении.</span>}
    </span>
  );
}
