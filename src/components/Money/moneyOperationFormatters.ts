import { formatDateTimeInTimeZone } from '../../utils/timeZoneDate';

export function formatMoneyOperationDate(value: string, timeZoneId?: string | null) {
  if (!value) return '—';

  const trimmed = value.trim();
  const isoDateMatch = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (isoDateMatch) {
    return `${isoDateMatch[3]}.${isoDateMatch[2]}.${isoDateMatch[1]}`;
  }

  if (/^\d{4}-\d{2}-\d{2}T/.test(trimmed)) {
    return formatDateTimeInTimeZone(trimmed, timeZoneId) || value;
  }

  const dotIsoDateMatch = trimmed.match(/^(\d{4})\.(\d{2})\.(\d{2})$/);
  if (dotIsoDateMatch) {
    return `${dotIsoDateMatch[3]}.${dotIsoDateMatch[2]}.${dotIsoDateMatch[1]}`;
  }

  const malformedDateMatch = trimmed.match(/^(\d{2})T\d{2}:\d{2}:\d{2}\.(\d{2})\.(\d{4})$/);
  if (malformedDateMatch) {
    return `${malformedDateMatch[1]}.${malformedDateMatch[2]}.${malformedDateMatch[3]}`;
  }

  const ruDateMatch = trimmed.match(/^(\d{2})\.(\d{2})\.(\d{4})$/);
  if (ruDateMatch) {
    return `${ruDateMatch[1]}.${ruDateMatch[2]}.${ruDateMatch[3]}`;
  }

  const parsedDate = new Date(trimmed);
  if (!Number.isNaN(parsedDate.getTime())) {
    return formatDateTimeInTimeZone(parsedDate, timeZoneId) || parsedDate.toLocaleDateString('ru-RU');
  }

  return value;
}

const amountFormatter = new Intl.NumberFormat('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function formatMoney(value: number) {
  return amountFormatter.format(value);
}

export function getBankImportStatusLabel(status: string) {
  switch (status) {
    case 'Applied':
      return 'Загружено';
    case 'AppliedWithErrors':
      return 'Загружено с ошибками';
    case 'RolledBack':
      return 'Откат выполнен';
    case 'RollbackBlocked':
      return 'Откат частичный';
    case 'Created':
      return 'Создано';
    case 'Skipped':
      return 'Пропущено';
    case 'Error':
      return 'Ошибка';
    case 'ClarificationRequired':
      return 'Требует уточнения';
    case 'RollbackSkipped':
      return 'Откат пропущен';
    default:
      return status || '—';
  }
}

export function getBankImportStatusClassName(status: string) {
  switch (status) {
    case 'Applied':
    case 'Created':
      return 'bg-emerald-50 text-emerald-700';
    case 'AppliedWithErrors':
    case 'RollbackBlocked':
    case 'Skipped':
    case 'RollbackSkipped':
    case 'ClarificationRequired':
      return 'bg-amber-50 text-amber-700';
    case 'RolledBack':
      return 'bg-slate-100 text-slate-600';
    case 'Error':
      return 'bg-red-50 text-red-700';
    default:
      return 'bg-slate-100 text-slate-600';
  }
}
