import type { SalesRequestSource, SalesRequestType } from '../../types';

export const SOURCE_LABELS: Record<SalesRequestSource, string> = {
  Call: 'Звонок',
  Max: 'Макс',
  Avito: 'Авито',
  Site: 'Сайт',
  Other: 'Другое',
};

export const CONTRACT_MODE_LABELS: Record<string, string> = { Fixed: 'фиксированный', Actual: 'по факту', Mixed: 'разные условия', None: 'нет действующего' };

export const TYPE_LABELS: Record<SalesRequestType, string> = { New: 'Новый', Fixed: 'Фиксированный', PerCase: 'По факту' };

export const EVENT_LABELS: Record<string, string> = {
  Created: 'Заявка создана',
  CaseCreated: 'Создано дело',
  SlaBreached: 'Превышен срок этапа',
  StatusChanged: 'Смена статуса',
  FieldsChanged: 'Изменены данные',
  TaskCreated: 'Создана задача',
  TasksForceClosed: 'Задачи закрыты принудительно',
};

export const money = (value: number) => value.toLocaleString('ru-RU', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
