import { useEffect, useState } from 'react';
import { apiService } from '../services/api';
import { isHttpErrorStatus } from '../utils/errorUtils';

export const ANNUAL_ACT_NUMBER_START = '2027-01-01';
const MANUAL_NUMBER_MESSAGE = 'В годовой серии актов нет следующего номера. Укажите свободный номер вручную.';

export function useAnnualActNumberHint(scope: string, date: string | null, manualNumber: string) {
  const year = date && date >= ANNUAL_ACT_NUMBER_START && !manualNumber.trim() ? date.slice(0, 4) : null;
  const [hint, setHint] = useState<{ scope: string; year: string; number: string | null } | null>(null);

  useEffect(() => {
    setHint(null);
    if (!year) return;
    const controller = new AbortController();
    void apiService.getNextActNumber(`${year}-01-01`, controller.signal).then(result => {
      if (!controller.signal.aborted && result.year === Number(year) && result.nextNumber) {
        setHint({ scope, year, number: result.nextNumber });
      }
    }).catch((error: unknown) => {
      if (!controller.signal.aborted && isHttpErrorStatus(error, 409))
        setHint({ scope, year, number: null });
    });
    return () => controller.abort();
  }, [scope, year]);

  if (hint?.scope !== scope || hint.year !== year) return null;
  return hint.number === null
    ? { requiresManualNumber: true, message: MANUAL_NUMBER_MESSAGE }
    : {
      requiresManualNumber: false,
      message: `Следующий номер серии ${hint.year} года — ${hint.number}. Окончательный номер присвоится при сохранении.`,
    };
}
