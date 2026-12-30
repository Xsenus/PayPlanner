import { describe, expect, it } from 'vitest';
import { actTitleError, suggestedActTitle } from './actTitle';

describe('act titles', () => {
  it('uses a short invoice title only when the description is unsuitable', () => {
    expect(suggestedActTitle(' Кратко ', 'Заголовок')).toBe('Кратко');
    expect(suggestedActTitle('А'.repeat(201), ' Заголовок ')).toBe('Заголовок');
    expect(suggestedActTitle(null, 'Я'.repeat(201))).toBe('');
    expect(suggestedActTitle(' ', undefined)).toBe('');
  });

  it('uses the same UTF-16 length as the API after trimming', () => {
    const exact = 'Я'.repeat(198) + '📄';
    expect(suggestedActTitle(' ' + exact + ' ')).toBe(exact);
    expect(actTitleError(' ' + exact + ' ')).toBeUndefined();
    expect(suggestedActTitle(exact + 'x')).toBe('');
    expect(actTitleError(exact + 'x')).toContain('201');
  });
});
