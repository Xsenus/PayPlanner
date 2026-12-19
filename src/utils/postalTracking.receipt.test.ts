import { describe, expect, it } from 'vitest';
import { parsePostalTracking, previewPostalReceiptTracking } from './postalTracking';

describe('предпросмотр строки из почтового чека', () => {
  it.each([
    ['РПО: 00 123456 789012', '00123456789012'],
    ['Кассовый чек\r\nТрек-номер: ra 123456789 ru\r\nФД: 12345678901234', 'RA123456789RU'],
    ['\tтрек номер : https://www.pochta.ru/tracking#ra123456789ru', 'RA123456789RU'],
    ['РПО: 00123456789012\rРПО: 00 123456 789012', '00123456789012'],
    ['https://www.pochta.ru/tracking#ra123456789ru', 'RA123456789RU'],
  ])('выделяет только полный номер из %s', (receipt, trackingNumber) => {
    expect(previewPostalReceiptTracking(receipt)).toEqual({ state: 'ready', trackingNumber });
  });

  it.each([
    'ФД: 12345678901234',
    'Кассовый чек\n12345678901234\nДата: 19.12',
    'Примечание о РПО: 00123456789012',
    'РПО: 00123456789012 руб.',
    'РПО:\n00123456789012',
    'РПО: 00123456789012; RA123456789RU',
    'Трек-номер: https://example.invalid/pochta.ru/tracking#RA123456789RU',
    'РПО: РА123456789RU',
    'РПО: 00123456789012\nТрек-номер: проверить вручную',
  ])('не угадывает номер из %s', receipt => {
    expect(previewPostalReceiptTracking(receipt)).toEqual({ state: 'unrecognized' });
  });

  it('отказывается выбирать из двух разных треков', () => {
    expect(previewPostalReceiptTracking('РПО: 00123456789012\nТрек-номер: RA123456789RU')).toEqual({ state: 'ambiguous' });
  });

  it('не разбирает обрезанный длинный ввод', () => {
    expect(previewPostalReceiptTracking('РПО: 00123456789012\n' + 'х'.repeat(2000))).toEqual({ state: 'tooLong' });
  });

  it('не расширяет правила прямого ввода', () => {
    expect(previewPostalReceiptTracking(' \r\n\t')).toEqual({ state: 'empty' });
    expect(parsePostalTracking('РПО: 00123456789012')).toBeNull();
  });
});
