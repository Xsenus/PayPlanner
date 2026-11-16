import { useAuth } from '../../contexts/AuthContext';

const finalReportAssigneeError = /^Перед закрытием (?:дела|дел) выберите в настройках журнала задач ответственного за итоговые отчёты с доступом ко всем делам(?: и к журналу задач)?\.$/;

export function isMissingCaseFinalReportAssignee(message: string) {
  return finalReportAssigneeError.test(message);
}

export function CaseCloseErrorDetails({ message, onRefresh, refreshLabel = 'Обновить данные дела', refreshing = false }: {
  message: string;
  onRefresh?: () => void;
  refreshLabel?: string;
  refreshing?: boolean;
}) {
  const { isAdmin } = useAuth();
  if (!isMissingCaseFinalReportAssignee(message)) return message;

  return <>
    <p>Для закрытия судебного дела назначьте ответственного за итоговые отчёты. Сотруднику нужен доступ ко всем делам и к журналу задач.</p>
    {isAdmin() ? (
      <p className="mt-1">
        <a href="/?ppTab=settings&settingsSection=tasks#case-final-report" target="_blank" rel="noopener noreferrer"
          className="font-semibold underline">Открыть настройку итоговых отчётов</a>
        {' '}в новой вкладке. Выберите сотрудника и нажмите «Сохранить».
      </p>
    ) : <p className="mt-1">Попросите администратора назначить ответственного.</p>}
    {onRefresh ? (
      <p className="mt-1">
        После назначения ответственного обновите данные и повторите закрытие.
        <button type="button" onClick={onRefresh} disabled={refreshing}
          className="ml-2 font-semibold underline disabled:opacity-50">{refreshLabel}</button>
      </p>
    ) : <p className="mt-1">После назначения ответственного повторите сохранение в открытой форме.</p>}
  </>;
}
