import { useEffect, useState } from 'react';
import { apiService } from '../services/api';

export const ANNUAL_ACT_NUMBER_START = '2027-01-01';

export function useAnnualActNumberHint(scope: string, date: string | null, manualNumber: string) {
  const year = date && date >= ANNUAL_ACT_NUMBER_START && !manualNumber.trim() ? date.slice(0, 4) : null;
  const [hint, setHint] = useState<{ scope: string; year: string; number: string } | null>(null);

  useEffect(() => {
    setHint(null);
    if (!year) return;
    const controller = new AbortController();
    void apiService.getNextActNumber(`${year}-01-01`, controller.signal).then(result => {
      if (!controller.signal.aborted && result.year === Number(year) && result.nextNumber) {
        setHint({ scope, year, number: result.nextNumber });
      }
    }).catch(() => { /* Saving can allocate a number without a preview. */ });
    return () => controller.abort();
  }, [scope, year]);

  return hint?.scope === scope && hint.year === year
    ? `Следующий номер серии ${hint.year} года — ${hint.number}. Окончательный номер присвоится при сохранении.`
    : null;
}
