import { useEffect, useState, type MouseEvent } from 'react';
import type { DocumentReadOwner } from '../../hooks/useDocumentDeliveryOwner';
import { authService, type ContractorBalance, type ContractorBalanceItem, type ContractorBalancePeriod } from '../../services/authService';
import { SystemDateInput } from '../ui/SystemDateInput';
import { awaitAbortableRequest } from '../../utils/awaitAbortableRequest';
import { formatCurrencySmart } from '../../utils/formatters';
import {
  contractorPaymentStatusClassName,
  formatContractorPaymentDetails,
  formatContractorPaymentStatus,
  formatMissingContractorPaymentHint,
  formatOptionalDate,
} from '../../utils/contractorPaymentDisplay';

type BalanceProps = {
  owner: DocumentReadOwner;
  userId: number;
  personal?: boolean;
  isExternalContractor: boolean;
  canOpenContractorPaymentLinks: boolean;
  initialBalancePeriod?: ContractorBalancePeriod;
  onOpenContractorPayment?: (paymentId: number, period?: ContractorBalancePeriod) => void;
};

type ContractorBalanceGroup = {
  key: string;
  clientLabel: string;
  caseLabel: string;
  clientId?: number | null;
  clientCaseId?: number | null;
  outstandingAmount: number;
  paidAmount: number;
  amount: number;
  items: ContractorBalanceItem[];
};

const RELATED_LINK_CLASS = 'truncate font-semibold text-blue-700 hover:text-blue-900 hover:underline';
const validId = (id: number) => Number.isSafeInteger(id) && id > 0;

function isValidBalance(value: ContractorBalance): boolean {
  if (!value || !Array.isArray(value.queue) || !Array.isArray(value.paid)
    || ![value.owedToMe, value.paidToMe, value.owedByMe, value.paidByMe].every(Number.isFinite)) return false;
  return [...value.queue, ...value.paid].every(item => item && validId(item.taskId)
    && [item.paymentId, item.clientId, item.legalEntityId, item.clientCaseId].every(id => id == null || validId(id))
    && [item.amount, item.paidAmount, item.outstandingAmount].every(Number.isFinite)
    && typeof item.taskTitle === 'string' && typeof item.paymentStatus === 'string'
    && [item.clientName, item.clientCaseTitle, item.legalEntityName, item.authorName, item.paymentAccount,
      item.paymentSourceName, item.paymentOrderNumber, item.paymentDueDate, item.paymentDate, item.paidDate,
      item.paymentAccountDate, item.paymentDocumentDate].every(text => text == null || typeof text === 'string'));
}

export function ContractorBalancePanel(props: BalanceProps) {
  const key = JSON.stringify([props.owner.scope, props.userId, props.personal, props.canOpenContractorPaymentLinks]);
  return <BalancePeriodFilter key={key} {...props} />;
}

function BalancePeriodFilter(props: BalanceProps) {
  const [period, setPeriod] = useState<ContractorBalancePeriod>(props.initialBalancePeriod ?? {});
  const [draft, setDraft] = useState(period);
  const invalid = !!(draft.from && draft.to && draft.from > draft.to);
  const changed = draft.from !== period.from || draft.to !== period.to;
  if (!props.owner.capture()) return null;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-3 rounded-2xl border border-slate-200 bg-white p-4">
        {(['from', 'to'] as const).map(field => {
          const label = field === 'from' ? 'Плановая дата с' : 'Плановая дата по';
          return (
            <label key={field} className="space-y-1 text-sm text-slate-700">
              <span>{label}</span>
              <SystemDateInput type="date" aria-label={label} value={draft[field] ?? ''}
                onChange={event => setDraft({ ...draft, [field]: event.target.value || undefined })}
                className="w-full rounded-xl border border-slate-300 px-3 py-2" />
            </label>
          );
        })}
        <button type="button" className="rounded-xl bg-blue-600 px-4 py-2 text-sm text-white disabled:opacity-50"
          disabled={!changed || invalid} onClick={() => { if (props.owner.capture()) setPeriod(draft); }}>
          Применить период
        </button>
        <button type="button" className="px-2 py-2 text-sm text-blue-700 disabled:text-slate-400"
          disabled={!changed && !period.from && !period.to}
          onClick={() => { if (props.owner.capture()) { setDraft({}); setPeriod({}); } }}>
          Сбросить период
        </button>
        {invalid ? <p role="alert" className="w-full text-sm text-rose-700">Начало периода позже окончания.</p>
          : <p className="w-full text-xs text-slate-600">Учитывается срок из задачи или, если он не задан, дата платежа. Задачи без даты видны за всё время.</p>}
      </div>
      {changed ? <p role="status" className="text-sm text-slate-600">Примените период для обновления расчётов.</p>
        : <BalanceRead key={JSON.stringify([period.from, period.to])} {...props} period={period} />}
    </div>
  );
}

function BalanceRead(props: BalanceProps & { period: ContractorBalancePeriod }) {
  const { userId, personal, owner: { capture } } = props;
  const { from, to } = props.period;
  const [balance, setBalance] = useState<ContractorBalance | 'failed' | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const owner = capture();
    if (!owner || !validId(userId)) return;
    const controller = new AbortController();
    let disposed = false;
    void awaitAbortableRequest(controller, signal => personal
      ? authService.getContractorBalance({ signal, from, to })
      : authService.getUserContractorBalance(userId, { signal, from, to }),
    30_000, 'Истекло время загрузки расчётов.').then(value => {
      if (!disposed && owner.isCurrent()) setBalance(isValidBalance(value) ? value : 'failed');
    }).catch(() => {
      if (!disposed && owner.isCurrent()) setBalance('failed');
    });
    return () => { disposed = true; controller.abort(); };
  }, [attempt, capture, from, personal, to, userId]);

  if (!capture()) return null;
  if (balance === 'failed') {
    return (
      <div role="alert" className="flex flex-wrap items-center gap-3 rounded-2xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">
        Не удалось загрузить расчёты по задачам.
        <button type="button" className="font-semibold underline" onClick={() => {
          if (!capture()) return;
          setBalance(null);
          setAttempt(previous => previous + 1);
        }}>Повторить загрузку расчётов</button>
      </div>
    );
  }
  if (!balance) return <p role="status" className="p-4 text-sm text-slate-600">Загружаем расчёты по задачам…</p>;
  return <BalanceSummary {...props} contractorBalance={balance} />;
}

function BalanceSummary({
  owner, contractorBalance, personal, isExternalContractor, canOpenContractorPaymentLinks, onOpenContractorPayment, period,
}: BalanceProps & { contractorBalance: ContractorBalance; period: ContractorBalancePeriod }) {
  const guardLink = (event: MouseEvent<HTMLAnchorElement>) => {
    if (!owner.capture()) event.preventDefault();
  };
  const linkProps = { target: '_blank', rel: 'noreferrer', onClick: guardLink, onAuxClick: guardLink };
  // A partially paid task belongs to both lists. Count its amounts only once.
  const unique = new Map<string, ContractorBalanceItem>();
  for (const item of [...contractorBalance.queue, ...contractorBalance.paid]) {
    unique.set(`${item.taskId}:${item.paymentId ?? 'planned'}`, item);
  }
  const groups = new Map<string, ContractorBalanceGroup>();
  unique.forEach(item => {
    const clientLabel = item.clientName?.trim() || item.legalEntityName?.trim() || 'Без клиента';
    const caseLabel = item.clientCaseTitle?.trim() || 'Без дела';
    const key = `${item.clientId ?? 'c0'}:${item.legalEntityId ?? 'l0'}:${item.clientCaseId ?? 'case0'}:${clientLabel}:${caseLabel}`;
    const group: ContractorBalanceGroup = groups.get(key) ?? {
      key,
      clientLabel,
      caseLabel,
      clientId: item.clientId,
      clientCaseId: item.clientCaseId,
      outstandingAmount: 0,
      paidAmount: 0,
      amount: 0,
      items: [],
    };

    group.outstandingAmount += item.outstandingAmount;
    group.paidAmount += item.paidAmount;
    group.amount += item.amount;
    group.items.push(item);
    groups.set(key, group);
  });
  const contractorBalanceGroups = Array.from(groups.values())
    .sort((left, right) => right.outstandingAmount - left.outstandingAmount || right.amount - left.amount || left.clientLabel.localeCompare(right.clientLabel, 'ru'));

  return (
    <div className="rounded-3xl border border-slate-200 bg-white p-6 shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="text-lg font-semibold text-slate-900">{personal ? 'Расчеты по задачам' : 'Расчеты с исполнителем'}</div>
          <div className="mt-1 text-sm leading-6 text-slate-600">
            {personal ? 'Выплаты организации вам как привлеченному исполнителю по выполненным и ожидающим задачам.'
              : 'Сводка по задачам, где этот пользователь назначен привлеченным исполнителем.'}
          </div>
        </div>
        <div className="grid gap-3 sm:grid-cols-3">
          <div className="rounded-2xl border border-emerald-100 bg-emerald-50 px-4 py-3">
            <div className="text-xs font-semibold uppercase tracking-[0.16em] text-emerald-700">{personal ? 'К выплате мне' : 'К выплате'}</div>
            <div className="mt-1 text-lg font-semibold text-emerald-900">{formatCurrencySmart(contractorBalance.owedToMe).full}</div>
          </div>
          <div className="rounded-2xl border border-sky-100 bg-sky-50 px-4 py-3">
            <div className="text-xs font-semibold uppercase tracking-[0.16em] text-sky-700">{personal ? 'Выплачено мне' : 'Выплачено'}</div>
            <div className="mt-1 text-lg font-semibold text-sky-900">{formatCurrencySmart(contractorBalance.paidToMe).full}</div>
          </div>
          <div className="rounded-2xl border border-slate-200 bg-slate-50 px-4 py-3">
            <div className="text-xs font-semibold uppercase tracking-[0.16em] text-slate-500">Задач</div>
            <div className="mt-1 text-lg font-semibold text-slate-900">{unique.size}</div>
          </div>
        </div>
      </div>

      {!personal && !isExternalContractor ? (
        <div className="mt-5 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm leading-6 text-amber-800">
          У пользователя не включен признак «Привлеченный исполнитель». Баланс ниже показывает только уже найденные выплаты по задачам.
        </div>
      ) : null}

      {contractorBalance.requiresReview === true && (
        <p role="alert" className="mt-4 rounded-xl bg-amber-50 px-4 py-3 text-sm font-medium text-amber-900">
          Часть выплат требует сверки с задачами. Они исключены из списка и итоговых сумм.
        </p>
      )}

      {contractorBalance.truncated === true && (
        <p role="status" className="mt-4 text-sm font-medium text-amber-800">
          Показаны последние 200 задач. Суммы рассчитаны только по ним.
        </p>
      )}

      {contractorBalanceGroups.length === 0 ? (
        <div className="mt-5 rounded-2xl border border-dashed border-slate-300 bg-slate-50 px-4 py-5 text-sm text-slate-500">
          {contractorBalance.requiresReview ? 'Нет выплат с подтверждённой связью с задачей.'
            : period.from || period.to ? 'В выбранном периоде нет выплат по задачам.'
            : personal ? 'По вашим задачам пока нет выплат через блок «Оплата исполнителю».' : 'По этому пользователю пока нет задач с блоком «Оплата исполнителю».'}
        </div>
      ) : (
        <div className="mt-5 space-y-3">
          {contractorBalanceGroups.map((group) => (
            <div key={group.key} className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
              <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
                <div className="min-w-0">
                  {group.clientId ? (
                    <a href={`/clients/${group.clientId}`} {...linkProps} className={`block text-sm ${RELATED_LINK_CLASS}`}>
                      {group.clientLabel}
                    </a>
                  ) : (
                    <div className="truncate text-sm font-semibold text-slate-900">{group.clientLabel}</div>
                  )}
                  {group.clientCaseId ? (
                    <a href={`/cases/${group.clientCaseId}`} {...linkProps} className={`mt-1 block text-xs ${RELATED_LINK_CLASS}`}>
                      {group.caseLabel}
                    </a>
                  ) : (
                    <div className="mt-1 truncate text-xs text-slate-500">{group.caseLabel}</div>
                  )}
                </div>
                <div className="grid gap-2 text-sm sm:grid-cols-3 lg:min-w-[420px]">
                  <div className="rounded-xl bg-white px-3 py-2">
                    <div className="text-xs text-slate-500">К выплате</div>
                    <div className="font-semibold text-emerald-700">{formatCurrencySmart(group.outstandingAmount).full}</div>
                  </div>
                  <div className="rounded-xl bg-white px-3 py-2">
                    <div className="text-xs text-slate-500">Выплачено</div>
                    <div className="font-semibold text-sky-700">{formatCurrencySmart(group.paidAmount).full}</div>
                  </div>
                  <div className="rounded-xl bg-white px-3 py-2">
                    <div className="text-xs text-slate-500">Начислено</div>
                    <div className="font-semibold text-slate-900">{formatCurrencySmart(group.amount).full}</div>
                  </div>
                </div>
              </div>
              <div className="mt-3 space-y-2">
                {group.items.map((item) => (
                  <div key={`${item.taskId}-${item.paymentId ?? 'planned'}`} className="flex flex-col gap-2 rounded-xl bg-white px-3 py-2 text-sm lg:flex-row lg:items-center lg:justify-between">
                    <div className="min-w-0">
                      <a href={`/tasks/${item.taskId}`} {...linkProps} className="block truncate font-medium text-blue-700 hover:text-blue-900 hover:underline">
                        {item.taskTitle}
                      </a>
                      {personal && <div className="mt-1 text-xs text-slate-500">Постановщик {item.authorName || '—'}</div>}
                      <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-500">
                        <span className={`rounded-full px-2 py-1 font-semibold ${contractorPaymentStatusClassName(item.paymentStatus)}`}>
                          {formatContractorPaymentStatus(item.paymentStatus)}
                        </span>
                        {item.paymentDueDate ? <span>срок {formatOptionalDate(item.paymentDueDate)}</span> : null}
                        {item.paidDate ? <span>оплачено {formatOptionalDate(item.paidDate)}</span> : null}
                        {formatContractorPaymentDetails(item).map((detail) => (
                          <span key={detail}>{detail}</span>
                        ))}
                        <span>остаток {formatCurrencySmart(item.outstandingAmount).full}</span>
                      </div>
                    </div>
                    <div className="flex shrink-0 flex-wrap items-center gap-3 lg:justify-end">
                      {item.paymentId ? (
                        canOpenContractorPaymentLinks ? (
                          onOpenContractorPayment ? (
                            <button
                              type="button"
                              onClick={() => {
                                if (!item.paymentId || !owner.capture()) return;
                                if (period.from || period.to) onOpenContractorPayment(item.paymentId, period);
                                else onOpenContractorPayment(item.paymentId);
                              }}
                              className="appearance-none border-0 bg-transparent p-0 text-left text-xs font-semibold text-slate-500 hover:text-blue-700 hover:underline"
                            >
                              Платеж #{item.paymentId}
                            </button>
                          ) : (
                            <a
                              href={`/payments/${item.paymentId}?ppTab=paymentsExpense`}
                              {...linkProps}
                              className="text-xs font-semibold text-slate-500 hover:text-blue-700 hover:underline"
                            >
                              Платеж #{item.paymentId}
                            </a>
                          )
                        ) : (
                          <span className="text-xs font-semibold text-slate-500">Платеж #{item.paymentId}</span>
                        )
                      ) : null}
                      {!item.paymentId ? (
                        <span className="max-w-[260px] text-right text-xs font-medium leading-5 text-slate-500">
                          {formatMissingContractorPaymentHint(item.paymentStatus)}
                        </span>
                      ) : null}
                      <div className="font-semibold text-slate-900">{formatCurrencySmart(item.amount).full}</div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
