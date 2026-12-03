import { useEffect, useState } from 'react';
import { apiService, type InvoiceMenuCounterMode, type InvoiceMenuCounterSettingsDto } from '../../services/api';
import { emitUserNotificationsChanged } from '../../utils/userNotifications';
import { SystemSelect } from '../ui/SystemSelect';

export function InvoiceMenuCounterSettings() {
  const [settings, setSettings] = useState<InvoiceMenuCounterSettingsDto | null>(null);
  const [mode, setMode] = useState<InvoiceMenuCounterMode>('unreadCreation');
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    void apiService.getInvoiceMenuCounterSettings(controller.signal)
      .then((current) => {
        if (controller.signal.aborted) return;
        setSettings(current);
        setMode(current.mode);
      })
      .catch(() => {
        if (!controller.signal.aborted) setMessage('Не удалось загрузить настройку счётчика.');
      });
    return () => controller.abort();
  }, []);

  const save = async () => {
    setSaving(true);
    setMessage('');
    try {
      const current = await apiService.updateInvoiceMenuCounterSettings(mode);
      setSettings(current);
      setMode(current.mode);
      setMessage('Настройка сохранена.');
      emitUserNotificationsChanged({ source: 'system', reason: 'invoice-counter-settings' });
    } catch {
      setMessage('Не удалось сохранить настройку счётчика.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-3 rounded-xl border border-gray-200 bg-white p-3">
      <label className="block space-y-1">
        <span className="block text-sm font-semibold text-gray-900">Счётчик «Счета» в левом меню</span>
        <SystemSelect
          aria-label="Счётчик «Счета» в левом меню"
          value={mode}
          onChange={(event) => setMode(event.target.value as InvoiceMenuCounterMode)}
          disabled={!settings || saving}
          className="w-full max-w-xl rounded-lg border border-gray-300 px-3 py-2 text-sm"
        >
          <option value="unreadCreation">Непрочитанные уведомления о создании счёта</option>
          <option value="unopened">Доступные счета, которые пользователь ещё не открывал</option>
        </SystemSelect>
      </label>
      <p className="text-sm text-gray-600">
        Настройка действует для всех пользователей. В первом режиме счёт исчезает после прочтения последнего уведомления о его создании.
        Во втором учитываются счета, созданные с первого включения режима. Дата начала и отметки просмотра сохраняются при смене режима.
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" onClick={() => void save()} disabled={!settings || saving || settings.mode === mode}
          className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white disabled:opacity-50">
          {saving ? 'Сохранение…' : 'Сохранить режим'}
        </button>
        <span className="text-sm text-gray-600" role="status">{message}</span>
      </div>
    </div>
  );
}
