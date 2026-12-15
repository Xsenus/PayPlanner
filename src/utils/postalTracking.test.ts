// @vitest-environment node

import { describe, expect, it } from 'vitest';
import { parsePostalTracking } from './postalTracking';

describe('parsePostalTracking', () => {
  it.each([
    [' 00 1234 5678 9012 ', '00123456789012'],
    ['  ra\u00a0123456789 ru ', 'RA123456789RU'],
    ['https://pochta.ru/tracking#RA123456789RU', 'RA123456789RU'],
    [' HTTPS://WWW.POCHTA.RU/tracking?barcode=00123456789012 ', '00123456789012'],
    ['https://www.pochta.ru/tracking/zz%20123456789%20us', 'ZZ123456789US'],
  ])('нормализует %s', (input, expected) => {
    expect(parsePostalTracking(input)).toBe(expected);
  });

  it.each([
    '', '  ', '1234567890123', '123456789012345', 'RA12345678RU', 'РА123456789RU',
    'ß123456789RU', 'ıA123456789RU', 'трек RA123456789RU', '12345678901234 RA123456789RU',
    'http://pochta.ru/tracking#RA123456789RU', 'https://pochta.ru.example/tracking#RA123456789RU',
    'https://example@pochta.ru/tracking#RA123456789RU', 'https://@pochta.ru/tracking#RA123456789RU',
    'https://pochta.ru:443/tracking#RA123456789RU', 'https://pochta.ru:8080/tracking#RA123456789RU',
    'https://mail.pochta.ru/tracking#RA123456789RU', 'https://pochta.ru/x/../tracking#RA123456789RU',
    'https://pochta.ru/tracking?barcode=RA123456789RU&barcode=RA123456789RU',
    'https://pochta.ru/tracking?barcode=RA123456789RU#12345678901234',
    'https://pochta.ru/tracking/RA123456789RU?barcode=12345678901234',
    'https://pochta.ru/tracking#RA123456789RU%26barcode%3D12345678901234',
    'https://pochta.ru/tracking#RA%0A123456789RU', 'https://pochta.ru/tracking#RA123456789RU%',
    'https://pochta.ru/tracking#',
  ])('отклоняет %s', input => {
    expect(parsePostalTracking(input)).toBeNull();
  });
});
