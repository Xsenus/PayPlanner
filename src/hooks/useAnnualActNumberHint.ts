import { useEffect, useMemo, useState } from 'react';
import { apiService } from '../services/api';
import { isHttpErrorStatus } from '../utils/errorUtils';

export const ANNUAL_ACT_NUMBER_START = '2027-01-01';
const ACT_NUMBER_MAX_LENGTH = 100;
const MANUAL_NUMBER_MESSAGE = 'В годовой серии актов нет следующего номера. Укажите свободный номер вручную.';

export function useAnnualActNumberHint(scope: string, date: string | null, manualNumber: string) {
  const year = date && date >= ANNUAL_ACT_NUMBER_START && !manualNumber.trim() ? date.slice(0, 4) : null;
  const request = useMemo(() => year === null ? null : { scope, year }, [scope, year]);
  const [hint, setHint] = useState<{ request: NonNullable<typeof request>; number: string | null } | null>(null);

  useEffect(() => {
    if (!request) return;
    const controller = new AbortController();
    void apiService.getNextActNumber(`${request.year}-01-01`, controller.signal).then(result => {
      if (controller.signal.aborted || result?.year !== Number(request.year)) return;
      const number = result.nextNumber;
      if (typeof number === 'string' && number.length <= ACT_NUMBER_MAX_LENGTH
        && /^[1-9]/.test(number) && !/\D/.test(number)) {
        setHint({ request, number });
      }
    }).catch((error: unknown) => {
      if (!controller.signal.aborted && isHttpErrorStatus(error, 409))
        setHint({ request, number: null });
    });
    return () => controller.abort();
  }, [request]);

  if (!hint || hint.request !== request) return null;
  return hint.number === null
    ? { requiresManualNumber: true, message: MANUAL_NUMBER_MESSAGE }
    : {
      requiresManualNumber: false,
      message: `Следующий номер серии ${hint.request.year} года — ${hint.number}. Окончательный номер присвоится при сохранении.`,
    };
}
