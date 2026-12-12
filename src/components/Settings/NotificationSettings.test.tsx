import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { NotificationPurposeDto, NotificationSenderDto } from '../../services/api';
import {
  notificationPurposesForChannel,
  notificationDeliveryChannelLabel,
  DeliveryLogPanel,
  SenderTable,
  SmsDeliveryQueueSummary,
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

describe('сводка SMS', () => {
  it('разделяет очередь CRM и принятые шлюзом сообщения при наличии отдельных счётчиков', () => {
    const diagnostics = { pendingCount: 10, failedCount: 4 };
    const { rerender } = render(<SmsDeliveryQueueSummary diagnostics={diagnostics} />);

    expect(screen.getByText('10')).not.toBeNull();
    expect(screen.getByText('ожидают отправки или подтверждения')).not.toBeNull();
    expect(screen.queryByText('Принято шлюзом')).toBeNull();

    rerender(<SmsDeliveryQueueSummary diagnostics={{ ...diagnostics, queuedCount: 0, acceptedCount: 3 }} />);

    expect(screen.getByText('В очереди CRM').nextElementSibling?.textContent).toBe('0');
    expect(screen.getByText('Принято шлюзом').nextElementSibling?.textContent).toBe('3');
    expect(screen.getByText('Статус уточняется').nextElementSibling?.textContent).toBe('7');
    expect(screen.getByText('ошибок за 30 дней: 4')).not.toBeNull();
    expect(screen.queryByText('10')).toBeNull();
    expect(screen.queryByText('ожидают отправки или подтверждения')).toBeNull();

    rerender(<SmsDeliveryQueueSummary diagnostics={{ pendingCount: 3, failedCount: 0, queuedCount: 0, acceptedCount: 3 }} />);
    expect(screen.queryByText('Статус уточняется')).toBeNull();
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
  it.each([
    ['sms', 'sent', 'accepted', 'Принято шлюзом', 'text-slate-700'],
    ['sms', 'sent', 'delivered', 'Доставлено', 'text-emerald-700'],
    ['sms', 'sent', 'failed', 'Не доставлено', 'text-rose-700'],
    ['sms', 'sent', 'expired', 'Срок доставки истёк', 'text-rose-700'],
    ['sms', 'sent', 'rejected', 'Отклонено шлюзом', 'text-rose-700'],
    ['sms', 'queued', null, 'В очереди', 'text-slate-700'],
    ['sms', 'sent', 'unrecognized', 'Отправлено', 'text-emerald-700'],
    ['email', 'sent', 'accepted', 'Отправлено', 'text-emerald-700'],
  ])('показывает в строке %s со статусами %s и %s метку «%s»', (channel, status, providerStatus, label, color) => {
    render(
      <DeliveryLogPanel
        items={[{
          id: 10,
          eventKey: 'notice:test',
          channel,
          senderName: 'Тестовый шлюз',
          recipientAddress: 'Тестовый получатель',
          subject: 'Проверка',
          status,
          providerStatus,
          providerStatusCheckedAt: '2026-12-05T00:01:00Z',
          createdAt: '2026-12-05T00:00:00Z',
        }]}
        total={1}
        status="all"
        page={1}
        pageSize={20}
        loading={false}
        retryingId={null}
        canEdit
        onStatusChange={vi.fn()}
        onPageChange={vi.fn()}
        onPageSizeChange={vi.fn()}
        onRefresh={vi.fn()}
        onRetry={vi.fn()}
      />,
    );

    const badge = screen.getByText(label, { exact: true });
    expect(badge.classList.contains(color)).toBe(true);
    if (label !== 'Отправлено') {
      expect(screen.queryByText('Отправлено', { exact: true })).toBeNull();
    }
    if (channel === 'sms' && providerStatus) {
      const checkedStatus = providerStatus === 'unrecognized' ? screen.getByText(providerStatus) : badge;
      expect(checkedStatus.getAttribute('title')).toMatch(/^Проверено: /);
    }
    expect(screen.queryByRole('button', { name: 'Повторить' })).toBeNull();
  });

  it('показывает неопределённый статус SMS без кнопки повтора', () => {
    const onStatusChange = vi.fn();

    render(
      <DeliveryLogPanel
        items={[{
          id: 9,
          eventKey: 'sms:test',
          channel: 'sms',
          senderName: 'Тестовый шлюз',
          recipientAddress: 'SMS-номер •••• 4567',
          subject: 'Проверка',
          status: 'failed',
          providerStatus: 'unknown',
          createdAt: '2026-12-05T00:00:00Z',
        }]}
        total={1}
        status="all"
        page={1}
        pageSize={20}
        loading={false}
        retryingId={null}
        canEdit
        onStatusChange={onStatusChange}
        onPageChange={vi.fn()}
        onPageSizeChange={vi.fn()}
        onRefresh={vi.fn()}
        onRetry={vi.fn()}
      />,
    );

    expect(screen.getByText('Статус уточняется')).not.toBeNull();
    expect(screen.queryByText('Ошибка')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Повторить' })).toBeNull();
    fireEvent.click(screen.getByRole('combobox', { name: /Статус доставки/ }));
    fireEvent.click(screen.getByRole('option', { name: 'Статус SMS уточняется' }));
    expect(onStatusChange).toHaveBeenCalledWith('unknown');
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
