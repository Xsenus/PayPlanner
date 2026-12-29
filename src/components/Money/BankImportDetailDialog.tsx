import { useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { RefreshCw, RotateCcw, X } from 'lucide-react';
import { useModalFocusTrap } from '../../hooks/useModalFocusTrap';
import type { BankStatementImportBatchDetail } from '../../types';
import { moneyBalanceCurrencyLabel } from '../../utils/moneyBalanceIdentity';
import {
  formatMoney,
  formatMoneyOperationDate as formatDate,
  getBankImportStatusClassName,
  getBankImportStatusLabel,
} from './moneyOperationFormatters';

export interface BankImportDetailDialogProps {
  batch: BankStatementImportBatchDetail;
  timeZoneId?: string | null;
  loading: boolean;
  onClose: () => void;
  onPageSearch: (page: number, search: string) => void;
  /** Keep the search draft and scroll position while the operation editor is open. */
  hidden?: boolean;
  /** Only the journal can provide actions. The background queue is read-only. */
  actions?: {
    canCreate: boolean;
    canEdit: boolean;
    rollingBack: boolean;
    reprocessing: boolean;
    openingOperation: boolean;
    onReprocess: (batchId: number) => void;
    onRollback: (batchId: number) => void;
    onOpenOperation: (operationId: number, batch: BankStatementImportBatchDetail) => void;
  };
}

export function BankImportDetailDialog(props: BankImportDetailDialogProps) {
  return <BatchDialog key={props.batch.id} {...props} />;
}

function BatchDialog({ batch, timeZoneId, loading, onClose, onPageSearch, hidden = false, actions }: BankImportDetailDialogProps) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const handleKeyDown = useModalFocusTrap(dialogRef, !hidden, onClose, closeRef);
  const [searchDraft, setSearchDraft] = useState(batch.rowsSearch ?? '');
  const { rowsPage: page, rowsPageSize: pageSize } = batch;
  const total = batch.rowsMatched ?? batch.rowsTotal;
  const changingBatch = actions?.rollingBack || actions?.reprocessing;
  const busy = loading || changingBatch || actions?.openingOperation;

  return createPortal(
    <div aria-hidden={hidden || undefined} style={hidden ? { display: 'none' } : undefined}
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-3 sm:p-4">
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby={titleId}
        onKeyDown={handleKeyDown}
        className="flex max-h-[90vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl bg-white shadow-2xl">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 px-3 py-3 sm:px-6">
          <div>
            <p className="text-xs font-medium uppercase tracking-wide text-slate-400">Импорт банковской выписки</p>
            <h2 id={titleId} className="break-all text-lg font-semibold text-slate-900">{batch.fileName}</h2>
            <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-500">
              <span>ID {batch.id}</span>
              <span>•</span>
              <span>{formatDate(batch.createdAt, timeZoneId)}</span>
              <span
                className={`inline-flex rounded-full px-2 py-0.5 font-medium ${getBankImportStatusClassName(batch.status)}`}>
                {getBankImportStatusLabel(batch.status)}
              </span>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {actions && (
              <>
                <button
                  type="button"
                  onClick={() => actions.onReprocess(batch.id)}
                  aria-label={`Повторить обработку импорта выписки ${batch.fileName || `#${batch.id}`}`}
                  className="inline-flex items-center gap-2 rounded-lg border border-blue-200 px-3 py-2 text-sm font-medium text-blue-700 hover:bg-blue-50 disabled:cursor-not-allowed disabled:opacity-60"
                  disabled={
                    actions.reprocessing ||
                    actions.openingOperation ||
                    !actions.canCreate ||
                    !(batch.hasReprocessableRows ?? batch.rows.some((row) => ['Skipped', 'Error', 'RolledBack'].includes(row.status)))
                  }>
                  <RefreshCw className="h-4 w-4" />
                  Повторить
                </button>
                <button
                  type="button"
                  onClick={() => actions.onRollback(batch.id)}
                  aria-label={`Откатить импорт выписки ${batch.fileName || `#${batch.id}`} из карточки`}
                  className="inline-flex items-center gap-2 rounded-lg border border-amber-200 px-3 py-2 text-sm font-medium text-amber-700 hover:bg-amber-50 disabled:cursor-not-allowed disabled:opacity-60"
                  disabled={actions.rollingBack || actions.openingOperation || batch.status === 'RolledBack' || !actions.canEdit}>
                  <RotateCcw className="h-4 w-4" />
                  Откатить
                </button>
              </>
            )}
            <button
              type="button"
              ref={closeRef}
              onClick={onClose}
              className="rounded-lg border border-slate-200 p-2 text-slate-500 hover:bg-slate-50"
              aria-label="Закрыть импорт">
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <dl aria-label="Реквизиты выписки" className="grid gap-2 border-b border-slate-100 px-3 py-2 text-sm sm:grid-cols-3 sm:px-6">
          <div className="min-w-0">
            <dt className="text-xs text-slate-400">Компания</dt>
            <dd className="break-words text-slate-800">{batch.companyName?.trim() || 'Не определена'}</dd>
          </div>
          <div className="min-w-0">
            <dt className="text-xs text-slate-400">Счёт</dt>
            <dd className="break-words text-slate-800">{batch.moneyAccountName?.trim() || 'Не определён'}</dd>
          </div>
          <div className="min-w-0">
            <dt className="text-xs text-slate-400">Период выписки</dt>
            <dd className="flex flex-wrap gap-x-1 text-slate-800">
              {batch.periodFrom ? <span>с {formatDate(batch.periodFrom.slice(0, 10))}</span> : null}
              {batch.periodTo ? <span>по {formatDate(batch.periodTo.slice(0, 10))}</span> : null}
              {!batch.periodFrom && !batch.periodTo ? 'Не указан' : null}
            </dd>
          </div>
        </dl>

        <div className="grid grid-cols-4 gap-2 border-b border-slate-100 bg-slate-50 px-3 py-2 sm:px-6">
          <div className="min-w-0 rounded-xl bg-white p-2">
            <div className="text-[11px] leading-tight text-slate-400 sm:text-xs">Прочитано строк</div>
            <div className="mt-1 break-all text-sm font-semibold text-slate-900 sm:text-lg">{batch.rowsRead}</div>
          </div>
          <div className="min-w-0 rounded-xl bg-white p-2">
            <div className="text-[11px] leading-tight text-slate-400 sm:text-xs">Создано</div>
            <div className="mt-1 break-all text-sm font-semibold text-emerald-600 sm:text-lg">{batch.createdRows}</div>
          </div>
          <div className="min-w-0 rounded-xl bg-white p-2">
            <div className="text-[11px] leading-tight text-slate-400 sm:text-xs">Пропущено</div>
            <div className="mt-1 break-all text-sm font-semibold text-amber-600 sm:text-lg">{batch.skippedRows}</div>
          </div>
          <div className="min-w-0 rounded-xl bg-white p-2">
            <div className="text-[11px] leading-tight text-slate-400 sm:text-xs">Ошибки</div>
            <div className="mt-1 break-all text-sm font-semibold text-red-600 sm:text-lg">{batch.errorRows}</div>
          </div>
        </div>

        <form aria-label="Поиск по строкам выписки" className="space-y-1 border-b border-slate-100 px-3 py-2 sm:px-6"
          onSubmit={(event) => {
            event.preventDefault();
            if (!busy) onPageSearch(1, searchDraft.trim());
          }}>
          <div className="flex flex-wrap gap-2">
            <input type="search" aria-label="Поиск по строкам выписки" maxLength={200} value={searchDraft}
              onChange={(event) => setSearchDraft(event.target.value)}
              placeholder="Контрагент, назначение, номер поручения или комментарий"
              className="min-w-0 basis-full flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm sm:basis-auto" />
            <button type="submit" disabled={busy}
              className="rounded-lg border border-blue-200 px-3 py-2 text-sm text-blue-700 disabled:opacity-50">Найти</button>
            {searchDraft || batch.rowsSearch ? (
              <button type="button" disabled={changingBatch}
                onClick={() => { setSearchDraft(''); onPageSearch(1, ''); }}
                className="rounded-lg border border-slate-300 px-3 py-2 text-sm disabled:opacity-50">Сбросить поиск</button>
            ) : null}
          </div>
          {batch.rowsSearch ? <p className="break-words text-xs text-slate-500">
            Поиск: «{batch.rowsSearch}». Найдено: {batch.rowsMatched} из {batch.rowsTotal}.
          </p> : null}
          {loading ? <p role="status" className="text-xs text-slate-500">Загружаем строки выписки…</p> : null}
          {actions?.openingOperation ? <p role="status" className="text-xs text-slate-500">Открываем денежную операцию…</p> : null}
        </form>

        <div className="min-h-0 flex-1 overflow-auto px-3 py-3 sm:px-6">
          <table className="w-full min-w-[920px] text-sm">
            <thead className="sticky top-0 bg-white text-xs uppercase text-slate-400">
              <tr>
                <th className="px-3 py-2 text-left font-medium">Строка</th>
                <th className="px-3 py-2 text-left font-medium">Статус</th>
                <th className="px-3 py-2 text-left font-medium">Дата</th>
                <th className="px-3 py-2 text-left font-medium">Сумма</th>
                <th className="px-3 py-2 text-left font-medium">Контрагент</th>
                <th className="px-3 py-2 text-left font-medium">Назначение</th>
                <th className="px-3 py-2 text-left font-medium">Комментарий</th>
                {actions && <th className="px-3 py-2 text-right font-medium">Действия</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {batch.rows.map((row) => (
                <tr key={row.id} className="hover:bg-slate-50">
                  <td className="px-3 py-2 text-slate-500">{row.rowNumber}</td>
                  <td className="px-3 py-2">
                    <span className={`inline-flex rounded-full px-2 py-1 text-xs font-medium ${getBankImportStatusClassName(row.status)}`}>
                      {getBankImportStatusLabel(row.status)}
                    </span>
                  </td>
                  <td className="px-3 py-2">
                    <div>{formatDate(row.date)}</div>
                    {row.paymentOrderNumber ? <div className="mt-1 break-all text-xs text-slate-500">Поручение №{row.paymentOrderNumber}</div> : null}
                  </td>
                  <td className="px-3 py-2">{formatMoney(row.amount)} {moneyBalanceCurrencyLabel(row.currency ?? null)}</td>
                  <td className="px-3 py-2">{row.counterpartyName || '—'}</td>
                  <td className="px-3 py-2">
                    <div className="line-clamp-2" title={row.purpose ?? undefined}>
                      {row.purpose || '—'}
                    </div>
                  </td>
                  <td className="px-3 py-2 text-slate-500">{row.message || '—'}</td>
                  {actions && (
                    <td className="px-3 py-2 text-right">
                      {row.moneyOperationId != null && row.moneyOperationId > 0 ? (
                        <button type="button" aria-label={`Открыть денежную операцию строки ${row.rowNumber}`}
                          disabled={!actions.canEdit || busy}
                          onClick={() => actions.onOpenOperation(row.moneyOperationId!, batch)}
                          className="rounded-lg border border-blue-200 px-3 py-1 text-xs font-medium text-blue-700 disabled:opacity-50">Открыть операцию</button>
                      ) : <span className="text-xs text-slate-400">Операция не создана</span>}
                    </td>
                  )}
                </tr>
              ))}
              {batch.rows.length === 0 && (
                <tr>
                  <td colSpan={actions ? 8 : 7} className="px-3 py-8 text-center text-slate-500">
                    Строки импорта не найдены.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        {total !== undefined && page !== undefined && pageSize !== undefined && pageSize > 0 && total > pageSize ? (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 px-3 py-2 text-sm sm:px-6">
            <span>Страница {page} из {Math.ceil(total / pageSize)} · строк: {total}</span>
            <div className="flex gap-2">
              <button type="button" disabled={loading || changingBatch || page <= 1}
                onClick={() => onPageSearch(page - 1, batch.rowsSearch ?? '')}
                className="rounded border border-slate-300 px-3 py-1 disabled:opacity-50">Назад</button>
              <button type="button" disabled={loading || changingBatch || page * pageSize >= total}
                onClick={() => onPageSearch(page + 1, batch.rowsSearch ?? '')}
                className="rounded border border-slate-300 px-3 py-1 disabled:opacity-50">Далее</button>
            </div>
          </div>
        ) : null}
      </div>
    </div>,
    document.body,
  );
}
