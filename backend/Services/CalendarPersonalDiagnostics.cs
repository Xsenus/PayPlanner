namespace PayPlanner.Api.Services;

internal static class CalendarPersonalDiagnostics
{
    internal const string ConnectionFailure =
        "Не удалось синхронизировать календарь. Проверьте подключение и доступ к календарю.";

    internal const string DisconnectFailure =
        "Не удалось отключить календарь. Проверьте доступ к созданным в CRM календарям и событиям.";

    internal static string? DescribeError(string? error)
        => string.IsNullOrWhiteSpace(error) ? null : ConnectionFailure;

    // A historical log entry grants no access to its former task, author or event.
    internal static string DescribeOperation(string operation, string status)
        => status switch
        {
            "error" => "Не удалось выполнить операцию. Проверьте доступ к календарю.",
            "skip" or "skipped" => "Изменение пропущено. Проверьте правила синхронизации.",
            "accepted" => "Изменение календаря принято.",
            "rejected" => "Изменение календаря отклонено.",
            "pending" => "Изменение ожидает подтверждения.",
            "superseded" => "Получено более новое изменение.",
            "success" => operation switch
            {
                "skip" => "Изменение пропущено по правилам синхронизации.",
                "create-event" => "Событие создано.",
                "update-event" => "Событие обновлено.",
                "delete-event" => "Событие удалено.",
                "update-task" => "Задача обновлена.",
                "create-calendar" => "Календарь создан.",
                "delete-calendar" => "Календарь удалён.",
                "connection-recovered" => "Синхронизация восстановлена.",
                "oauth-connected" => "Календарь подключён.",
                "disable-sync" => "Синхронизация отключена.",
                "settings-updated" => "Настройки изменены.",
                _ => "Операция выполнена.",
            },
            _ => "Проверьте состояние синхронизации.",
        };
}
