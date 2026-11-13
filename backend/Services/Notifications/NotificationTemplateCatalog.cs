using System.Text;
using System.Text.RegularExpressions;

namespace PayPlanner.Api.Services.Notifications;

public static class NotificationTemplateKeys
{
    public const string RegistrationPending = "registration.pending";
    public const string RegistrationAdminNewUser = "registration.adminNewUser";
    public const string RegistrationApproved = "registration.approved";
    public const string RegistrationRejected = "registration.rejected";
    public const string PasswordIssued = "password.issued";
    public const string ContractTerminationClient = "contract.terminationClient";
    public const string TaskAssigned = "task.assigned";
    public const string TaskReminder = "task.reminder";
    public const string TaskCompleted = "task.completed";
    public const string TaskCancelled = "task.cancelled";
    public const string TaskScheduleConflict = "task.scheduleConflict";
    public const string TaskApprovalRequested = "task.approvalRequested";
    public const string TaskApproved = "task.approved";
    public const string TaskRevisionRequested = "task.revisionRequested";
    public const string TaskApprovalOverdue = "task.approvalOverdue";
    public const string CalendarAccessChanged = "calendar.accessChanged";
    public const string ExternalCalendarSyncWarning = "calendar.externalSyncWarning";
    public const string TaskChanged = "task.changed";
    public const string TaskComment = "task.comment";
    public const string CaseInactivityControl = "case.inactivityControl";
    public const string CourtHearing = "court.hearing";
    public const string CourtHearingRescheduled = "court.hearingRescheduled";
    public const string CourtStatusChanged = "court.statusChanged";
    public const string CourtDecisionRecorded = "court.decisionRecorded";
    public const string CourtDecisionPublished = "court.decisionPublished";
    public const string CourtSyncFailed = "court.syncFailed";
    public const string CaseProceduralDeadline = "case.proceduralDeadline";
    public const string CaseConversation = "case.conversation";
    public const string CaseDocument = "case.document";
    public const string CaseAccessRequested = "case.accessRequested";
    public const string CaseAccessResolved = "case.accessResolved";
    public const string NoteMention = "note.mention";
    public const string NoteAssigned = "note.assigned";
    public const string NoteReminder = "note.reminder";
    public const string NoteImportantChanged = "note.importantChanged";
    public const string PaymentAssigned = "payment.assigned";
    public const string PaymentChanged = "payment.changed";
    public const string InvoiceCreated = "invoice.created";
    public const string InvoiceChanged = "invoice.changed";
    public const string ActCreated = "act.created";
    public const string ActChanged = "act.changed";
    public const string ContractCreated = "contract.created";
    public const string ContractChanged = "contract.changed";
    public const string ContractExpiring = "contract.expiring";
    public const string SmsTaskReminder = "sms.taskReminder";
    public const string SmsTaskApprovalRequested = "sms.taskApprovalRequested";
    public const string SmsCourtEvent = "sms.courtEvent";
    public const string SmsCaseProceduralDeadline = "sms.caseProceduralDeadline";
    public const string SmsWorkOrderApproval = "sms.workOrderApproval";
}

public sealed record NotificationTemplateVariableDefinition(string Key, string Label);

public sealed record NotificationTemplateDefinition(
    string Key,
    string Label,
    string Description,
    string DefaultSubject,
    string DefaultBody,
    IReadOnlyList<NotificationTemplateVariableDefinition> Variables);

public static class NotificationTemplateCatalog
{
    private static readonly Regex PlaceholderRegex = new(@"\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}", RegexOptions.Compiled);

    private static readonly IReadOnlyList<NotificationTemplateVariableDefinition> UserVariables =
    [
        new("user.name", "Имя пользователя"),
        new("user.email", "Email пользователя")
    ];

    private static readonly IReadOnlyList<NotificationTemplateVariableDefinition> TaskVariables =
    [
        new("task.title", "Название задачи"),
        new("task.objectName", "Объект задачи"),
        new("task.dueAt", "Срок задачи"),
        new("task.status", "Статус задачи"),
        new("task.priority", "Приоритет задачи"),
        new("task.assigneeName", "Исполнитель"),
        new("task.authorName", "Постановщик"),
        new("task.result", "Результат задачи"),
        new("task.assignedSubject", "Тема уведомления о назначении задачи"),
        new("task.assignmentDetails", "Детали назначения или переназначения"),
        new("actor.name", "Кто выполнил действие")
    ];

    private static readonly IReadOnlyList<NotificationTemplateVariableDefinition> PaymentVariables =
    [
        new("actor.name", "Кто выполнил действие"),
        new("payment.title", "Краткое описание платежа"),
        new("payment.date", "Дата платежа"),
        new("payment.amount", "Сумма платежа"),
        new("payment.status", "Статус платежа"),
        new("payment.changes", "Список изменений")
    ];

    private static readonly IReadOnlyList<NotificationTemplateVariableDefinition> InvoiceVariables =
    [
        new("actor.name", "Кто выполнил действие"),
        new("invoice.number", "Номер счета"),
        new("invoice.title", "Краткое описание счета"),
        new("invoice.date", "Дата счета"),
        new("invoice.dueDate", "Срок оплаты"),
        new("invoice.amount", "Сумма счета"),
        new("invoice.status", "Статус счета"),
        new("invoice.workflowStatus", "Статус документа"),
        new("invoice.changes", "Список изменений")
    ];

    private static readonly IReadOnlyList<NotificationTemplateVariableDefinition> ActVariables =
    [
        new("actor.name", "Кто выполнил действие"),
        new("act.number", "Номер акта"),
        new("act.title", "Краткое описание акта"),
        new("act.date", "Дата акта"),
        new("act.amount", "Сумма акта"),
        new("act.status", "Статус акта"),
        new("act.workflowStatus", "Статус документа"),
        new("act.changes", "Список изменений")
    ];

    private static readonly IReadOnlyList<NotificationTemplateVariableDefinition> ContractVariables =
    [
        new("actor.name", "Кто выполнил действие"),
        new("contract.number", "Номер договора"),
        new("contract.title", "Краткое описание договора"),
        new("contract.date", "Дата договора"),
        new("contract.startDate", "Дата начала"),
        new("contract.validUntil", "Дата окончания"),
        new("contract.amount", "Сумма договора"),
        new("contract.status", "Статус договора"),
        new("contract.changes", "Список изменений"),
        new("contract.daysLeft", "Дней до окончания")
    ];

    private static readonly IReadOnlyList<NotificationTemplateVariableDefinition> CourtEventVariables =
    [
        new("actor.name", "Кто выполнил действие"),
        new("case.title", "Название дела"),
        new("case.number", "Номер дела"),
        new("courtEvent.title", "Название судебного события"),
        new("courtEvent.action", "Действие"),
        new("courtEvent.scheduledAt", "Дата судебного события"),
        new("courtEvent.courtName", "Суд"),
        new("courtEvent.courtCaseNumber", "Номер дела в суде"),
        new("courtEvent.courtroom", "Зал или место"),
        new("courtEvent.judgeName", "Судья"),
        new("courtEvent.status", "Статус"),
        new("courtEvent.result", "Результат"),
        new("courtEvent.sourceType", "Источник")
    ];

    private static readonly IReadOnlyList<NotificationTemplateVariableDefinition> ProceduralDeadlineVariables =
    [
        new("actor.name", "Кто выполнил действие"),
        new("case.title", "Название дела"),
        new("case.number", "Номер дела"),
        new("deadline.title", "Название срока"),
        new("deadline.type", "Тип срока"),
        new("deadline.action", "Действие"),
        new("deadline.dueAt", "Дата срока"),
        new("deadline.status", "Статус срока"),
        new("deadline.warningDaysBefore", "За сколько дней предупреждать"),
        new("deadline.sourceType", "Источник"),
        new("deadline.notes", "Примечание")
    ];

    private static readonly IReadOnlyList<NotificationTemplateVariableDefinition> CaseDocumentVariables =
    [
        new("actor.name", "Кто выполнил действие"),
        new("case.title", "Название дела"),
        new("case.number", "Номер дела"),
        new("document.fileName", "Имя файла"),
        new("document.type", "Тип документа"),
        new("document.status", "Статус документа"),
        new("document.action", "Действие"),
        new("document.version", "Версия"),
        new("document.size", "Размер файла"),
        new("document.requiresAction", "Требует действия")
    ];

    private static readonly IReadOnlyList<NotificationTemplateVariableDefinition> CaseConversationVariables =
    [
        new("actor.name", "Кто написал сообщение"),
        new("case.title", "Название дела"),
        new("case.number", "Номер дела"),
        new("conversation.preview", "Текст сообщения"),
        new("conversation.attachmentCount", "Количество вложений"),
        new("conversation.hasAttachments", "Есть вложения"),
        new("conversation.occurredAt", "Дата сообщения")
    ];

    private static readonly IReadOnlyList<NotificationTemplateVariableDefinition> CaseAccessVariables =
    [
        new("actor.name", "Кто выполнил действие"),
        new("case.title", "Название дела"),
        new("case.number", "Номер дела"),
        new("case.ownerName", "Контрагент"),
        new("access.requesterName", "Кто запросил доступ"),
        new("access.reason", "Причина запроса"),
        new("access.comment", "Комментарий к решению"),
        new("access.decision", "Решение"),
        new("access.requestedAt", "Дата запроса"),
        new("access.resolvedAt", "Дата решения")
    ];

    private static readonly IReadOnlyList<NotificationTemplateVariableDefinition> WorkOrderVariables =
    [
        new("actor.name", "Кто выполнил действие"),
        new("case.title", "Название дела"),
        new("case.number", "Номер дела"),
        new("workOrder.title", "Название заказ-наряда"),
        new("workOrder.number", "Номер заказ-наряда"),
        new("workOrder.totalAmount", "Сумма заказ-наряда"),
        new("workOrder.status", "Статус согласования"),
        new("workOrder.approvalUrl", "Ссылка на согласование"),
        new("client.name", "Имя клиента")
    ];

    public static readonly IReadOnlyList<NotificationTemplateDefinition> All =
    [
        new(
            NotificationTemplateKeys.RegistrationPending,
            "Регистрация ожидает подтверждения",
            "Письмо пользователю после отправки заявки на регистрацию.",
            "Регистрация ожидает подтверждения",
            "Здравствуйте, {{user.name}}!\n\nВаша заявка на регистрацию получена и ожидает проверки администратором.",
            UserVariables),
        new(
            NotificationTemplateKeys.RegistrationAdminNewUser,
            "Новая регистрация для администратора",
            "Письмо администраторам о новой заявке пользователя.",
            "Новая регистрация в CRM",
            "В системе зарегистрировался новый пользователь.\n\nИмя: {{user.name}}\nEmail: {{user.email}}",
            UserVariables),
        new(
            NotificationTemplateKeys.RegistrationApproved,
            "Регистрация одобрена",
            "Письмо пользователю после одобрения доступа.",
            "Регистрация одобрена",
            "Здравствуйте, {{user.name}}!\n\nДоступ к PayPlanner одобрен. Теперь можно войти в систему.",
            UserVariables),
        new(
            NotificationTemplateKeys.RegistrationRejected,
            "Регистрация отклонена",
            "Письмо пользователю после отклонения заявки.",
            "Регистрация отклонена",
            "Здравствуйте, {{user.name}}!\n\nЗаявка на регистрацию отклонена.\nПричина: {{registration.reason}}",
            [.. UserVariables, new("registration.reason", "Причина отклонения")]),
        new(
            NotificationTemplateKeys.PasswordIssued,
            "Выдан новый пароль",
            "Письмо пользователю при выдаче нового пароля.",
            "Выдан новый пароль",
            "Здравствуйте, {{user.name}}!\n\nДля вашей учетной записи выдан новый пароль:\n{{password}}\n\nПосле входа рекомендуем сменить его в профиле.",
            [.. UserVariables, new("password", "Выданный пароль")]),
        new(
            NotificationTemplateKeys.ContractTerminationClient,
            "Расторжение договора для клиента",
            "Письмо клиенту при расторжении договора.",
            "Договор № {{contract.number}} расторгнут",
            "Договор № {{contract.number}} расторгнут.\n\nДата расторжения: {{contract.terminationDate}}.\n{{contract.reasonBlock}}{{contract.termsBlock}}{{contract.financialTermsBlock}}",
            [
                new("contract.number", "Номер договора"),
                new("contract.terminationDate", "Дата расторжения"),
                new("contract.reason", "Причина расторжения"),
                new("contract.terminationTerms", "Условия расторжения"),
                new("contract.financialTerms", "Финансовые условия"),
                new("contract.reasonBlock", "Строка причины, если заполнена"),
                new("contract.termsBlock", "Строка условий, если заполнена"),
                new("contract.financialTermsBlock", "Строка финансовых условий, если заполнена")
            ]),
        new(
            NotificationTemplateKeys.TaskAssigned,
            "Новая задача",
            "Уведомление исполнителю и участникам при назначении задачи.",
            "{{task.assignedSubject}}",
            "Задача: {{task.title}}\nПостановщик: {{actor.name}}\nКлиент/дело: {{task.objectName}}\nСрок: {{task.dueAt}}\nИсполнитель: {{task.assigneeName}}\n{{task.assignmentDetails}}",
            TaskVariables),
        new(
            NotificationTemplateKeys.TaskReminder,
            "Напоминание по задаче",
            "Плановое уведомление о сроках и просрочках задач.",
            "{{reminder.subject}}",
            "{{reminder.body}}",
            [.. TaskVariables, new("reminder.subject", "Стандартная тема напоминания"), new("reminder.body", "Стандартный текст напоминания")]),
        new(
            NotificationTemplateKeys.TaskCompleted,
            "Задача выполнена",
            "Уведомление постановщику о завершении задачи.",
            "Задача выполнена: {{task.title}}",
            "Задача выполнена: {{task.title}}\n\nИсполнитель: {{task.assigneeName}}\nОбъект: {{task.objectName}}\n{{approval.completionDetails}}\n{{task.completionResult}}",
            [.. TaskVariables, new("approval.completionDetails", "Согласующий и его резолюция"),
                new("task.completionResult", "Результат выполнения, если заполнен")]),
        new(
            NotificationTemplateKeys.TaskCancelled,
            "Задача отменена",
            "Уведомление участникам при отмене или удалении календарной задачи.",
            "Задача отменена: {{task.title}}",
            "{{actor.name}} отменил(а) календарную задачу: {{task.title}}\n\nОбъект: {{task.objectName}}\nСрок: {{task.dueAt}}\nДействие: {{task.cancelAction}}",
            [.. TaskVariables, new("task.cancelAction", "Как отменена задача")]),
        new(
            NotificationTemplateKeys.TaskScheduleConflict,
            "Конфликт расписания",
            "Уведомление о пересечении задачи с другими событиями.",
            "Конфликт расписания: {{task.title}}",
            "{{actor.name}} сохранил задачу, которая пересекается с другими событиями.\n\nЗадача: {{task.title}}\nСрок: {{task.dueAt}}\n\n{{conflicts}}",
            [.. TaskVariables, new("conflicts", "Список конфликтующих задач")]),
        new(
            NotificationTemplateKeys.TaskApprovalRequested,
            "Задача ожидает согласования",
            "Уведомление согласующему о задаче на проверке.",
            "Задача ожидает согласования: {{task.title}}",
            "{{actor.name}} отправил задачу на согласование.\n\nЗадача: {{task.title}}\nСогласующий: {{approval.approverName}}\nОбъект: {{task.objectName}}",
            [.. TaskVariables, new("approval.approverName", "Текущий согласующий")]),
        new(
            NotificationTemplateKeys.TaskApproved,
            "Задача согласована",
            "Уведомление после подтверждения результата задачи.",
            "Задача согласована: {{task.title}}",
            "{{actor.name}} согласовал задачу: {{task.title}}\n\nРезультат исполнителя: {{task.result}}\nРешение: {{approval.resolution}}",
            [.. TaskVariables, new("approval.resolution", "Комментарий согласующего")]),
        new(
            NotificationTemplateKeys.TaskRevisionRequested,
            "Возврат на доработку",
            "Уведомление при возврате задачи исполнителю.",
            "Задача возвращена на доработку: {{task.title}}",
            "{{actor.name}} вернул задачу на доработку: {{task.title}}\n\nРезультат исполнителя: {{task.result}}\nКомментарий: {{approval.resolution}}",
            [.. TaskVariables, new("approval.resolution", "Комментарий согласующего")]),
        new(
            NotificationTemplateKeys.TaskApprovalOverdue,
            "Просрочено согласование",
            "Уведомление о просроченном сроке согласования задачи.",
            "Просрочено согласование: {{task.title}}",
            "Срок согласования задачи истек.\n\nЗадача: {{task.title}}\nСогласующий: {{approval.approverName}}\nСрок согласования: {{approval.dueAt}}\nОбъект: {{task.objectName}}",
            [.. TaskVariables, new("approval.approverName", "Текущий согласующий"), new("approval.dueAt", "Срок согласования")]),
        new(
            NotificationTemplateKeys.CalendarAccessChanged,
            "Изменена видимость календарей",
            "Уведомление сотрудникам роли, когда администратор меняет список доступных календарей.",
            "Изменена видимость календарей",
            "{{actor.name}} изменил(а) список календарей сотрудников, доступных вашей роли.\n\nДобавлены: {{calendar.added}}\nУбраны: {{calendar.removed}}",
            [new("actor.name", "Кто выполнил действие"), new("calendar.added", "Добавленные календари"), new("calendar.removed", "Убранные календари")]),
        new(
            NotificationTemplateKeys.ExternalCalendarSyncWarning,
            "Ошибка внешнего календаря",
            "Системное предупреждение администраторам о проблемах синхронизации Google или Яндекс календаря.",
            "Проблема синхронизации календаря: {{calendar.provider}}",
            "Внешний календарь {{calendar.provider}} сообщил о проблеме.\n\nОперация: {{calendar.operation}}\nЧто произошло: {{calendar.summary}}\n{{calendar.detailsBlock}}Проверьте подключение календаря и журнал синхронизации.",
            [
                new("calendar.provider", "Провайдер календаря"),
                new("calendar.operation", "Операция синхронизации"),
                new("calendar.summary", "Краткое описание ошибки"),
                new("calendar.details", "Технические детали"),
                new("calendar.detailsBlock", "Строка технических деталей, если заполнена")
            ]),
        new(
            NotificationTemplateKeys.TaskChanged,
            "Изменения по задаче",
            "Уведомление участникам при изменении важных полей задачи.",
            "{{task.changeSubject}}",
            "Изменения:\n{{task.changes}}\n\nЗадача: {{task.title}}\nАвтор изменения: {{actor.name}}\nКлиент/дело: {{task.objectName}}\nТекущий срок: {{task.dueAt}}\n\n{{task.commentBlock}}",
            [.. TaskVariables, new("task.changes", "Список изменений"), new("task.commentBlock", "Комментарий к изменению, если заполнен"), new("task.changeSubject", "Тема уведомления с учетом типа изменения")]),
        new(
            NotificationTemplateKeys.TaskComment,
            "Комментарий по задаче",
            "Уведомление о новом комментарии в задаче.",
            "Комментарий по задаче: {{task.title}}",
            "{{comment.authorName}} добавил комментарий к задаче: {{task.title}}\n\n{{comment.text}}",
            [.. TaskVariables, new("comment.authorName", "Автор комментария"), new("comment.text", "Текст комментария")]),
        new(
            NotificationTemplateKeys.CaseInactivityControl,
            "Автоконтроль дела",
            "Уведомление о контрольной задаче по делу без активности.",
            "Автоконтроль дела: {{task.objectName}}",
            "По делу {{task.objectName}} давно не было активных задач.\n\nСоздана контрольная задача: {{task.title}}\nПериод без активной задачи: {{case.daysWithoutActiveTask}} дн.",
            [.. TaskVariables, new("case.daysWithoutActiveTask", "Дней без активной задачи")]),
        new(
            NotificationTemplateKeys.CourtHearing,
            "Судебное заседание",
            "Уведомление ответственным по делу при назначении или переносе судебного заседания.",
            "Судебное заседание: {{case.title}}",
            "{{actor.name}} {{courtEvent.action}} судебное заседание по делу {{case.title}}.\n\nСобытие: {{courtEvent.title}}\nДата: {{courtEvent.scheduledAt}}\nСуд: {{courtEvent.courtName}}\nНомер в суде: {{courtEvent.courtCaseNumber}}\nСтатус: {{courtEvent.status}}",
            CourtEventVariables),
        new(
            NotificationTemplateKeys.CourtHearingRescheduled,
            "Перенос судебного заседания",
            "Уведомление ответственным по делу при изменении даты судебного заседания.",
            "Перенесено судебное заседание: {{case.title}}",
            "{{actor.name}} перенёс(ла) судебное заседание по делу {{case.title}}. Проверьте новую дату и подготовку.\n\nСобытие: {{courtEvent.title}}\nНовая дата: {{courtEvent.scheduledAt}}\nСуд: {{courtEvent.courtName}}\nНомер в суде: {{courtEvent.courtCaseNumber}}\nСтатус: {{courtEvent.status}}",
            CourtEventVariables),
        new(
            NotificationTemplateKeys.CourtStatusChanged,
            "Изменение судебного статуса",
            "Уведомление ответственным по делу при изменении движения или статуса судебного события.",
            "Изменился судебный статус: {{case.title}}",
            "{{actor.name}} {{courtEvent.action}} судебное событие по делу {{case.title}}.\n\nСобытие: {{courtEvent.title}}\nДата: {{courtEvent.scheduledAt}}\nСтатус: {{courtEvent.status}}\nРезультат: {{courtEvent.result}}",
            CourtEventVariables),
        new(
            NotificationTemplateKeys.CourtDecisionRecorded,
            "Судебное решение зафиксировано",
            "Уведомление ответственным по делу при фиксации судебного решения без утверждения о публикации текста акта.",
            "Зафиксировано судебное решение: {{case.title}}",
            "{{actor.name}} {{courtEvent.action}} судебное решение по делу {{case.title}}.\n\nСобытие: {{courtEvent.title}}\nДата: {{courtEvent.scheduledAt}}\nСуд: {{courtEvent.courtName}}\nРезультат: {{courtEvent.result}}",
            CourtEventVariables),
        new(
            NotificationTemplateKeys.CourtDecisionPublished,
            "Публикация судебного акта",
            "Уведомление ответственным по делу только при подтверждённой публикации текста судебного акта.",
            "Опубликован судебный акт: {{case.title}}",
            "{{actor.name}} {{courtEvent.action}} судебный результат по делу {{case.title}}.\n\nСобытие: {{courtEvent.title}}\nДата: {{courtEvent.scheduledAt}}\nСуд: {{courtEvent.courtName}}\nРезультат: {{courtEvent.result}}",
            CourtEventVariables),
        new(
            NotificationTemplateKeys.CourtSyncFailed,
            "Ошибка судебной синхронизации",
            "Уведомление ответственным по делу, когда судебный источник не удалось проверить.",
            "Не удалось проверить судебный источник: {{case.title}}",
            "Судебный источник по делу {{case.title}} не удалось проверить.\n\nСуд: {{courtEvent.courtName}}\nНомер в суде: {{courtEvent.courtCaseNumber}}\nЧто произошло: {{courtEvent.result}}",
            CourtEventVariables),
        new(
            NotificationTemplateKeys.CaseProceduralDeadline,
            "Процессуальный срок",
            "Уведомление ответственным по делу при создании, переносе, закрытии или приближении процессуального срока.",
            "{{deadline.action}}: {{case.title}}",
            "{{actor.name}} {{deadline.action}} по делу {{case.title}}.\n\nСрок: {{deadline.title}}\nДата: {{deadline.dueAt}}\nСтатус: {{deadline.status}}\nПредупреждать за дней: {{deadline.warningDaysBefore}}\nПримечание: {{deadline.notes}}",
            ProceduralDeadlineVariables),
        new(
            NotificationTemplateKeys.CaseDocument,
            "Документы дела",
            "Уведомление ответственным по делу при загрузке, формировании, обновлении, удалении документа или статусе, требующем действия.",
            "{{document.action}}: {{document.fileName}}",
            "{{actor.name}} {{document.action}} по делу {{case.title}}.\n\nДокумент: {{document.fileName}}\nТип: {{document.type}}\nСтатус: {{document.status}}\nВерсия: {{document.version}}\nТребуется действие: {{document.requiresAction}}",
            CaseDocumentVariables),
        new(
            NotificationTemplateKeys.CaseConversation,
            "Переписка дела",
            "Уведомление участникам дела о новом сообщении во внутренней переписке.",
            "Новое сообщение по делу: {{case.title}}",
            "{{actor.name}} написал(а) сообщение по делу {{case.title}}.\n\nСообщение: {{conversation.preview}}\nВложений: {{conversation.attachmentCount}}\nДата: {{conversation.occurredAt}}",
            CaseConversationVariables),
        new(
            NotificationTemplateKeys.CaseAccessRequested,
            "Запрос доступа к делу",
            "Уведомление руководителю или ответственному, когда сотрудник просит доступ к скрытому делу.",
            "Запрошен доступ к делу: {{case.title}}",
            "{{access.requesterName}} запросил(а) доступ к скрытому делу {{case.title}}.\n\nКонтрагент: {{case.ownerName}}\nПричина: {{access.reason}}\nДата запроса: {{access.requestedAt}}",
            CaseAccessVariables),
        new(
            NotificationTemplateKeys.CaseAccessResolved,
            "Решение по доступу к делу",
            "Уведомление заявителю, когда руководитель разрешил или отклонил доступ к скрытому делу.",
            "Доступ к делу {{access.decision}}: {{case.title}}",
            "{{actor.name}}: доступ к делу {{access.decision}}.\n\nДело: {{case.title}}\nКонтрагент: {{case.ownerName}}\nКомментарий: {{access.comment}}\nДата решения: {{access.resolvedAt}}",
            CaseAccessVariables),
        new(
            NotificationTemplateKeys.NoteMention,
            "Упоминание в заметке",
            "Уведомление сотруднику, которого упомянули на доске заметок.",
            "Вас упомянули в заметке",
            "{{actor.name}} упомянул(а) вас на доске «{{note.boardTitle}}».\n\nЗаметка: {{note.preview}}",
            [
                new("actor.name", "Кто упомянул"),
                new("note.boardTitle", "Название доски"),
                new("note.preview", "Короткий текст заметки")
            ]),
        new(
            NotificationTemplateKeys.NoteAssigned,
            "Назначена заметка",
            "Уведомление ответственному сотруднику при назначении заметки.",
            "Вам назначена заметка",
            "{{actor.name}} назначил(а) вам заметку на доске «{{note.boardTitle}}».\n\nСрок: {{note.reminderAt}}\nЗаметка: {{note.preview}}",
            [
                new("actor.name", "Кто назначил"),
                new("note.boardTitle", "Название доски"),
                new("note.reminderAt", "Срок напоминания"),
                new("note.preview", "Короткий текст заметки")
            ]),
        new(
            NotificationTemplateKeys.NoteReminder,
            "Напоминание по заметке",
            "Уведомление ответственному сотруднику при наступлении срока заметки.",
            "Напоминание по заметке",
            "Наступил срок заметки на доске «{{note.boardTitle}}».\n\nСрок: {{note.reminderAt}}\nЗаметка: {{note.preview}}",
            [
                new("note.boardTitle", "Название доски"),
                new("note.reminderAt", "Срок напоминания"),
                new("note.preview", "Короткий текст заметки")
            ]),
        new(
            NotificationTemplateKeys.NoteImportantChanged,
            "Важная заметка",
            "Уведомление участникам общей доски о закрепленной важной заметке.",
            "Важная заметка на общей доске",
            "{{actor.name}} {{note.action}} на доске «{{note.boardTitle}}».\n\nЗаметка: {{note.preview}}",
            [
                new("actor.name", "Кто изменил"),
                new("note.action", "Что произошло"),
                new("note.boardTitle", "Название доски"),
                new("note.preview", "Короткий текст заметки")
            ]),
        new(
            NotificationTemplateKeys.PaymentAssigned,
            "Назначен платеж",
            "Уведомление ответственному при назначении платежа.",
            "Вам назначен платеж",
            "{{actor.name}} назначил(а) вам платеж: {{payment.title}}\n\nДата: {{payment.date}}\nСумма: {{payment.amount}}\nСтатус: {{payment.status}}",
            PaymentVariables),
        new(
            NotificationTemplateKeys.PaymentChanged,
            "Изменение платежа",
            "Уведомление ответственному при изменении важных параметров платежа.",
            "Изменен платеж: {{payment.title}}",
            "{{actor.name}} изменил(а) платеж: {{payment.title}}\n\nИзменения:\n{{payment.changes}}\n\nДата: {{payment.date}}\nСумма: {{payment.amount}}\nСтатус: {{payment.status}}",
            PaymentVariables),
        new(
            NotificationTemplateKeys.InvoiceCreated,
            "Создан счет",
            "Уведомление ответственному при создании счета.",
            "Создан счет №{{invoice.number}}",
            "{{actor.name}} создал(а) счет №{{invoice.number}}: {{invoice.title}}\n\nДата счета: {{invoice.date}}\nСрок оплаты: {{invoice.dueDate}}\nСумма: {{invoice.amount}}\nСтатус: {{invoice.workflowStatus}}",
            InvoiceVariables),
        new(
            NotificationTemplateKeys.InvoiceChanged,
            "Изменение счета",
            "Уведомление ответственному при изменении важного состояния счета.",
            "Изменен счет №{{invoice.number}}",
            "{{actor.name}} изменил(а) счет №{{invoice.number}}: {{invoice.title}}\n\nИзменения:\n{{invoice.changes}}\n\nСрок оплаты: {{invoice.dueDate}}\nСумма: {{invoice.amount}}\nСтатус: {{invoice.workflowStatus}}",
            InvoiceVariables),
        new(
            NotificationTemplateKeys.ActCreated,
            "Создан акт",
            "Уведомление ответственному при создании акта.",
            "Создан акт №{{act.number}}",
            "{{actor.name}} создал(а) акт №{{act.number}}: {{act.title}}\n\nДата акта: {{act.date}}\nСумма: {{act.amount}}\nСтатус: {{act.workflowStatus}}",
            ActVariables),
        new(
            NotificationTemplateKeys.ActChanged,
            "Изменение акта",
            "Уведомление ответственному при изменении важного состояния акта.",
            "Изменен акт №{{act.number}}",
            "{{actor.name}} изменил(а) акт №{{act.number}}: {{act.title}}\n\nИзменения:\n{{act.changes}}\n\nДата акта: {{act.date}}\nСумма: {{act.amount}}\nСтатус: {{act.workflowStatus}}",
            ActVariables),
        new(
            NotificationTemplateKeys.ContractCreated,
            "Создан договор",
            "Уведомление ответственным при создании договора.",
            "Создан договор №{{contract.number}}",
            "{{actor.name}} создал(а) договор №{{contract.number}}: {{contract.title}}\n\nДата договора: {{contract.date}}\nСрок действия: {{contract.validUntil}}\nСумма: {{contract.amount}}\nСтатус: {{contract.status}}",
            ContractVariables),
        new(
            NotificationTemplateKeys.ContractChanged,
            "Изменение договора",
            "Уведомление ответственным при изменении важных параметров договора.",
            "Изменен договор №{{contract.number}}",
            "{{actor.name}} изменил(а) договор №{{contract.number}}: {{contract.title}}\n\nИзменения:\n{{contract.changes}}\n\nСрок действия: {{contract.validUntil}}\nСумма: {{contract.amount}}\nСтатус: {{contract.status}}",
            ContractVariables),
        new(
            NotificationTemplateKeys.ContractExpiring,
            "Истекает срок договора",
            "Уведомление ответственным о приближении окончания договора.",
            "Истекает срок договора №{{contract.number}}",
            "Срок договора №{{contract.number}} подходит к концу.\n\nДоговор: {{contract.title}}\nДата окончания: {{contract.validUntil}}\nОсталось дней: {{contract.daysLeft}}\nСтатус: {{contract.status}}",
            ContractVariables),
        new(
            NotificationTemplateKeys.SmsTaskReminder,
            "SMS: срочная задача",
            "Короткий текст SMS для срочного срока, просрочки или напоминания по задаче.",
            "SMS: срочная задача",
            "CRM: задача \"{{task.title}}\". Срок: {{task.dueAt}}. Исполнитель: {{task.assigneeName}}. Объект: {{task.objectName}}.",
            TaskVariables),
        new(
            NotificationTemplateKeys.SmsTaskApprovalRequested,
            "SMS: согласование задачи",
            "Короткий текст SMS для задачи, которая ожидает решения согласующего.",
            "SMS: согласование задачи",
            "CRM: задача \"{{task.title}}\" ждет согласования. Согласующий: {{approval.approverName}}. Срок: {{approval.dueAt}}.",
            [.. TaskVariables, new("approval.approverName", "Текущий согласующий"), new("approval.dueAt", "Срок согласования")]),
        new(
            NotificationTemplateKeys.SmsCourtEvent,
            "SMS: судебное событие",
            "Короткий текст SMS для судебного заседания, статуса или опубликованного результата по делу.",
            "SMS: судебное событие",
            "CRM: судебное событие по делу \"{{case.title}}\". {{courtEvent.title}}. Дата: {{courtEvent.scheduledAt}}. Суд: {{courtEvent.courtName}}.",
            CourtEventVariables),
        new(
            NotificationTemplateKeys.SmsCaseProceduralDeadline,
            "SMS: процессуальный срок",
            "Короткий текст SMS для нового, перенесенного, закрытого или приближающегося процессуального срока.",
            "SMS: процессуальный срок",
            "CRM: {{deadline.action}} по делу \"{{case.title}}\". Срок: {{deadline.title}} до {{deadline.dueAt}}. Статус: {{deadline.status}}.",
            ProceduralDeadlineVariables),
        new(
            NotificationTemplateKeys.SmsWorkOrderApproval,
            "SMS: согласование заказ-наряда",
            "Короткий текст SMS для будущего сценария клиентского согласования заказ-наряда.",
            "SMS: согласование заказ-наряда",
            "CRM: {{client.name}}, заказ-наряд \"{{workOrder.title}}\" по делу \"{{case.title}}\" ожидает согласования. Сумма: {{workOrder.totalAmount}}. {{workOrder.approvalUrl}}",
            WorkOrderVariables)
    ];

    public static NotificationTemplateDefinition? Find(string key)
        => All.FirstOrDefault(item => string.Equals(item.Key, key, StringComparison.OrdinalIgnoreCase));

    public static string Render(string template, IReadOnlyDictionary<string, string?> values)
        => PlaceholderRegex.Replace(template, match =>
        {
            var key = match.Groups[1].Value;
            return values.TryGetValue(key, out var value) ? value ?? string.Empty : string.Empty;
        }).Trim();

    public static Dictionary<string, string?> MergeValues(params IReadOnlyDictionary<string, string?>[] sources)
    {
        var result = new Dictionary<string, string?>(StringComparer.OrdinalIgnoreCase);
        foreach (var source in sources)
        {
            foreach (var pair in source)
            {
                result[pair.Key] = pair.Value;
            }
        }

        return result;
    }

    public static string NormalizeLineBreaks(string value)
        => value.Replace("\r\n", "\n").Replace('\r', '\n');

    public static string CompactBlankLines(string value)
    {
        var lines = NormalizeLineBreaks(value).Split('\n');
        var builder = new StringBuilder();
        var blankCount = 0;
        foreach (var raw in lines)
        {
            var line = raw.TrimEnd();
            if (string.IsNullOrWhiteSpace(line))
            {
                blankCount++;
                if (blankCount > 1)
                {
                    continue;
                }
            }
            else
            {
                blankCount = 0;
            }

            builder.AppendLine(line);
        }

        return builder.ToString().Trim();
    }
}
