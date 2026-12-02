import { useCallback, useState } from 'react';
import { apiService } from '../services/api';
import type { InvoiceCreationCreditQuote } from '../types';
import { createClientRequestId } from '../utils/clientRequestId';
import { StaleUiOperationError } from '../utils/StaleUiOperationError';
import { useDictionarySnapshot } from './useDictionarySnapshot';
import { useDocumentDeliveryOwner, type DocumentDeliveryRead, type DocumentReadOwner } from './useDocumentDeliveryOwner';

type Options = {
  enabled: boolean;
  owner: DocumentReadOwner;
  clientId: number | null;
  legalEntityId: number | null;
  sellerCompanyId: number | null;
  sellerBranchId: number | null;
  invoiceAmount: number;
};

const validId = (value: number | null) => value !== null && Number.isSafeInteger(value) && value > 0;
const toCents = (amount: number) => Math.round(amount * 100);

export function useInvoiceCreationCredit({ enabled, owner, clientId, legalEntityId, sellerCompanyId, sellerBranchId, invoiceAmount }: Options) {
  const capture = owner.capture;
  const canRead = enabled && (validId(clientId) && legalEntityId === null || validId(legalEntityId) && clientId === null);
  const scope = JSON.stringify([owner.scope, canRead, clientId, legalEntityId, sellerCompanyId, sellerBranchId]);
  const choiceOwner = useDocumentDeliveryOwner(scope);
  const [choice, setChoice] = useState<{ owner: DocumentDeliveryRead; amount: string; requestId: string } | null>(null);
  const load = useCallback(async (signal: AbortSignal) => {
    const read = capture();
    if (!read) throw new StaleUiOperationError();
    const quote = await apiService.getInvoiceCreationCredit({ clientId, legalEntityId, sellerCompanyId, sellerBranchId }, signal);
    if (!read.isCurrent() || signal.aborted) throw new StaleUiOperationError();
    const company = quote?.sellerCompanyId ?? null;
    if (!quote || (quote.clientId ?? null) !== clientId || (quote.legalEntityId ?? null) !== legalEntityId
      || typeof quote.balance !== 'number' || !Number.isSafeInteger(toCents(quote.balance)) || quote.balance < 0
      || (company === null ? quote.balance !== 0 : !validId(company) || sellerCompanyId !== null && company !== sellerCompanyId))
      throw new Error('Не удалось подтвердить баланс для продавца счёта.');
    return quote;
  }, [capture, clientId, legalEntityId, sellerCompanyId, sellerBranchId]);
  const snapshot = useDictionarySnapshot<InvoiceCreationCreditQuote | null>(load, null, { enabled: canRead, ownerScope: scope }, false);
  const available = !snapshot.loading && !snapshot.error && snapshot.value ? snapshot.value.balance : 0;
  const invoiceCents = toCents(invoiceAmount);
  const maximum = Number.isSafeInteger(invoiceCents) && invoiceCents > 0 ? Math.min(invoiceCents, toCents(available)) : 0;
  const selected = canRead && choice?.owner.isCurrent() ? choice : null;
  const raw = selected?.amount.replace(/\s/g, '') ?? '';
  const chosenCents = /^\d+(?:[.,]\d{1,2})?$/.test(raw) ? toCents(Number(raw.replace(',', '.'))) : 0;
  const valid = Number.isSafeInteger(chosenCents) && chosenCents > 0 && chosenCents <= maximum;
  const confirmedCompany = snapshot.value?.sellerCompanyId;
  return {
    available, maximum: maximum / 100, amount: selected?.amount ?? '',
    remaining: valid ? (invoiceCents - chosenCents) / 100 : null,
    selected: Boolean(selected), loading: snapshot.loading, error: snapshot.error, refresh: snapshot.refresh,
    command: valid && selected && confirmedCompany ? { requestId: selected.requestId, sellerCompanyId: confirmedCompany, amount: chosenCents / 100 } : undefined,
    select: (checked: boolean) => {
      const selection = checked && maximum > 0 ? choiceOwner.capture() : null;
      setChoice(selection ? { owner: selection, requestId: createClientRequestId(), amount: (maximum / 100).toFixed(2).replace('.', ',') } : null);
    },
    setAmount: (amount: string) => setChoice(previous => previous?.owner.isCurrent() ? { ...previous, amount } : previous),
  };
}
