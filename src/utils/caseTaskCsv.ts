import type { TaskJournalItem } from './taskJournalStore';
import { csvCell } from './csv';

export { csvCell as caseTaskCsvCell, downloadCsv as downloadCaseTaskCsv } from './csv';

export function buildCaseTaskCsv(tasks: TaskJournalItem[], statusLabels: Record<string, string>): string {
  const rows = [
    ['ID', 'Задача', 'Исполнитель', 'Срок (UTC)', 'Статус', 'Результат'],
    ...tasks.map((task) => [task.id, task.title, task.assigneeName, task.dueAt,
      statusLabels[task.status] ?? task.status, task.result]),
  ];
  return `\uFEFF${rows.map((row) => row.map(csvCell).join(';')).join('\r\n')}`;
}
