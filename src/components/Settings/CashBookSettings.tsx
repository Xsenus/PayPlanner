import { useEffect, useState } from 'react';
import { apiService } from '../../services/api';
import { SystemCheckbox } from '../ui/SystemCheckbox';

export function CashBookSettings() {
  const [saved, setSaved] = useState<boolean | null>(null);
  const [checked, setChecked] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    void apiService.getCashBookSettings({ signal: controller.signal })
      .then((settings) => {
        if (controller.signal.aborted) return;
        if (typeof settings?.showVatSummary !== 'boolean') throw new Error();
        setSaved(settings.showVatSummary);
        setChecked(settings.showVatSummary);
      })
      .catch(() => {
        if (!controller.signal.aborted) setError('Не удалось загрузить настройку кассовой книги.');
      });
    return () => controller.abort();
  }, [attempt]);

  const save = async () => {
    if (saved === null || saving || checked === saved) return;
    setSaving(true);
    setError('');
    setMessage('');
    try {
      const result = await apiService.updateCashBookSettings({ showVatSummary: checked });
      if (result?.showVatSummary !== checked) throw new Error();
      setSaved(result.showVatSummary);
      setMessage('Настройка сохранена. Обновите открытые отчёты, чтобы увидеть изменения.');
    } catch {
      setError('Не удалось сохранить настройку кассовой книги. Попробуйте ещё раз.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <section aria-label="Кассовая книга" className="mt-3 space-y-2 rounded-xl border border-gray-200 bg-gray-50 p-3">
      <h5 className="font-semibold text-gray-900">Кассовая книга</h5>
      <div className="flex flex-wrap items-center justify-between gap-3">
        {saved === null ? (
          error ? (
            <button type="button" className="text-sm font-medium text-blue-700"
              onClick={() => { setError(''); setAttempt(value => value + 1); }}>
              Повторить загрузку
            </button>
          ) : <span className="text-sm text-gray-600" role="status">Загрузка настройки…</span>
        ) : (
          <>
            <label className="flex items-center gap-2 text-sm font-medium text-gray-900">
              <SystemCheckbox checked={checked} disabled={saving}
                onChange={event => { setChecked(event.target.checked); setError(''); setMessage(''); }} />
              Показывать справочную разбивку НДС по ставкам
            </label>
            <button type="button" onClick={() => void save()} disabled={saving || checked === saved}
              className="rounded-lg bg-blue-600 px-3 py-2 text-sm font-medium text-white disabled:opacity-50">
              {saving ? 'Сохранение…' : 'Сохранить настройку'}
            </button>
          </>
        )}
      </div>
      <p className="text-sm text-gray-600">
        Для всех компаний и пользователей с доступом к кассовой книге. Действует на экране, в печати и в выгрузке отчёта по кассе.
        Суммы операций, остатки и налоговая отчётность не меняются.
      </p>
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      {message && <p role="status" className="text-sm text-emerald-700">{message}</p>}
    </section>
  );
}
