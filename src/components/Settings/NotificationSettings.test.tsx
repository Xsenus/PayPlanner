import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ToastContext, type ToastContextValue } from '../../contexts/toastContextCore';
import { apiService } from '../../services/api';
import type { NotificationPurposeDto, NotificationSenderDto } from '../../services/api';
import {
  notificationPurposesForChannel,
  notificationDeliveryChannelLabel,
  MaxDiagnosticsPanel,
  DeliveryLogPanel,
  SenderTable,
  SMS_TEST_DELIVERY_GRID_CLASS,
} from './NotificationSettings';

const sender: NotificationSenderDto = {
  id: 17,
  channel: 'email',
  name: 'Основной SMTP-отправитель с длинным названием',
  isEnabled: true,
  ready: true,
  purposes: ['system'],
  sortOrder: 10,
  email: {
    smtpHost: 'smtp.example.test',
    smtpPort: 587,
    smtpUsername: 'notifications@example.test',
    fromEmail: 'notifications@example.test',
    fromName: 'ElitPravo CRM',
    enableSsl: true,
    smtpPasswordSet: true,
  },
  createdAt: '2026-08-04T00:00:00Z',
};

describe('SenderTable', () => {
  it('ограничивает широкую таблицу карточкой и оставляет горизонтальную прокрутку внутри неё', () => {
    render(
      <SenderTable
        channel="email"
        title="Email отправители"
        description="Отправители системных уведомлений"
        senders={[sender]}
        purposes={[{ key: 'system', label: 'Системные', description: 'Системные уведомления', channels: ['email'] }]}
        onCreate={vi.fn()}
        onOpen={vi.fn()}
        canEdit
      />,
    );

    expect(screen.getByTestId('notification-sender-table').className).toContain('min-w-0');
    expect(screen.getByTestId('notification-sender-table').className).toContain('max-w-full');
    expect(screen.getByTestId('notification-sender-table-scroll').className).toContain('max-w-full');
    expect(screen.getByTestId('notification-sender-table-scroll').className).toContain('overflow-x-auto');
    expect(screen.getByText('Основной SMTP-отправитель с длинным названием')).not.toBeNull();
  });
});

describe('адаптивная раскладка уведомлений', () => {
  it('не включает широкую форму тестовой SMS внутри узкой рабочей области настроек', () => {
    expect(SMS_TEST_DELIVERY_GRID_CLASS).toContain('min-w-0');
    expect(SMS_TEST_DELIVERY_GRID_CLASS).toContain('2xl:grid-cols-[minmax(0,0.8fr)_minmax(0,1.4fr)_auto]');
    expect(SMS_TEST_DELIVERY_GRID_CLASS).not.toContain('lg:grid-cols');
  });
});

describe('сценарии отправителей', () => {
  const purposes: NotificationPurposeDto[] = [
    { key: 'telegramAuth', label: 'Вход через Telegram', description: 'Авторизация', channels: ['telegram'] },
    { key: 'contractClient', label: 'Письма клиентам', description: 'Договоры', channels: ['email'] },
    { key: 'manualTest', label: 'Ручные сообщения', description: 'Тест', channels: ['email', 'telegram'] },
  ];

  it('показывает Email-отправителю только применимые сценарии', () => {
    expect(notificationPurposesForChannel(purposes, 'email').map((item) => item.key)).toEqual([
      'contractClient',
      'manualTest',
    ]);
  });

  it('не предлагает Telegram-боту сценарий договорных писем', () => {
    expect(notificationPurposesForChannel(purposes, 'telegram').map((item) => item.key)).toEqual([
      'telegramAuth',
      'manualTest',
    ]);
  });

  it('сохраняет совместимость со старым ответом API без списка каналов', () => {
    const legacyPurposes = purposes.map(({ channels, ...purpose }) => {
      void channels;
      return purpose;
    });

    expect(notificationPurposesForChannel(legacyPurposes, 'email').map((item) => item.key)).toEqual([
      'contractClient',
      'manualTest',
    ]);
    expect(notificationPurposesForChannel(legacyPurposes, 'telegram').map((item) => item.key)).toEqual([
      'telegramAuth',
      'manualTest',
    ]);
  });
});

describe('журнал доставки', () => {
  it.each(['success', 'lost response', 'revoked permission'] as const)('проверяет журнал после повтора MAX (%s)', async outcome => {
    let messages = Array.from({ length: 22 }, (_, index) => ({
      publicId: String(index + 1), eventKey: 'test', scenario: 'notifications', bodyPreview: '', recipientUserId: index + 1,
      status: index < 20 ? 'queued' : 'failed', attemptCount: 1, maxAttempts: 3, createdAt: '2026-11-13T00:00:00Z',
    }));
    const getMessages = vi.spyOn(apiService, 'getMaxOutboxMessages').mockImplementation(async (limit = 20, filters) => {
      const start = filters?.skip ?? 0;
      return messages.slice(start, start + limit);
    });
    let finish!: () => void;
    let reject!: (reason: Error) => void;
    const retry = vi.spyOn(apiService, 'retryMaxOutboxMessage').mockImplementation(() => new Promise<void>((resolve, fail) => {
      finish = resolve;
      reject = fail;
    }));
    const toast = { error: vi.fn(), success: vi.fn() } as unknown as ToastContextValue;
    const panel = (canEdit: boolean) => (
      <ToastContext.Provider value={toast}>
        <MaxDiagnosticsPanel settings={null} saving={false} canEdit={canEdit} onSave={vi.fn()} setForm={vi.fn()}
          form={{
            enabled: true, botToken: '', keepExistingBotToken: true, webhookSecret: '', keepExistingWebhookSecret: true,
            notificationsEnabled: true, documentsEnabled: false, correspondenceEnabled: false, confirmationsEnabled: false,
            emergencyStop: false, quietHoursEnabled: false, quietHoursStart: '20:00', quietHoursEnd: '09:00',
            quietHoursTimeZone: 'Asia/Novosibirsk', dailyLimitPerRecipient: 20, technicalPayloadRetentionDays: 30,
          }} />
      </ToastContext.Provider>
    );
    try {
      const view = render(panel(true));
      fireEvent.click(await screen.findByRole('button', { name: 'Следующая страница' }));
      const [first, second] = await screen.findAllByRole('button', { name: 'Повторить' });
      fireEvent.click(first);
      expect(second).toHaveProperty('disabled', true);
      fireEvent.click(second);
      expect(retry).toHaveBeenCalledExactlyOnceWith('21');
      if (outcome === 'revoked permission') {
        const readsBefore = getMessages.mock.calls.length;
        view.rerender(panel(false));
        await act(async () => { finish(); });
        expect(toast.success).not.toHaveBeenCalled();
        expect(toast.error).not.toHaveBeenCalled();
        expect(getMessages).toHaveBeenCalledTimes(readsBefore);
        expect(screen.queryByRole('button', { name: 'Повторить' })).toBeNull();
        return;
      }
      messages = messages.map(item => item.publicId === '21' ? { ...item, status: 'queued' } : item);
      await act(async () => { if (outcome === 'lost response') reject(new Error('Ответ не получен')); else finish(); });

      const recipient = await screen.findByText('Сотрудник №21');
      expect(within(recipient.parentElement!).getByText('В очереди')).toBeTruthy();
      expect(screen.getByText('Страница 2')).toBeTruthy();
      expect(screen.getAllByRole('button', { name: 'Повторить' })).toHaveLength(1);
      expect(getMessages).toHaveBeenLastCalledWith(21, expect.objectContaining({ skip: 20 }));
      expect(toast.success).toHaveBeenCalledTimes(outcome === 'success' ? 1 : 0);
    } finally {
      getMessages.mockRestore();
      retry.mockRestore();
    }
  });

  it('показывает причину отмены MAX и исключает повтор при неизвестном исходе', async () => {
    const initialDeliveries = [
      ['cancelled', 'task-assignment-no-longer-current'],
      ['cancelled', 'task-reminder-task-closed'],
      ['cancelled', 'task-reminder-duplicate'],
      ['cancelled', 'task-completion-duplicate'],
      ['cancelled', 'task-assignment-duplicate'],
      ['cancelled', 'task-reminder-recipient-not-assigned'],
      ['cancelled', 'task-reminder-settings-changed'],
      ['cancelled', 'task-reminder-outside-current-schedule'],
      ['cancelled', 'task-due-at-no-longer-current'],
      ['cancelled', 'task-removal-no-longer-current'],
      ['cancelled', 'task-reassignment-replaced'],
      ['cancelled', 'task-change-no-longer-current'],
      ['cancelled', 'task-reminder-schedule-unconfirmed'],
      ['cancelled', 'task-approval-no-longer-current'],
      ['cancelled', 'task-approval-decision-no-longer-current'],
      ['cancelled', 'task-deadline-request-no-longer-current'],
      ['cancelled', 'task-deadline-decision-no-longer-current'],
      ['cancelled', 'task-source-unresolved'],
      ['cancelled', 'task-schedule-conflict-no-longer-current'],
      ['cancelled', 'task-cancellation-no-longer-current'],
      ['cancelled', 'task-cancellation-duplicate'],
      ['cancelled', 'task-due-at-duplicate'],
      ['cancelled', 'task-comment-duplicate'],
      ['cancelled', 'recipient-link-conflict'],
      ['failed', 'delivery-outcome-unknown'],
      ['failed', 'provider-timeout'],
      ['cancelled', 'future-reason'],
      ['queued', ''],
    ].map(([status, lastErrorCode], index) => ({
      publicId: String(index + 1), eventKey: 'test', scenario: 'notifications', bodyPreview: 'Текст сообщения',
      status, lastErrorCode, deliveryUnconfirmed: lastErrorCode === 'provider-timeout' || undefined,
      providerMessageId: 'mid.do-not-show',
      attemptCount: 1, maxAttempts: 3, createdAt: '2026-11-13T00:00:00Z',
      nextAttemptAt: '2026-11-13T03:00:00Z',
    }));
    const getMessages = vi.spyOn(apiService, 'getMaxOutboxMessages').mockImplementation(async (limit = 20, filters) => {
      const start = filters?.skip ?? 0;
      return initialDeliveries.slice(start, start + limit);
    });
    const toast = { error: vi.fn() } as unknown as ToastContextValue;
    try {
      render(
        <ToastContext.Provider value={toast}>
          <MaxDiagnosticsPanel settings={null} saving={false} canEdit onSave={vi.fn()} setForm={vi.fn()}
            form={{
              enabled: true, botToken: '', keepExistingBotToken: true, webhookSecret: '', keepExistingWebhookSecret: true,
              notificationsEnabled: true, documentsEnabled: false, correspondenceEnabled: false, confirmationsEnabled: false,
              emergencyStop: false, quietHoursEnabled: false, quietHoursStart: '20:00', quietHoursEnd: '09:00',
              quietHoursTimeZone: 'Asia/Novosibirsk', dailyLimitPerRecipient: 20, technicalPayloadRetentionDays: 30,
            }}
          />
        </ToastContext.Provider>,
      );

      const reason = await screen.findByText('Назначение устарело, задача закрыта или получатель потерял доступ.');
      expect(reason.getAttribute('title')).toBe('task-assignment-no-longer-current');
      expect(screen.getByText('Задача завершена или отменена.', { selector: 'span' }).getAttribute('title')).toBe('task-reminder-task-closed');
      expect(screen.getByText('По этому напоминанию уже есть отправка или попытка с неизвестным результатом.', { selector: 'span' })
        .getAttribute('title')).toBe('task-reminder-duplicate');
      const duplicateCompletionReason = 'По этому завершению уже есть отправка или попытка с неизвестным результатом.';
      expect(screen.getByText(duplicateCompletionReason, { selector: 'span' }).getAttribute('title')).toBe('task-completion-duplicate');
      expect(screen.getByText(duplicateCompletionReason, { selector: 'option' })).toHaveProperty('value', 'task-completion-duplicate');
      const duplicateAssignmentReason = 'По этому назначению уже есть отправка или попытка с неизвестным результатом.';
      expect(screen.getByText(duplicateAssignmentReason, { selector: 'span' }).getAttribute('title')).toBe('task-assignment-duplicate');
      expect(screen.getByText(duplicateAssignmentReason, { selector: 'option' })).toHaveProperty('value', 'task-assignment-duplicate');
      expect(screen.getByText('Получатель больше не указан исполнителем задачи.', { selector: 'span' })).toBeTruthy();
      expect(screen.getByText('Этот вид напоминания или уведомления в CRM выключены в задаче.', { selector: 'span' })).toBeTruthy();
      expect(screen.getByText('Напоминание не соответствует текущему сроку или времени отправки.', { selector: 'span' })).toBeTruthy();
      const dueAtReason = 'Срок изменился, задача закрыта или получатель больше не участвует в задаче.';
      expect(screen.getByText(dueAtReason, { selector: 'span' }).getAttribute('title')).toBe('task-due-at-no-longer-current');
      expect(screen.getByText(dueAtReason, { selector: 'option' })).toHaveProperty('value', 'task-due-at-no-longer-current');
      const removalReason = 'Задача закрыта или снятие с исполнителя больше не актуально.';
      expect(screen.getByText(removalReason, { selector: 'span' }).getAttribute('title')).toBe('task-removal-no-longer-current');
      expect(screen.getByText(removalReason, { selector: 'option' })).toHaveProperty('value', 'task-removal-no-longer-current');
      const reassignmentReplaced = 'По этой задаче и сотруднику уже есть более свежее уведомление о смене исполнителя.';
      expect(screen.getByText(reassignmentReplaced, { selector: 'span' }).getAttribute('title')).toBe('task-reassignment-replaced');
      expect(screen.getByText(reassignmentReplaced, { selector: 'option' })).toHaveProperty('value', 'task-reassignment-replaced');
      const changeReason = 'Задача закрыта, изменение устарело или получатель больше не участвует в задаче.';
      expect(screen.getByText(changeReason, { selector: 'span' }).getAttribute('title')).toBe('task-change-no-longer-current');
      expect(screen.getByText('Не удалось подтвердить время или задачу исходного напоминания.')).toBeTruthy();
      expect(screen.getByText('Согласование, срок или получатель изменились либо задача недоступна.')).toBeTruthy();
      expect(screen.getByText('Решение по согласованию устарело, получатель больше не участвует или задача недоступна.', { selector: 'span' })
        .getAttribute('title')).toBe('task-approval-decision-no-longer-current');
      expect(screen.getByText('Запрос переноса срока уже обработан, переназначен или задача недоступна.', { selector: 'span' })
        .getAttribute('title')).toBe('task-deadline-request-no-longer-current');
      expect(screen.getByText('Решение по переносу срока устарело, получатель больше не участвует или задача недоступна.', { selector: 'span' })
        .getAttribute('title')).toBe('task-deadline-decision-no-longer-current');
      const sourceReason = 'Не удалось подтвердить задачу или событие уведомления.';
      expect(screen.getByText(sourceReason, { selector: 'span' }).getAttribute('title')).toBe('task-source-unresolved');
      expect(screen.getByText(sourceReason, { selector: 'option' })).toHaveProperty('value', 'task-source-unresolved');
      const scheduleReason = 'Пересечение задач больше не актуально или задача недоступна получателю.';
      expect(screen.getByText(scheduleReason, { selector: 'span' }).getAttribute('title')).toBe('task-schedule-conflict-no-longer-current');
      expect(screen.getByText(scheduleReason, { selector: 'option' })).toHaveProperty('value', 'task-schedule-conflict-no-longer-current');
      const cancellationReason = 'Отмена задачи устарела, не подтверждена или задача недоступна получателю.';
      expect(screen.getByText(cancellationReason, { selector: 'span' }).getAttribute('title')).toBe('task-cancellation-no-longer-current');
      expect(screen.getByText(cancellationReason, { selector: 'option' })).toHaveProperty('value', 'task-cancellation-no-longer-current');
      fireEvent.click(screen.getByRole('button', { name: 'Следующая страница' }));
      const duplicateCancellationReason = 'По этой отмене задачи уже есть отправка или попытка с неизвестным результатом.';
      expect((await screen.findByText(duplicateCancellationReason, { selector: 'span' })).getAttribute('title')).toBe('task-cancellation-duplicate');
      expect(screen.getByText(duplicateCancellationReason, { selector: 'option' })).toHaveProperty('value', 'task-cancellation-duplicate');
      const duplicateDeadlineReason = 'По этому изменению срока уже есть отправка или попытка с неизвестным результатом.';
      expect((await screen.findByText(duplicateDeadlineReason, { selector: 'span' })).getAttribute('title')).toBe('task-due-at-duplicate');
      expect(screen.getByText(duplicateDeadlineReason, { selector: 'option' })).toHaveProperty('value', 'task-due-at-duplicate');
      const duplicateCommentReason = 'По этому комментарию уже есть отправка или попытка с неизвестным результатом.';
      expect(screen.getByText(duplicateCommentReason, { selector: 'span' }).getAttribute('title')).toBe('task-comment-duplicate');
      expect(screen.getByText(duplicateCommentReason, { selector: 'option' })).toHaveProperty('value', 'task-comment-duplicate');
      const recipientConflict = 'Один аккаунт MAX привязан к разным получателям CRM.';
      expect((await screen.findByText(recipientConflict, { selector: 'span' })).getAttribute('title')).toBe('recipient-link-conflict');
      expect(screen.getByText(recipientConflict, { selector: 'option' })).toHaveProperty('value', 'recipient-link-conflict');
      expect(screen.getByText('future-reason')).toBeTruthy();
      expect(screen.getAllByText('MAX не подтвердил доставку')).toHaveLength(2);
      expect(screen.queryByRole('button', { name: 'Повторить' })).toBeNull();
      expect(screen.queryByText('Текст сообщения')).toBeNull();
      expect(screen.queryByText('mid.do-not-show')).toBeNull();
      expect(screen.queryByRole('link', { name: /^Открыть задачу/ })).toBeNull();
      expect(screen.getAllByText(/^Следующая попытка /)).toHaveLength(1);

      const sent = {
        publicId: 'matching', eventKey: 'task:71:reminder:dailyOverdue:20261113', taskId: 71, scenario: 'notifications', bodyPreview: 'Текст сообщения',
        recipientUserId: 4, status: 'sent', attemptCount: 1, maxAttempts: 3, createdAt: '2026-11-13T00:00:00Z',
        sentAt: new Date(2026, 10, 13, 2).toISOString(),
      };
      getMessages.mockResolvedValueOnce([
        { ...sent, providerMessageId: 'mid.first' },
        { ...sent, publicId: 'same-event', sentAt: new Date(2026, 10, 13, 2, 1).toISOString(), providerMessageId: 'mid.second',
          createdAt: new Date(2026, 10, 12, 0, 58, 59).toISOString() },
        { ...sent, publicId: 'other-schedule', eventKey: 'task:71:reminder:atDue:20261112090000', taskEventLabel: 'Напоминание по задаче',
          createdAt: sent.sentAt },
        { ...sent, publicId: 'legacy-comment', eventKey: 'task:71:comment:10', taskId: null, taskEventLabel: 'Комментарий по задаче',
          createdAt: new Date(2026, 10, 13, 2, 1).toISOString() },
        { ...sent, publicId: 'hashed-assignment', eventKey: 'sha256:assignment', taskEventLabel: 'Новая задача' },
        { ...sent, publicId: 'invalid-reminder', eventKey: 'task:71:reminder:dailyOverdue:20260230', taskEventLabel: 'Старое напоминание' },
      ]);
      fireEvent.change(screen.getByRole('spinbutton', { name: 'Номер сотрудника' }), { target: { value: '4' } });
      fireEvent.change(screen.getByRole('spinbutton', { name: 'Номер задачи' }), { target: { value: '71' } });
      fireEvent.change(screen.getByLabelText('Дата отправки'), { target: { value: '2026-11-13' } });
      fireEvent.click(screen.getByRole('combobox', { name: /^Статус доставки/ }));
      fireEvent.click(screen.getByRole('option', { name: 'Отправлено' }));
      fireEvent.click(screen.getByRole('button', { name: 'Найти' }));
      expect(await screen.findAllByText('Сотрудник №4')).toHaveLength(6);
      const taskLinks = screen.getAllByRole('link', { name: 'Открыть задачу №71 в новой вкладке' });
      expect(taskLinks).toHaveLength(6);
      for (const [index, link] of taskLinks.entries()) {
        const timestamp = index === 1 ? new Date(2026, 10, 13, 2, 1).getTime() : Date.parse(sent.sentAt);
        expect(link.getAttribute('href')).toBe(`/tasks/71#task-activity-71@${timestamp}`);
        expect(link.getAttribute('target')).toBe('_blank');
        expect(link.getAttribute('rel')).toBe('noopener noreferrer');
      }
      expect(screen.getByText('Комментарий по задаче').parentElement?.textContent).toContain('Задача №71');
      expect(screen.getByText('Новая задача').parentElement?.textContent).toContain('Задача №71');
      expect(screen.queryByText('Напоминание по задаче')).toBeNull();
      expect(screen.getAllByText('Ежедневное напоминание о просрочке')).toHaveLength(2);
      expect(screen.getAllByText('День напоминания у получателя 13.11.2026')).toHaveLength(2);
      const originalDue = new Intl.DateTimeFormat('ru-RU', {
        day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit',
      }).format(new Date('2026-11-12T09:00:00Z'));
      expect(screen.getByText(`Исходный срок по времени браузера ${originalDue}`)).toBeTruthy();
      expect(screen.getByText('Старое напоминание').parentElement?.textContent).not.toContain('День напоминания у получателя');
      expect(screen.getAllByText(/^Отправлено \d/)).toHaveLength(6);
      expect(screen.getAllByText(/^Отправлено \d.*:\d{2}:\d{2}$/)).toHaveLength(6);
      expect(screen.getAllByText('По этому напоминанию на странице 2 · отправлено 2')).toHaveLength(2);
      expect(screen.getAllByText('ID сообщения в MAX:')).toHaveLength(2);
      expect(screen.getByText('mid.first', { selector: 'code' })).toBeTruthy();
      expect(screen.getByText('mid.second', { selector: 'code' })).toBeTruthy();
      expect(screen.getByText('От создания до отправки 1 дн. 1 ч 2 мин 1 с')).toBeTruthy();
      expect(screen.getByText('От создания до отправки менее 1 с')).toBeTruthy();
      expect(screen.getByText('Комментарий по задаче').parentElement?.textContent).not.toContain('От создания до отправки');
      expect(screen.getByText('Напоминание в срок').parentElement?.textContent).not.toContain('По этому напоминанию');
      expect(getMessages).toHaveBeenLastCalledWith(21, {
        recipientUserId: 4, taskId: 71, status: 'sent', signal: expect.any(AbortSignal),
        sentFrom: new Date(2026, 10, 13).toISOString(), sentBefore: new Date(2026, 10, 14).toISOString(),
      });
      expect(screen.queryByText('future-reason')).toBeNull();

      const providerSearch = screen.getByRole('searchbox', { name: 'ID сообщения в MAX' });
      fireEvent.change(providerSearch, { target: { value: ' mid.first ' } });
      getMessages.mockResolvedValueOnce([{ ...sent, providerMessageId: 'mid.first' }]);
      fireEvent.click(screen.getByRole('button', { name: 'Найти' }));
      expect(await screen.findByText('mid.first', { selector: 'code' })).toBeTruthy();
      expect(screen.queryByText('mid.second')).toBeNull();
      expect(getMessages).toHaveBeenLastCalledWith(21, expect.objectContaining({
        providerMessageId: 'mid.first', taskId: 71, recipientUserId: 4, status: 'sent',
      }));
      getMessages.mockResolvedValueOnce([{ ...sent, providerMessageId: 'mid.first-extra' }]);
      fireEvent.click(screen.getByRole('button', { name: 'Обновить' }));
      expect(await screen.findByText('Не удалось обновить журнал MAX.')).toBeTruthy();
      expect(screen.queryByText('mid.first-extra')).toBeNull();
      fireEvent.change(providerSearch, { target: { value: '' } });

      getMessages.mockResolvedValueOnce([{ ...sent, sentAt: new Date(2026, 10, 14).toISOString(), lastErrorCode: 'future-reason' }]);
      fireEvent.click(screen.getByRole('button', { name: 'Найти' }));
      expect(await screen.findByText('Не удалось обновить журнал MAX.')).toBeTruthy();
      expect(getMessages.mock.lastCall?.[1]).not.toHaveProperty('providerMessageId');
      expect(toast.error).toHaveBeenCalledWith('Сервер не применил фильтр журнала MAX.', 'MAX');
      expect(screen.queryByText('future-reason')).toBeNull();
      expect(screen.queryByText('Сотрудник №4')).toBeNull();

      const cancelled = { ...sent, status: 'cancelled', publicId: 'not-sent', sentAt: null,
        createdAt: new Date(2026, 10, 13, 6).toISOString(), cancelledAt: new Date(2026, 10, 13, 6, 3, 12).toISOString(),
        lastErrorCode: 'task-reminder-no-longer-current' };
      getMessages.mockResolvedValueOnce([cancelled]);
      fireEvent.click(screen.getByRole('combobox', { name: /^По какой дате искать/ }));
      fireEvent.click(screen.getByRole('option', { name: 'По созданию записи' }));
      expect(screen.getByLabelText('Дата создания записи')).toHaveProperty('value', '2026-11-13');
      fireEvent.click(screen.getByRole('combobox', { name: /^Статус доставки/ }));
      fireEvent.click(screen.getByRole('option', { name: 'Отменено' }));
      fireEvent.click(screen.getByRole('button', { name: 'Найти' }));
      expect(await screen.findByText('Напоминание больше не актуально или задача недоступна получателю.')).toBeTruthy();
      expect(screen.getByText(/^Отменено .*06:03:12$/)).toBeTruthy();
      expect(screen.getByText(/^Создано .*06:00:00$/)).toBeTruthy();
      expect(screen.getByText('От создания до отмены 3 мин 12 с')).toBeTruthy();
      expect(screen.queryByText(/^Отправлено \d/)).toBeNull();
      expect(getMessages).toHaveBeenLastCalledWith(21, {
        recipientUserId: 4, taskId: 71, status: 'cancelled', signal: expect.any(AbortSignal),
        createdFrom: new Date(2026, 10, 13).toISOString(), createdBefore: new Date(2026, 10, 14).toISOString(),
      });

      fireEvent.click(screen.getByRole('combobox', { name: /^Статус доставки/ }));
      fireEvent.click(screen.getByRole('option', { name: 'Отправлено' }));
      fireEvent.click(screen.getByRole('combobox', { name: /^По какой дате искать/ }));
      fireEvent.click(screen.getByRole('option', { name: 'По отмене доставки' }));
      expect(screen.getByLabelText('Дата отмены доставки')).toHaveProperty('value', '2026-11-13');
      expect(screen.getByRole('combobox', { name: /^Статус доставки/ }).textContent).toContain('Отменено');
      expect(screen.getByRole('combobox', { name: /^Статус доставки/ })).toHaveProperty('disabled', true);
      const older = { ...cancelled, createdAt: new Date(2026, 10, 12, 23).toISOString() };
      getMessages.mockResolvedValueOnce([older]);
      fireEvent.click(screen.getByRole('button', { name: 'Найти' }));
      expect(await screen.findByText(/^Создано .*23:00:00$/)).toBeTruthy();
      expect(getMessages).toHaveBeenLastCalledWith(21, {
        recipientUserId: 4, taskId: 71, status: 'cancelled', signal: expect.any(AbortSignal),
        cancelledFrom: new Date(2026, 10, 13).toISOString(), cancelledBefore: new Date(2026, 10, 14).toISOString(),
      });
      getMessages.mockResolvedValueOnce([{ ...older, cancelledAt: new Date(2026, 10, 14).toISOString() }]);
      fireEvent.click(screen.getByRole('button', { name: 'Обновить' }));
      expect(await screen.findByText('Не удалось обновить журнал MAX.')).toBeTruthy();
      expect(screen.queryByText(/^Создано .*23:00:00$/)).toBeNull();

      const cancelledFilters = {
        recipientUserId: 4, taskId: 71, status: 'cancelled', signal: expect.any(AbortSignal),
        cancelledFrom: new Date(2026, 10, 13).toISOString(), cancelledBefore: new Date(2026, 10, 14).toISOString(),
      };
      const firstPage = Array.from({ length: 21 }, (_, index) => ({ ...cancelled, publicId: `page-${index}`,
        reminderCounts: { total: 21, sent: 0 } }));
      getMessages.mockResolvedValueOnce(firstPage);
      fireEvent.click(screen.getByRole('button', { name: 'Найти' }));
      expect(await screen.findAllByText('Сотрудник №4')).toHaveLength(20);

      getMessages.mockResolvedValueOnce([{ ...older, publicId: 'page-20', reminderCounts: { total: 21, sent: 0 } }]);
      fireEvent.click(screen.getByRole('button', { name: 'Следующая страница' }));
      expect(await screen.findByText(/^Создано .*23:00:00$/)).toBeTruthy();
      expect(getMessages).toHaveBeenLastCalledWith(21, { ...cancelledFilters, skip: 20 });
      expect(screen.getByRole('button', { name: 'Следующая страница' })).toHaveProperty('disabled', true);
      expect(screen.getByText('Страница 2')).toBeTruthy();
      expect(screen.getByText('По этому напоминанию по фильтрам 21 · отправлено 0')).toBeTruthy();
      expect(screen.getByRole('link', { name: 'Открыть задачу №71 в новой вкладке' }).getAttribute('href'))
        .toBe(`/tasks/71#task-activity-71@${Date.parse(cancelled.cancelledAt)}`);

      getMessages.mockResolvedValueOnce([older, sent]);
      fireEvent.click(screen.getByRole('button', { name: 'Все записи напоминания' }));
      expect(await screen.findByText(/Все даты и статусы/)).toBeTruthy();
      expect(await screen.findByText(/^Отправлено \d/)).toBeTruthy();
      expect(getMessages).toHaveBeenLastCalledWith(21, {
        recipientUserId: 4, taskId: 71, reminderEventKey: sent.eventKey, signal: expect.any(AbortSignal),
      });
      getMessages.mockResolvedValueOnce([older, { ...sent, publicId: 'other-recipient-same-reminder', recipientUserId: 5 }]);
      fireEvent.click(screen.getByRole('button', { name: 'Все получатели напоминания' }));
      expect(await screen.findByText('Сотрудник №5')).toBeTruthy();
      expect(getMessages).toHaveBeenLastCalledWith(21, {
        taskId: 71, reminderEventKey: sent.eventKey, signal: expect.any(AbortSignal),
      });
      const anotherReminderRecipient = { ...sent, publicId: 'other-recipient-same-reminder', recipientUserId: 5 };
      getMessages.mockResolvedValueOnce([anotherReminderRecipient]);
      fireEvent.click(screen.getByRole('button', { name: 'Доставки сотруднику №5' }));
      expect(await screen.findByText(/задача №71 · сотрудник №5/)).toBeTruthy();
      await screen.findByText('Сотрудник №5');
      expect(screen.queryByText('Сотрудник №4')).toBeNull();
      expect(getMessages).toHaveBeenLastCalledWith(21, {
        taskId: 71, recipientUserId: 5, reminderEventKey: sent.eventKey, signal: expect.any(AbortSignal),
      });
      getMessages.mockResolvedValueOnce([older, anotherReminderRecipient]);
      fireEvent.click(screen.getByRole('button', { name: 'Все получатели напоминания' }));
      expect(await screen.findByText('Сотрудник №4')).toBeTruthy();
      expect(getMessages).toHaveBeenLastCalledWith(21, {
        taskId: 71, reminderEventKey: sent.eventKey, signal: expect.any(AbortSignal),
      });
      getMessages.mockResolvedValueOnce([{ ...sent, eventKey: 'task:71:reminder:dailyOverdue:20261114' }]);
      fireEvent.click(screen.getByRole('button', { name: 'Обновить' }));
      expect(await screen.findByText('Не удалось обновить журнал MAX.')).toBeTruthy();
      getMessages.mockResolvedValueOnce([{ ...older, publicId: 'page-20', reminderCounts: { total: 21, sent: 0 } }]);
      fireEvent.click(screen.getByRole('button', { name: 'Вернуться к результатам поиска' }));
      expect(await screen.findByText(/^Создано .*23:00:00$/)).toBeTruthy();
      expect(getMessages).toHaveBeenLastCalledWith(21, { ...cancelledFilters, skip: 20 });

      const laterReminder = { ...sent, eventKey: 'task:71:reminder:atDue:20261114090000', publicId: 'another-reminder' };
      getMessages.mockResolvedValueOnce([older, laterReminder]);
      fireEvent.click(screen.getByRole('button', { name: 'История MAX по задаче №71 для сотрудника №4' }));
      expect(await screen.findByText(/История уведомлений MAX.*Все даты и статусы/)).toBeTruthy();
      expect(await screen.findByText('Напоминание в срок')).toBeTruthy();
      expect(screen.getByText('Ежедневное напоминание о просрочке')).toBeTruthy();
      expect(getMessages).toHaveBeenLastCalledWith(21, { recipientUserId: 4, taskId: 71, signal: expect.any(AbortSignal) });
      const anotherRecipient = { ...laterReminder, publicId: 'other-recipient', recipientUserId: 5 };
      getMessages.mockResolvedValueOnce([older, anotherRecipient]);
      fireEvent.click(screen.getByRole('button', { name: 'Все получатели по задаче' }));
      expect(await screen.findByText('Сотрудник №5')).toBeTruthy();
      expect(screen.getByText('Сотрудник №4')).toBeTruthy();
      expect(screen.getByText(/задача №71 · все получатели/)).toBeTruthy();
      const allRecipientsFilters = { taskId: 71, signal: expect.any(AbortSignal) };
      expect(getMessages).toHaveBeenLastCalledWith(21, allRecipientsFilters);
      getMessages.mockResolvedValueOnce(Array.from({ length: 21 }, (_, index) => ({ ...older, publicId: `history-${index}` })));
      fireEvent.click(screen.getByRole('button', { name: 'Обновить' }));
      await screen.findAllByText('Сотрудник №4');
      getMessages.mockResolvedValueOnce([anotherRecipient]);
      fireEvent.click(screen.getByRole('button', { name: 'Следующая страница' }));
      await screen.findByText('Сотрудник №5');
      expect(getMessages).toHaveBeenLastCalledWith(21, { ...allRecipientsFilters, skip: 20 });
      getMessages.mockResolvedValueOnce([older]);
      fireEvent.click(screen.getByRole('button', { name: 'Доставки сотруднику №5' }));
      expect(await screen.findByText('Не удалось обновить журнал MAX.')).toBeTruthy();
      expect(screen.queryByText('Сотрудник №4')).toBeNull();
      expect(getMessages).toHaveBeenLastCalledWith(21, { ...allRecipientsFilters, recipientUserId: 5 });
      getMessages.mockResolvedValueOnce([anotherRecipient]);
      fireEvent.click(screen.getByRole('button', { name: 'Обновить' }));
      await screen.findByText('Сотрудник №5');

      getMessages.mockResolvedValueOnce([anotherRecipient]);
      fireEvent.click(screen.getByRole('button', { name: 'Все записи напоминания' }));
      await screen.findByText('Сотрудник №5');
      getMessages.mockResolvedValueOnce([anotherRecipient]);
      fireEvent.click(screen.getByRole('button', { name: 'Вернуться к истории задачи' }));
      await screen.findByText('Сотрудник №5');
      expect(getMessages).toHaveBeenLastCalledWith(21, { ...allRecipientsFilters, recipientUserId: 5 });
      getMessages.mockResolvedValueOnce([anotherRecipient]);
      fireEvent.click(screen.getByRole('button', { name: 'Все получатели по задаче' }));
      await screen.findByText('Сотрудник №5');
      expect(screen.getByText('Страница 2')).toBeTruthy();
      expect(getMessages).toHaveBeenLastCalledWith(21, { ...allRecipientsFilters, skip: 20 });

      getMessages.mockResolvedValueOnce([anotherRecipient]);
      fireEvent.click(screen.getByRole('button', { name: 'Все записи напоминания' }));
      expect(await screen.findByText(/Напоминание в срок · задача №71 · сотрудник №5/)).toBeTruthy();
      expect(getMessages).toHaveBeenLastCalledWith(21, {
        ...allRecipientsFilters, recipientUserId: 5, reminderEventKey: anotherRecipient.eventKey,
      });
      getMessages.mockResolvedValueOnce([anotherRecipient]);
      fireEvent.click(screen.getByRole('button', { name: 'Вернуться к истории задачи' }));
      expect(await screen.findByText(/задача №71 · все получатели/)).toBeTruthy();
      await screen.findByText('Сотрудник №5');
      expect(screen.getByText('Страница 2')).toBeTruthy();
      expect(getMessages).toHaveBeenLastCalledWith(21, { ...allRecipientsFilters, skip: 20 });
      getMessages.mockResolvedValueOnce([]);
      fireEvent.click(screen.getByRole('button', { name: 'Обновить' }));
      expect(await screen.findByText(/На этой странице больше нет доставок/)).toBeTruthy();
      expect(getMessages).toHaveBeenLastCalledWith(21, { ...allRecipientsFilters, skip: 20 });
      expect(screen.getByRole('button', { name: 'Предыдущая страница' })).toHaveProperty('disabled', false);
      getMessages.mockResolvedValueOnce([anotherRecipient]);
      fireEvent.click(screen.getByRole('button', { name: 'Обновить' }));
      await screen.findByText('Сотрудник №5');
      expect(getMessages).toHaveBeenLastCalledWith(21, { ...allRecipientsFilters, skip: 20 });
      getMessages.mockResolvedValueOnce([{ ...anotherRecipient, eventKey: 'task:72:reminder:atDue:20261114090000', taskId: 72 }]);
      fireEvent.click(screen.getByRole('button', { name: 'Обновить' }));
      expect(await screen.findByText('Не удалось обновить журнал MAX.')).toBeTruthy();
      expect(screen.queryByText('Сотрудник №5')).toBeNull();
      getMessages.mockResolvedValueOnce([{ ...older, publicId: 'page-20', reminderCounts: { total: 21, sent: 0 } }]);
      fireEvent.click(screen.getByRole('button', { name: 'Вернуться к результатам поиска' }));
      expect(await screen.findByText('Страница 2')).toBeTruthy();
      expect(getMessages).toHaveBeenLastCalledWith(21, { ...cancelledFilters, skip: 20 });

      getMessages.mockResolvedValueOnce(firstPage.slice(0, 20));
      fireEvent.click(screen.getByRole('button', { name: 'Предыдущая страница' }));
      expect(await screen.findAllByText('Сотрудник №4')).toHaveLength(20);
      expect(getMessages).toHaveBeenLastCalledWith(21, cancelledFilters);
      expect(screen.queryByRole('button', { name: 'Следующая страница' })).toBeNull();

      const closed = { ...older, publicId: 'closed', lastErrorCode: 'task-reminder-task-closed' };
      getMessages.mockResolvedValueOnce([closed]);
      fireEvent.click(screen.getByRole('combobox', { name: /^Причина отмены/ }));
      fireEvent.click(screen.getByRole('option', { name: 'Задача завершена или отменена.' }));
      fireEvent.click(screen.getByRole('button', { name: 'Найти' }));
      expect(await screen.findByText('Задача завершена или отменена.', { selector: 'span' })).toBeTruthy();
      expect(getMessages).toHaveBeenLastCalledWith(21, { ...cancelledFilters, cancellationCode: closed.lastErrorCode });

      getMessages.mockResolvedValueOnce([older]);
      fireEvent.click(screen.getByRole('button', { name: 'Обновить' }));
      expect(await screen.findByText('Не удалось обновить журнал MAX.')).toBeTruthy();
      expect(screen.queryByText('Напоминание больше не актуально или задача недоступна получателю.')).toBeNull();
    } finally {
      getMessages.mockRestore();
    }
  });

  it('не подписывает неизвестный или Web Push канал как Email', () => {
    expect(notificationDeliveryChannelLabel('webPush')).toBe('Web Push');
    expect(notificationDeliveryChannelLabel('max')).toBe('MAX');
    expect(notificationDeliveryChannelLabel('custom-provider')).toBe('custom-provider');
  });

  it('позволяет перейти к следующей странице истории', () => {
    const onPageChange = vi.fn();

    render(
      <DeliveryLogPanel
        items={[]}
        total={45}
        status="failed"
        page={1}
        pageSize={20}
        loading={false}
        retryingId={null}
        canEdit
        onStatusChange={vi.fn()}
        onPageChange={onPageChange}
        onPageSizeChange={vi.fn()}
        onRefresh={vi.fn()}
        onRetry={vi.fn()}
      />,
    );

    expect(screen.getByText('1 / 3')).not.toBeNull();
    fireEvent.click(screen.getByTestId('pagination-next'));
    expect(onPageChange).toHaveBeenCalledWith(2);
  });

  it('не предлагает повторную отправку для Web Push, который сервер повторять не умеет', () => {
    const onRetry = vi.fn();

    render(
      <DeliveryLogPanel
        items={[{
          id: 7,
          eventKey: 'task:test',
          channel: 'webPush',
          senderId: null,
          senderName: 'Web Push',
          recipientUserId: 1,
          recipientAddress: 'Push-устройство • 12345678',
          subject: 'Проверка',
          status: 'failed',
          error: 'Push-подписка устарела.',
          providerKey: 'webpush',
          providerStatus: null,
          providerStatusCheckedAt: null,
          createdAt: '2026-08-16T00:00:00Z',
          sentAt: null,
        }]}
        total={1}
        status="failed"
        page={1}
        pageSize={20}
        loading={false}
        retryingId={null}
        canEdit
        onStatusChange={vi.fn()}
        onPageChange={vi.fn()}
        onPageSizeChange={vi.fn()}
        onRefresh={vi.fn()}
        onRetry={onRetry}
      />,
    );

    expect(screen.queryByRole('button', { name: 'Повторить' })).toBeNull();
    expect(onRetry).not.toHaveBeenCalled();
  });
});
