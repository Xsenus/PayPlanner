import { useRef, useState } from 'react';
import { ApiHttpFailure } from '../services/api';
import { captureAuthSessionIdentity, isAuthSessionIdentityCurrent } from '../services/authService';
import type { ContractInput } from '../types';
import { createClientRequestId } from '../utils/clientRequestId';
import { StaleUiOperationError } from '../utils/StaleUiOperationError';

export function useContractCreateAttempt() {
  const pending = useRef<{ id: string; body: string; payload: ContractInput; session: ReturnType<typeof captureAuthSessionIdentity> } | null>(null);
  const inFlight = useRef(false);
  const [canRetry, setCanRetry] = useState(false);

  const run = async (payload: ContractInput | undefined, submit: (request: ContractInput) => Promise<unknown>) => {
    if (inFlight.current) throw new StaleUiOperationError();
    const previous = pending.current;
    if (previous && !isAuthSessionIdentityCurrent(previous.session)) {
      pending.current = null;
      setCanRetry(false);
      throw new StaleUiOperationError();
    }
    if (previous && payload && previous.body !== JSON.stringify(payload))
      throw new Error('Предыдущий запрос ещё не подтверждён. Нажмите «Повторить исходное сохранение».');

    let attempt = previous;
    if (!attempt) {
      if (!payload) throw new StaleUiOperationError();
      attempt = { id: createClientRequestId(), body: JSON.stringify(payload), payload, session: captureAuthSessionIdentity() };
    }
    pending.current = attempt;
    inFlight.current = true;
    try {
      await submit({ ...attempt.payload, createRequestId: attempt.id });
      if (!isAuthSessionIdentityCurrent(attempt.session)) throw new StaleUiOperationError();
      pending.current = null;
      setCanRetry(false);
    } catch (error) {
      if (!previous && error instanceof ApiHttpFailure && [400, 422].includes(error.status))
        pending.current = null;
      setCanRetry(pending.current !== null && isAuthSessionIdentityCurrent(attempt.session));
      throw error;
    } finally {
      inFlight.current = false;
    }
  };

  return { canRetry, run };
}
