// @vitest-environment node

import { describe, expect, it } from 'vitest';
import { parsePostalTracking } from './postalTracking';

const domestic = '01234567890123';
const international = 'RA123456789RU';
const trackingPage = 'https://pochta.ru/tracking';

describe('parsePostalTracking', () => {
  it.each([
    [domestic, domestic],
    ['  ' + domestic + '  ', domestic],
    ['0123 4567 8901 23', domestic],
    [international, international],
    ['ra123456789ru', international],
    [trackingPage + '#' + domestic, domestic],
    [trackingPage + '?barcode=' + domestic, domestic],
    [trackingPage + '/' + domestic, domestic],
    ['https://www.pochta.ru/tracking#ra123456789ru', international],
    ['https://www.pochta.ru/tracking?barcode=ra123456789ru', international],
    ['https://www.pochta.ru/tracking/ra123456789ru', international],
  ])('нормализует %s до %s', (input, expected) => {
    expect(parsePostalTracking(input)).toBe(expected);
  });

  it.each([
    '',
    '   ',
    domestic.slice(0, -1),
    domestic + '4',
    'RА123456789RU', // Вторая буква кириллическая.
    'RA12345678RU',
    'RA1234567890RU',
    trackingPage,
    trackingPage + '#',
    trackingPage + '?barcode=',
    trackingPage + '?number=' + domestic,
    'http://pochta.ru/tracking#' + domestic,
    'https://pochta.ru/parcel#' + domestic,
    'https://example.test/tracking#' + domestic,
    'https://pochta.ru.example.test/tracking#' + domestic,
    'https://fake-pochta.ru/tracking#' + domestic,
    'https://pochta.ru@example.test/tracking#' + domestic,
    domestic + ' ' + international,
    domestic + ', ' + domestic,
    trackingPage + '#' + domestic + ',' + international,
  ])('не извлекает номер из неоднозначного или неверного ввода: %j', (input) => {
    expect(parsePostalTracking(input)).toBeNull();
  });
});
