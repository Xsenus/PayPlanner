import { useAuth } from '../../contexts/AuthContext';

const finalReportAssigneeError = /^Перед закрытием (?:дела|дел) выберите в настройках журнала задач ответственного за итоговые отчёты с доступом ко всем делам\.$/;

export function CaseCloseErrorDetails({ message }: { message: string }) {
  const { isAdmin } = useAuth();
  if (!finalReportAssigneeError.test(message)) return message;

  return <>
    <p>Судебное дело нельзя закрыть, пока в CRM не назначен ответственный за итоговые отчёты с доступом ко всем делам.</p>
    {isAdmin() ? (
      <p className="mt-1">
        <a href="/?ppTab=settings&settingsSection=tasks#case-final-report" target="_blank" rel="noopener noreferrer"
          className="font-semibold underline">Открыть настройку итоговых отчётов</a>
        {' '}в новой вкладке. Выберите сотрудника и нажмите «Сохранить». Затем вернитесь к делу, обновите данные и повторите закрытие.
      </p>
    ) : <p className="mt-1">Попросите администратора назначить ответственного. После этого обновите данные дела и повторите закрытие.</p>}
  </>;
}
