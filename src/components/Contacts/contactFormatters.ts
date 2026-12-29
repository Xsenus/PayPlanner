import { formatDateInTimeZone } from '../../utils/timeZoneDate';
import type { ContactDirectoryItemDto } from '../../services/api';

export function contactKindLabel(contact: ContactDirectoryItemDto) {
  if (contact.sourceType === 'client') return 'Клиент';
  if (contact.sourceType === 'legal') return 'Организация';
  return contact.hasFullProfile ? 'Быстрый контакт с полной карточкой' : 'Быстрый контакт';
}

export function formatContactDate(value?: string | null, timeZoneId?: string | null) {
  if (!value) return '';
  return formatDateInTimeZone(value, timeZoneId) || value;
}
