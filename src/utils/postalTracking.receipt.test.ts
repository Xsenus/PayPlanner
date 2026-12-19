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

  it.each(['\n', '\r', '\r\n', '\v', '\f', '\u0085', '\u2028', '\u2029'])(
    'разделяет строки и игнорирует пустое обрамление: %j',
    newline => {
      expect(previewPostalReceiptTracking('0012345' + newline + '6789012')).toEqual({ state: 'unrecognized' });
      expect(previewPostalReceiptTracking('РПО: 0012345' + newline + '6789012')).toEqual({ state: 'unrecognized' });
      expect(previewPostalReceiptTracking('00123456789012' + newline)).toEqual({ state: 'ready', trackingNumber: '00123456789012' });
      expect(previewPostalReceiptTracking(' \t' + newline + '00123456789012' + newline + ' \t' + newline))
        .toEqual({ state: 'ready', trackingNumber: '00123456789012' });
      expect(previewPostalReceiptTracking('РПО: 00123456789012' + newline + 'Трек-номер: RA123456789RU'))
        .toEqual({ state: 'ambiguous' });
    },
  );

  it('не отбрасывает непустые строки, чтобы принять неподписанный номер', () => {
    expect(previewPostalReceiptTracking('00123456789012\nФД: 12345678901234\n')).toEqual({ state: 'unrecognized' });
    expect(previewPostalReceiptTracking('\nРПО:\n00123456789012\n')).toEqual({ state: 'unrecognized' });
  });

  it.each(['%0A', '%0D%0A', '%0B', '%0C', '%C2%85', '%E2%80%A8', '%E2%80%A9'])(
    'не склеивает фрагменты после декодирования ссылки: %s',
    encoded => {
      const link = 'https://www.pochta.ru/tracking#0012345' + encoded + '6789012';
      expect(previewPostalReceiptTracking(link)).toEqual({ state: 'unrecognized' });
      expect(previewPostalReceiptTracking('РПО: ' + link)).toEqual({ state: 'unrecognized' });
    },
  );

  it('разрешает обычную ссылку с переносом снаружи', () => {
    expect(previewPostalReceiptTracking(' \nhttps://www.pochta.ru/tracking#ra123456789ru\n'))
      .toEqual({ state: 'ready', trackingNumber: 'RA123456789RU' });
  });

  it('не расширяет правила прямого ввода', () => {
    expect(previewPostalReceiptTracking(' \r\n\t')).toEqual({ state: 'empty' });
    expect(parsePostalTracking('РПО: 00123456789012')).toBeNull();
  });
});
