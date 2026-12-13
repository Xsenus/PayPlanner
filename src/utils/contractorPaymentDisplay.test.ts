// @vitest-environment node

import { describe, expect, it } from 'vitest';
import {
  formatContractorPaymentDetails,
  formatContractorPaymentStatus,
  formatMissingContractorPaymentHint,
  formatOptionalDate,
} from './contractorPaymentDisplay';

describe('contractor payment display', () => {
  it('preserves unknown labels and distinguishes absent payments from waiting for a result', () => {
    expect(formatContractorPaymentStatus('Custom')).toBe('Custom');
    expect(formatContractorPaymentStatus(null)).toBe('Без статуса');
    expect(formatMissingContractorPaymentHint('WaitingForResult')).toContain('после завершения задачи');
    expect(formatMissingContractorPaymentHint()).toBe('Платеж еще не создан');
  });

  it('keeps standalone dates, trims labels and ignores invalid or absent values', () => {
    expect(formatOptionalDate(null)).toBe('');
    expect(formatOptionalDate('invalid')).toBe('');
    expect(formatContractorPaymentDetails({
      paymentDate: 'invalid', paymentAccount: '   ', paymentSourceName: ' Банк ',
      paymentAccountDate: '2026-01-02T12:00:00', paymentOrderNumber: ' 17 ',
      paymentDocumentDate: '2026-01-03T12:00:00',
    })).toEqual(['источник Банк', 'дата счета 02.01.2026', 'документ 17 от 03.01.2026']);
  });
});
