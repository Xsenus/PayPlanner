import { useEffect, useRef, useState } from 'react';
import { apiService, type StorageCapacityHealthDto, type StorageStageRecoveryReportDto } from '../../services/api';
import { useDialog } from '../../hooks/useDialog';
import { useToast } from '../../hooks/useToast';
import { useUserTimeZone } from '../../hooks/useUserTimeZone';
import { extractDisplayErrorMessage } from '../../utils/errorUtils';
import { formatDateTimeInTimeZone } from '../../utils/timeZoneDate';
import { CASE_DETAIL_TAB_QUERY_PARAM, CASE_DOCUMENT_QUERY_PARAM } from '../../appRouting';

const STATUS_LABELS: Record<string, string> = {
  eligible: 'Полный файл — можно подтвердить',
  settled: 'Подтверждено',
  incompleteFile: 'Файл неполный — резерв сохранён',
  unavailableFile: 'Файл недоступен — резерв сохранён',
  invalidAuthority: 'Путь требует разбора — резерв сохранён',
  changedVolume: 'Том изменился — резерв сохранён',
  unsafeFile: 'Небезопасный файл — резерв сохранён',
  writerNotProvenStopped: 'Запись файла может продолжаться — резерв сохранён',
  eligibleMissingStage: 'Файл отсутствует, запись остановлена — резерв можно освободить',
  releasedMissingStage: 'Файл отсутствует — резерв освобождён',
  eligibleReleasedMarker: 'Резерв освобождён — служебный маркер можно удалить',
  releasedMarkerRemoved: 'Служебный маркер удалён',
  markerRetained: 'Удаление не подтверждено — маркер сохранён',
  markerAlreadyAbsent: 'Служебного маркера нет',
  markerNotProvenStopped: 'Запись или подлинность маркера не подтверждены — маркер сохранён',
  changedAuthority: 'Подтверждение резерва изменилось — маркер сохранён',
};

const CASE_S3_POLICY_LABELS = {
  managedWritesDisabled: 'Запись новых документов дела по политике хранилища выключена. Новые копии в S3 по этой политике не создаются.',
  invalidPolicy: 'Политика хранения документов дела настроена с ошибкой. Проверьте число копий и доступные хранилища.',
  s3NotSelected: 'В политике хранения документов дела S3 не выбран для записи новых копий.',
  capacityChecksDisabled: 'В политике выбран S3, но проверка свободного места для загрузки документов дела выключена.',
  s3Selected: 'В политике хранения документов дела выбран S3 для записи новых копий.',
} satisfies Record<NonNullable<StorageCapacityHealthDto['caseDocumentS3Policy']>, string>;

const S3_QUEUE_STATE_LABELS = {
  pending: 'Операция в очереди',
  stopped: 'Операция остановлена',
  notQueued: 'Текущих операций нет',
};

type S3CoveragePage = Awaited<ReturnType<typeof apiService.getCaseDocumentS3Coverage>>;
const S3_STOP_REASON_LABELS = {
  sourceUnavailable: 'Не удалось прочитать исходный файл',
  copyMismatch: 'Размер или контрольная сумма копии не совпали',
  requiresReview: 'Подробности нужно проверить в журнале операций хранилища',
};
const S3_PLAN_MESSAGES: Readonly<Record<string, string>> = {
  registrationRequired: 'Сначала зарегистрируйте исходный файл в каталоге хранилища.',
  sourceConflict: 'Исходный файл недоступен или его данные изменились. Проверьте документ.',
  capacityUnavailable: 'Поставить в очередь не удалось. Хранилище не подтвердило доступное место.',
  requiresReview: 'Не удалось согласовать план копирования. Проверьте настройки хранилища и обновите отчёт.',
  conflict: 'Найдена копия или операция, которую нужно проверить в журнале хранилища.',
  verified: 'Копия уже подтверждена. Перепроверьте порцию, чтобы обновить отчёт.',
};
const S3_COPY_BATCH_SIZE = 20;
const S3_UNCONFIRMED_REQUEST = 'Результат запроса не подтверждён. Перепроверьте эту порцию.';
type S3QueueFilter = 'all' | 'unconfirmed' | keyof typeof S3_QUEUE_STATE_LABELS;
type S3StopFilter = 'all' | keyof typeof S3_STOP_REASON_LABELS;
type CoverageRow = NonNullable<S3CoveragePage['unconfirmedVersions']>[number];

const isS3Preview = (value: string | null): value is string => !!value && /^[a-f0-9]{64}$/.test(value);

async function readS3CopyPlan(id: number, runId: string, preview: string | null, signal: AbortSignal) {
  const plan = await apiService.queueLegacyCaseDocumentS3Copy(id, runId, preview, signal);
  if (plan.documentId !== id || plan.runId !== runId) throw new Error();
  return plan;
}

async function readS3Registration(id: number, preview: string | null, signal: AbortSignal) {
  const receipt = await apiService.registerLegacyCaseDocument(id, preview, signal);
  if (receipt.documentId !== id) throw new Error();
  return receipt;
}

function CaseDocumentS3Coverage() {
  const request = useRef<AbortController | null>(null);
  const { confirm } = useDialog();
  const toast = useToast();
  const [caseNumber, setCaseNumber] = useState('');
  const [scannedCaseId, setScannedCaseId] = useState<number>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pages, setPages] = useState<S3CoveragePage[]>([]);
  const [visiblePage, setVisiblePage] = useState(0);
  const [queueFilter, setQueueFilter] = useState<S3QueueFilter>('all');
  const [stopFilter, setStopFilter] = useState<S3StopFilter>('all');
  const [selectedCopyIds, setSelectedCopyIds] = useState<number[]>([]);
  const [copyIssues, setCopyIssues] = useState<Record<number, string>>({});
  const [batchResult, setBatchResult] = useState<{ page: number; text: string }>();
  const [copyPageIndex, setCopyPageIndex] = useState<number>();
  const [unconfirmedCopyIds, setUnconfirmedCopyIds] = useState<ReadonlySet<number>>(() => new Set());
  const started = pages.length > 0;
  const lastPage = pages.at(-1);
  const result = pages.reduce((total, page) => ({
    inspected: total.inspected + page.inspected,
    verified: total.verified + page.verified,
    unconfirmed: total.unconfirmed + page.unconfirmed,
  }), { inspected: 0, verified: 0, unconfirmed: 0 });
  const matchesCoverageFilter = (row: CoverageRow, state: S3QueueFilter, reason: S3StopFilter) => {
    if (state === 'all') return true;
    const requestUnconfirmed = unconfirmedCopyIds.has(row.id);
    if (state === 'unconfirmed') return requestUnconfirmed;
    return !requestUnconfirmed && row.queueState === state
      && (state !== 'stopped' || reason === 'all' || (row.stopReason ?? 'requiresReview') === reason);
  };
  const matchesPage = (page: S3CoveragePage, state: S3QueueFilter, reason: S3StopFilter) =>
    state === 'all' || page.unconfirmedVersions?.some(row => matchesCoverageFilter(row, state, reason));
  const unconfirmedPages = pages.flatMap((page, index) => matchesPage(page, 'unconfirmed', 'all') ? [index] : []);
  const filteredPages = pages.flatMap((page, index) => matchesPage(page, queueFilter, stopFilter) ? [index] : []);
  const pageIndex = filteredPages.includes(visiblePage) ? visiblePage : filteredPages[0];
  const position = filteredPages.indexOf(pageIndex);
  const currentPage = pages[pageIndex];
  const visibleRows = (currentPage?.unconfirmedVersions ?? []).filter(row => matchesCoverageFilter(row, queueFilter, stopFilter));
  const selectableRows = currentPage?.canPlanLegacyS3Copy
    ? visibleRows.filter(row => row.queueState === 'notQueued' && !unconfirmedCopyIds.has(row.id)) : [];
  const selectedRows = selectableRows.filter(row => selectedCopyIds.includes(row.id));
  const batchSize = Math.min(S3_COPY_BATCH_SIZE, selectableRows.length);
  useEffect(() => () => request.current?.abort(), []);

  const scan = async (mode: 'restart' | 'next' | 'refresh' | 'refreshUnconfirmed', refreshIndex = pageIndex) => {
    const restart = mode === 'restart';
    const refreshUnconfirmed = mode === 'refreshUnconfirmed';
    const refreshing = mode === 'refresh';
    const refreshPages = refreshUnconfirmed ? unconfirmedPages : refreshing ? [refreshIndex] : [];
    if (request.current) return;
    if ((refreshing || refreshUnconfirmed) && (!refreshPages.length || lastPage?.throughId === undefined)) return;
    const afterId = restart ? 0 : lastPage?.nextAfterId;
    if (!refreshPages.length && afterId == null) return;
    const rawCaseNumber = caseNumber.trim();
    const requestedCaseId = rawCaseNumber ? Number(rawCaseNumber) : undefined;
    if (restart && requestedCaseId !== undefined && (!/^[1-9]\d*$/.test(rawCaseNumber) || requestedCaseId > 2147483647)) {
      setError('Укажите целый положительный номер дела.');
      return;
    }
    const caseId = restart ? requestedCaseId : scannedCaseId;
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    setError(null);
    try {
      const throughId = restart ? undefined : lastPage?.throughId;
      if (refreshPages.length > 0) {
        for (const index of refreshPages) {
          const cursor = index === 0 ? 0 : pages[index - 1]?.nextAfterId;
          if (cursor == null || controller.signal.aborted) return;
          const page = await apiService.getCaseDocumentS3Coverage(cursor, controller.signal, caseId, throughId);
          if (controller.signal.aborted) return;
          if (page.throughId !== throughId) {
            setError('Граница проверки изменилась. Начните проверку заново.');
            return;
          }
          if (page.nextAfterId !== pages[index].nextAfterId) {
            setError('Состав порции изменился. Начните проверку заново, чтобы проверить все версии.');
            return;
          }
          setPages(previous => previous.map((item, pageNumber) => pageNumber === index ? page : item));
          if (index === pageIndex) setSelectedCopyIds([]);
          const refreshedIds = new Set(pages[index].unconfirmedVersions?.map(row => row.id));
          setUnconfirmedCopyIds(previous => new Set([...previous].filter(id => !refreshedIds.has(id))));
          setCopyIssues(previous => Object.fromEntries(
            Object.entries(previous).filter(([id]) => !refreshedIds.has(Number(id))),
          ));
          setBatchResult(previous => previous?.page === index ? undefined : previous);
        }
        return;
      }
      if (afterId == null) return;
      const page = await apiService.getCaseDocumentS3Coverage(afterId, controller.signal, caseId, throughId);
      if (controller.signal.aborted) return;
      if (throughId !== undefined && page.throughId !== throughId) {
        setError('Граница проверки изменилась. Начните проверку заново.');
        return;
      }
      setPages(previous => restart ? [page] : [...previous, page]);
      if (restart) {
        setCopyPageIndex(undefined);
        setUnconfirmedCopyIds(new Set());
        setSelectedCopyIds([]);
        setCopyIssues({});
        setBatchResult(undefined);
        setQueueFilter('all');
        setStopFilter('all');
        setVisiblePage(0);
      } else if (queueFilter === 'all' || (position < 0 && matchesPage(page, queueFilter, stopFilter))) {
        setSelectedCopyIds([]);
        setVisiblePage(pages.length);
      }
      if (restart) setScannedCaseId(caseId);
    } catch (err) {
      if (!controller.signal.aborted) setError(extractDisplayErrorMessage(err, 'Не удалось проверить наличие копий в S3.'));
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setLoading(false);
    }
  };

  const markQueued = (ids: ReadonlySet<number>) => {
    if (ids.size === 0) return;
    setCopyPageIndex(pageIndex);
    setPages(previous => previous.map((page, index) => index === pageIndex ? {
      ...page, unconfirmedVersions: page.unconfirmedVersions?.map(item => ids.has(item.id)
        ? { ...item, queueState: 'pending', stopReason: null, retryOperationId: null } : item),
    } : page));
    setSelectedCopyIds(previous => previous.filter(id => !ids.has(id)));
  };

  const markCopyRequestsUnconfirmed = (ids: ReadonlySet<number>) => {
    if (ids.size === 0) return;
    setCopyPageIndex(pageIndex);
    setUnconfirmedCopyIds(previous => new Set([...previous, ...ids]));
    setSelectedCopyIds(previous => previous.filter(id => !ids.has(id)));
  };

  const queueCopy = async (row: CoverageRow) => {
    const { id, version, retryOperationId } = row;
    const retry = row.queueState === 'stopped' && !!retryOperationId;
    if (request.current || unconfirmedCopyIds.has(id)
      || (!retry && !(row.queueState === 'notQueued' && currentPage?.canPlanLegacyS3Copy))) return;
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    setError(null);
    let queueRequestSent = false;
    try {
      const runId = retry ? null : crypto.randomUUID();
      let preview: string | null = null;
      if (runId) {
        let plan = await readS3CopyPlan(id, runId, null, controller.signal);
        if (controller.signal.aborted) return;
        if (plan.status === 'registrationRequired') {
          const registration = await readS3Registration(id, null, controller.signal);
          if (controller.signal.aborted) return;
          if (registration.status === 'ready' && isS3Preview(registration.preview)) {
            const approved = await confirm({
              title: 'Зарегистрировать исходный файл?',
              description: `Версия ${version} документа №${id} будет добавлена в каталог хранилища. Затем можно подтвердить копирование в S3.`,
              confirmLabel: 'Зарегистрировать', cancelLabel: 'Отмена', signal: controller.signal,
            });
            if (!approved || controller.signal.aborted) return;
            const receipt = await readS3Registration(id, registration.preview, controller.signal);
            if (controller.signal.aborted) return;
            if (receipt.status !== 'registered') {
              setError('Исходный файл изменился. Подготовьте копирование заново.');
              return;
            }
            toast.success('Исходный файл зарегистрирован.', 'Хранилище');
          } else if (registration.status !== 'registered') {
            setError('Не удалось зарегистрировать исходный файл. Проверьте документ.');
            return;
          }
          plan = await readS3CopyPlan(id, runId, null, controller.signal);
          if (controller.signal.aborted) return;
        }
        if (plan.status === 'planned' && isS3Preview(plan.preview)) {
          preview = plan.preview;
        } else if (plan.status !== 'pending') {
          setError(S3_PLAN_MESSAGES[plan.status] ?? 'Не удалось подготовить копирование.');
          return;
        }
      }
      const alreadyPending = runId !== null && preview === null;
      const approved = alreadyPending || await confirm({
        title: retry ? 'Повторить копирование в S3?' : 'Поставить копирование в S3 в очередь?',
        description: `Версия ${version} документа №${id} будет поставлена в очередь${retry ? ' повторно' : ''}. Наличие копии можно проверить после обработки.`,
        confirmLabel: 'Поставить в очередь', cancelLabel: 'Отмена', signal: controller.signal,
      });
      if (!approved || controller.signal.aborted) return;
      if (retry && retryOperationId) {
        queueRequestSent = true;
        const receipt = await apiService.retryCaseDocumentS3Copy(id, retryOperationId, controller.signal);
        if (controller.signal.aborted) return;
        if (receipt.documentId !== id || receipt.operationId !== retryOperationId || receipt.status !== 'pending') throw new Error();
      } else if (runId && preview) {
        queueRequestSent = true;
        const receipt = await readS3CopyPlan(id, runId, preview, controller.signal);
        if (controller.signal.aborted) return;
        if (receipt.status !== 'pending') {
          setError(S3_PLAN_MESSAGES[receipt.status] ?? 'Не удалось подтвердить постановку в очередь.');
          return;
        }
      }
      markQueued(new Set([id]));
      setCopyIssues(previous => ({ ...previous, [id]: '' }));
      toast.success(alreadyPending ? 'Копирование уже в очереди.' : 'Копирование поставлено в очередь.', 'Хранилище');
    } catch (cause) {
      if (!controller.signal.aborted) {
        setError(extractDisplayErrorMessage(cause, 'Не удалось подтвердить копирование. Перепроверьте порцию.'));
        if (queueRequestSent) markCopyRequestsUnconfirmed(new Set([id]));
      }
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setLoading(false);
    }
  };

  const queueSelectedCopies = async () => {
    if (request.current || selectedRows.length === 0) return;
    const controller = new AbortController();
    const { signal } = controller;
    const runId = crypto.randomUUID();
    const registrations = new Map<number, string>();
    const copies = new Map<number, string>();
    const queued = new Set<number>();
    const unconfirmed = new Set<number>();
    const issues: Record<number, string> = {};
    let registered = 0;
    request.current = controller;
    setLoading(true);
    setError(null);
    const showBatchStatus = (text: string) => setBatchResult({ page: pageIndex, text });
    const planCopy = async (id: number) => {
      const plan = await readS3CopyPlan(id, runId, null, signal);
      if (plan.status === 'planned' && isS3Preview(plan.preview)) copies.set(id, plan.preview);
      else if (plan.status === 'pending') queued.add(id);
      else if (plan.status !== 'registrationRequired') {
        issues[id] = S3_PLAN_MESSAGES[plan.status] ?? 'Не удалось подготовить копирование.';
      }
      return plan.status;
    };
    try {
      for (const [index, { id }] of selectedRows.entries()) {
        if (signal.aborted) return;
        showBatchStatus(`Проверяем версию ${index + 1} из ${selectedRows.length}.`);
        try {
          if (await planCopy(id) !== 'registrationRequired' || signal.aborted) continue;
          const registration = await readS3Registration(id, null, signal);
          if (registration.status === 'ready' && isS3Preview(registration.preview)) {
            registrations.set(id, registration.preview);
          } else if (registration.status === 'registered') {
            if (await planCopy(id) === 'registrationRequired') issues[id] = S3_PLAN_MESSAGES.registrationRequired;
          } else {
            issues[id] = S3_PLAN_MESSAGES.sourceConflict;
          }
        } catch {
          issues[id] = 'Не удалось проверить файл. Перепроверьте порцию.';
        }
      }
      if (signal.aborted) return;
      if (registrations.size > 0) {
        const approved = await confirm({
          title: 'Зарегистрировать исходные файлы?',
          description: `Версий для добавления в каталог: ${registrations.size}. Копирование в S3 подтверждается отдельно.`,
          confirmLabel: 'Зарегистрировать', cancelLabel: 'Пропустить', signal,
        });
        if (signal.aborted) return;
        for (const [id, preview] of registrations) {
          if (signal.aborted) return;
          if (!approved) {
            issues[id] = 'Исходный файл ожидает регистрации.';
            continue;
          }
          showBatchStatus(`Регистрируем документ №${id}.`);
          try {
            const receipt = await readS3Registration(id, preview, signal);
            if (receipt.status === 'registered') {
              registered++;
              if (!signal.aborted && await planCopy(id) === 'registrationRequired') {
                issues[id] = S3_PLAN_MESSAGES.registrationRequired;
              }
            } else issues[id] = S3_PLAN_MESSAGES.sourceConflict;
          } catch {
            issues[id] = 'Не удалось подтвердить регистрацию или подготовить копирование. Перепроверьте порцию.';
          }
        }
      }
      if (signal.aborted) return;
      if (copies.size > 0) {
        const approved = await confirm({
          title: 'Поставить выбранные копии в очередь?',
          description: `Версий для копирования в S3: ${copies.size}. Наличие копий можно проверить после обработки.`,
          confirmLabel: 'Поставить в очередь', cancelLabel: 'Отмена', signal,
        });
        if (signal.aborted) return;
        for (const [id, preview] of copies) {
          if (signal.aborted) return;
          if (!approved) {
            issues[id] = 'Копирование ожидает подтверждения.';
            continue;
          }
          showBatchStatus(`Ставим в очередь документ №${id}.`);
          try {
            const receipt = await readS3CopyPlan(id, runId, preview, signal);
            if (receipt.status === 'pending') queued.add(id);
            else issues[id] = S3_PLAN_MESSAGES[receipt.status] ?? 'Не удалось подтвердить постановку в очередь.';
          } catch {
            unconfirmed.add(id);
          }
        }
      }
    } catch {
      if (!signal.aborted) setError('Не удалось завершить подготовку выбранных копий. Перепроверьте порцию.');
    } finally {
      request.current = null;
      if (!signal.aborted) {
        markQueued(queued);
        markCopyRequestsUnconfirmed(unconfirmed);
        setCopyIssues(previous => ({
          ...previous, ...Object.fromEntries(selectedRows.map(({ id }) => [id, issues[id] ?? ''])),
        }));
        showBatchStatus(`Зарегистрировано: ${registered} · в очереди: ${queued.size} · требуют внимания: ${Object.keys(issues).length + unconfirmed.size}`);
        setLoading(false);
      }
    }
  };

  return (
    <section className="mt-3 space-y-2 border-t border-slate-200 pt-3 text-sm text-slate-700">
      <h5 className="font-semibold text-slate-900">Копии версий документов дела</h5>
      <p>Проверка по журналу хранилища включает прежние версии. Файлы из S3 не скачиваются.</p>
      {lastPage?.throughId !== undefined && <p>Чтобы учесть новые версии документов, начните проверку заново.</p>}
      <label className="flex flex-wrap items-center gap-2">
        Номер дела для проверки
        <input type="text" inputMode="numeric" value={caseNumber} onChange={event => setCaseNumber(event.target.value)}
          placeholder="Все дела" className="w-36 rounded border px-2 py-1" />
      </label>
      {started && <p role="status">{scannedCaseId !== undefined && `Дело №${scannedCaseId}. `}Просмотрено {result.inspected} · с подтверждённой копией {result.verified} · без подтверждения {result.unconfirmed}
        {lastPage?.nextAfterId === null ? '. Просмотр завершён.' : '. Остались следующие версии.'}</p>}
      {error && <p role="alert" className="text-amber-900">{error}</p>}
      {batchResult && (batchResult.page === pageIndex || pageIndex === undefined) && <p role="status">{batchResult.text}</p>}
      {(queueFilter === 'unconfirmed' || pages.some(page => page.unconfirmedVersions?.length)) && (
        <label className="flex flex-wrap items-center gap-2">
          Состояние очереди в проверенных порциях
          <select value={queueFilter} disabled={loading} className="rounded border px-2 py-1" onChange={event => {
            const filter = event.target.value as S3QueueFilter;
            setSelectedCopyIds([]);
            setQueueFilter(filter);
            setStopFilter('all');
            setVisiblePage(pages.findIndex(page => matchesPage(page, filter, 'all')));
          }}>
            <option value="all">Все состояния</option>
            {Object.entries(S3_QUEUE_STATE_LABELS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
            {(unconfirmedCopyIds.size > 0 || queueFilter === 'unconfirmed') &&
              <option value="unconfirmed">Запросы без подтверждения ({unconfirmedCopyIds.size})</option>}
          </select>
        </label>
      )}
      {queueFilter === 'stopped' && (
        <label className="flex flex-wrap items-center gap-2">
          Причина остановки копирования
          <select value={stopFilter} disabled={loading} className="rounded border px-2 py-1" onChange={event => {
            const filter = event.target.value as S3StopFilter;
            setStopFilter(filter);
            setVisiblePage(pages.findIndex(page => matchesPage(page, 'stopped', filter)));
          }}>
            <option value="all">Все причины</option>
            {Object.entries(S3_STOP_REASON_LABELS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
        </label>
      )}
      {queueFilter !== 'all' && position < 0 && <p role="status">{queueFilter === 'unconfirmed'
        ? 'В проверенных порциях все запросы уточнены.'
        : stopFilter === 'all' ? 'В проверенных порциях нет версий с таким состоянием очереди.'
          : 'В проверенных порциях нет версий с такой причиной остановки.'}</p>}
      {visibleRows.length > 0 && (
        <details>
          <summary className="cursor-pointer font-medium">Версии без подтверждения в этой порции ({visibleRows.length})</summary>
          {batchSize > 0 &&
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <button type="button" disabled={loading || selectedRows.length === batchSize}
                onClick={() => setSelectedCopyIds(selectableRows.slice(0, batchSize).map(row => row.id))}
                className="rounded border px-2 py-1 disabled:opacity-50">
                {batchSize < selectableRows.length ? `Выбрать первые ${batchSize}` : 'Выбрать все доступные'}
              </button>
              {selectedRows.length > 0 && <button type="button" disabled={loading} onClick={() => setSelectedCopyIds([])}
                className="rounded border px-2 py-1 disabled:opacity-50">Снять выбор</button>}
              <button type="button" disabled={loading || selectedRows.length === 0} onClick={() => void queueSelectedCopies()}
                className="rounded border px-2 py-1 disabled:opacity-50">Подготовить выбранные копии ({selectedRows.length})</button>
            </div>}
          <ul className="mt-1 max-h-52 space-y-1 overflow-y-auto">
            {visibleRows.map(row => {
              const { id, clientCaseId, version, queueState, stopReason, retryOperationId } = row;
              const requestUnconfirmed = unconfirmedCopyIds.has(id);
              return (
                <li key={id} className="flex flex-wrap items-baseline gap-x-2">
                  {queueState === 'notQueued' && currentPage?.canPlanLegacyS3Copy &&
                    <input type="checkbox" aria-label={`Выбрать документ №${id} для копирования`}
                      checked={selectedCopyIds.includes(id)}
                      disabled={loading || requestUnconfirmed || (selectedRows.length >= S3_COPY_BATCH_SIZE && !selectedCopyIds.includes(id))}
                      onChange={event => {
                        const checked = event.target.checked;
                        setSelectedCopyIds(previous => checked ? [...previous, id] : previous.filter(selected => selected !== id));
                      }} />}
                  <a href={`/cases/${clientCaseId}?${CASE_DETAIL_TAB_QUERY_PARAM}=documents&${CASE_DOCUMENT_QUERY_PARAM}=${id}`}
                    target="_blank" rel="noopener noreferrer" className="font-medium text-blue-700 underline">Документ №{id} · версия {version}</a>
                  <span>Дело №{clientCaseId}</span>
                  {queueState && !requestUnconfirmed && <span>{S3_QUEUE_STATE_LABELS[queueState]}</span>}
                  {queueState === 'stopped' && !requestUnconfirmed && <span>{S3_STOP_REASON_LABELS[stopReason ?? 'requiresReview']}</span>}
                  {requestUnconfirmed && <span className="basis-full text-amber-900">{S3_UNCONFIRMED_REQUEST}</span>}
                  {queueState === 'stopped' && retryOperationId && <button type="button" disabled={loading || requestUnconfirmed} onClick={() => void queueCopy(row)}
                    aria-label={`Повторить копирование документа №${id} в S3`} className="font-medium text-blue-700 underline disabled:opacity-50">
                    Повторить копирование
                  </button>}
                  {queueState === 'notQueued' && currentPage?.canPlanLegacyS3Copy &&
                    <button type="button" disabled={loading || requestUnconfirmed} onClick={() => void queueCopy(row)}
                      aria-label={`Подготовить копирование документа №${id} в S3`}
                      className="font-medium text-blue-700 underline disabled:opacity-50">
                      Подготовить копирование
                    </button>}
                  {copyIssues[id] && <span className="basis-full text-amber-900">{copyIssues[id]}</span>}
                </li>
              );
            })}
          </ul>
        </details>
      )}
      {position >= 0 && filteredPages.length > 1 && (
        <nav aria-label="Проверенные порции документов" className="flex flex-wrap items-center gap-2">
          <button type="button" disabled={loading || position === 0}
            onClick={() => { setSelectedCopyIds([]); setVisiblePage(filteredPages[position - 1]); }}
            className="rounded border px-2 py-1 disabled:opacity-50">Предыдущая порция</button>
          <span>Порция {pageIndex + 1} из {pages.length}{currentPage?.unconfirmed === 0 && ' · все копии подтверждены'}</span>
          <button type="button" disabled={loading || position === filteredPages.length - 1}
            onClick={() => { setSelectedCopyIds([]); setVisiblePage(filteredPages[position + 1]); }}
            className="rounded border px-2 py-1 disabled:opacity-50">Следующая проверенная порция</button>
        </nav>
      )}
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={loading} onClick={() => void scan('restart')} className="rounded border px-2 py-1 font-medium disabled:opacity-50">
          {started ? 'Проверить заново' : 'Проверить наличие копий'}
        </button>
        {currentPage && lastPage?.throughId !== undefined && <button type="button" disabled={loading}
          onClick={() => void scan('refresh')} className="rounded border px-2 py-1 font-medium disabled:opacity-50">Перепроверить эту порцию</button>}
        {copyPageIndex !== undefined && copyPageIndex !== pageIndex && lastPage?.throughId !== undefined &&
          <button type="button" disabled={loading} onClick={() => void scan('refresh', copyPageIndex)}
            className="rounded border px-2 py-1 font-medium disabled:opacity-50">Перепроверить порцию копирования ({copyPageIndex + 1})</button>}
        {queueFilter === 'unconfirmed' && unconfirmedPages.length > 1 && lastPage?.throughId !== undefined &&
          <button type="button" disabled={loading} onClick={() => void scan('refreshUnconfirmed')}
            className="rounded border px-2 py-1 font-medium disabled:opacity-50">Перепроверить запросы во всех порциях ({unconfirmedPages.length})</button>}
        {lastPage?.nextAfterId != null && <button type="button"
          disabled={loading || caseNumber.trim() !== String(scannedCaseId ?? '')} onClick={() => void scan('next')}
          className="rounded border px-2 py-1 font-medium disabled:opacity-50">Проверить следующие версии</button>}
      </div>
    </section>
  );
}

async function reconcileReport(releasedMarkers: boolean, params: { apply?: boolean; afterKey?: string | null; limit: number }): Promise<StorageStageRecoveryReportDto> {
  if (!releasedMarkers) return apiService.reconcileStorageStages(params);
  const report = await apiService.reconcileStorageStageMarkers(params);
  return { ...report, settled: report.removed, retained: report.inspected - report.removed };
}

export function StorageCapacityRecoverySettings({ releasedMarkers = false }: { releasedMarkers?: boolean } = {}) {
  const { confirm } = useDialog();
  const toast = useToast();
  const timeZone = useUserTimeZone();
  const [afterKey, setAfterKey] = useState<string | null>(null);
  const [previousKeys, setPreviousKeys] = useState<Array<string | null>>([]);
  const [refreshId, setRefreshId] = useState(0);
  const [loading, setLoading] = useState(true);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [health, setHealth] = useState<StorageCapacityHealthDto | null>(null);
  const [healthFailed, setHealthFailed] = useState(false);
  const [healthLoading, setHealthLoading] = useState(!releasedMarkers);
  const [report, setReport] = useState<StorageStageRecoveryReportDto | null>(null);

  useEffect(() => {
    if (releasedMarkers) return;
    let current = true;
    setHealth(null);
    setHealthFailed(false);
    setHealthLoading(true);
    void apiService.getStorageCapacityHealth().then(nextHealth => {
      if (current) setHealth(nextHealth);
    }).catch(() => {
      if (current) setHealthFailed(true);
    }).finally(() => {
      if (current) setHealthLoading(false);
    });
    return () => { current = false; };
  }, [refreshId, releasedMarkers]);

  useEffect(() => {
    let current = true;
    setLoading(true);
    setError(null);
    setReport(null);
    void reconcileReport(releasedMarkers, { afterKey, limit: 50 }).then(nextReport => {
      if (current) setReport(nextReport);
    }).catch((loadError: unknown) => {
      if (current) setError(extractDisplayErrorMessage(loadError, 'Не удалось проверить резервы хранилища.'));
    }).finally(() => {
      if (current) setLoading(false);
    });
    return () => { current = false; };
  }, [afterKey, refreshId, releasedMarkers]);

  const apply = async () => {
    if (!report?.eligible || applying || loading) return;
    const approved = await confirm({
      title: releasedMarkers ? 'Удалить служебные маркеры' : 'Подтвердить восстановление резервов',
      description: releasedMarkers
        ? `Можно удалить служебных маркеров: ${report.eligible}. CRM повторно проверит освобождение резервов и завершение записи файлов. Документы и содержимое временных файлов сохранятся.`
        : `На странице найдено резервов для восстановления: ${report.eligible}. Система повторно проверит полные файлы и отсутствие файлов остановившихся загрузок. Резервы продолжающихся загрузок и неполных файлов сохранятся.`,
      confirmLabel: releasedMarkers ? 'Удалить маркеры' : 'Подтвердить',
      cancelLabel: 'Отмена',
    });
    if (!approved) return;
    setApplying(true);
    try {
      const result = await reconcileReport(releasedMarkers, { apply: true, afterKey, limit: 50 });
      toast.success(releasedMarkers ? `Удалено служебных маркеров: ${result.settled}.` : `Восстановлено резервов: ${result.settled}.`, 'Хранилище');
      setRefreshId(value => value + 1);
    } catch (applyError) {
      setError(extractDisplayErrorMessage(applyError, releasedMarkers ? 'Не удалось очистить служебные маркеры.' : 'Не удалось подтвердить файлы.'));
    } finally {
      setApplying(false);
    }
  };

  const nextPage = () => {
    if (!report?.nextAfterKey) return;
    setPreviousKeys(keys => [...keys, afterKey]);
    setAfterKey(report.nextAfterKey);
  };

  const previousPage = () => {
    const previous = previousKeys.at(-1);
    if (previous === undefined) return;
    setPreviousKeys(keys => keys.slice(0, -1));
    setAfterKey(previous);
  };

  return (
    <div className="space-y-3">
      {!releasedMarkers && <section className="rounded-xl border border-slate-200 bg-white p-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h4 className="font-semibold text-slate-900">Резервы места для файлов</h4>
            <p className="text-sm text-slate-600">Сверка не удаляет файлы и не освобождает место у неполных загрузок.</p>
          </div>
          <button type="button" onClick={() => setRefreshId(value => value + 1)} disabled={loading || healthLoading || applying}
            className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-medium disabled:opacity-50">
            Обновить
          </button>
        </div>
        {healthFailed && <p role="status" className="mt-3 text-sm text-amber-900">Не удалось проверить состояние очереди S3 и резервы места. Нажмите «Обновить».</p>}
        {health?.caseDocumentS3Policy && !health.caseDocumentS3AdmissionIssue && (
          <p className="mt-3 text-sm text-slate-700">{CASE_S3_POLICY_LABELS[health.caseDocumentS3Policy]}</p>
        )}
        {health?.caseDocumentS3AdmissionIssue && (
          <p role="status" className="mt-3 text-sm text-amber-900">
            {health.caseDocumentS3AdmissionIssue === 'connectionMissing'
              ? 'В политике хранения документов дела выбран S3, но подключение не задано. Загрузка документов по этой политике недоступна.'
              : 'PayPlanner не может проверить свободное место в S3 для этой политики. Загрузка документов по этой политике недоступна.'}
          </p>
        )}
        {health?.caseDocumentS3Queue && (
          <div className="mt-3 space-y-1 border-t border-slate-200 pt-3 text-sm text-slate-700">
            <h5 className="font-semibold text-slate-900">Очередь копий документов дела в S3</h5>
            {health.caseDocumentS3Queue.workerEnabled === false &&
              <p className="text-amber-900">Фоновая обработка очереди отключена в настройках сервера.</p>}
            <p>Ожидают или обрабатываются: <strong>{health.caseDocumentS3Queue.pending}</strong>
              {health.caseDocumentS3Queue.oldestPendingAt && <>
                {' · самая ранняя: '}{formatDateTimeInTimeZone(health.caseDocumentS3Queue.oldestPendingAt, timeZone)}
              </>}
            </p>
            <p className={health.caseDocumentS3Queue.deadLetter > 0 ? 'text-amber-900' : undefined}>
              Остановлены и требуют проверки: <strong>{health.caseDocumentS3Queue.deadLetter}</strong>
            </p>
            <p className="text-slate-600">Показаны операции записи и восстановления копий из очереди. Полнота резервного копирования проверяется отдельно.</p>
          </div>
        )}
        {health?.caseDocumentS3Queue && <CaseDocumentS3Coverage />}
        {health && (
          <p className="mt-3 text-sm text-slate-700">
            Ожидающих резервов всех загрузок: <strong>{health.pendingCapacityReservations}</strong>
            {health.oldestCapacityReservationAt && (
              <> · старейший: {formatDateTimeInTimeZone(health.oldestCapacityReservationAt, timeZone)}</>
            )}
          </p>
        )}
        {health && (
          <p className="mt-1 text-sm text-slate-700">
            Из них для временных файлов: <strong>{health.pendingStageCapacityReservations}</strong>
            {health.oldestStageCapacityReservationAt && (
              <> · старейший обновлён: {formatDateTimeInTimeZone(health.oldestStageCapacityReservationAt, timeZone)}</>
            )}
          </p>
        )}
      </section>}

      <section className="rounded-xl border border-slate-200 bg-white p-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h4 className="font-semibold text-slate-900">{releasedMarkers ? 'Очистка служебных маркеров' : 'Проверка прерванных загрузок'}</h4>
            <p className="text-sm text-slate-600">{releasedMarkers
              ? 'Резервы, освобождённые более 10 минут назад, по 50 записей на странице. Очистка удаляет только служебные маркеры; файлы документов и бюджет хранения сохраняются.'
              : 'Показаны только временные файлы с резервом старше 10 минут, по 50 записей на странице.'}</p>
          </div>
          <div className="flex flex-wrap gap-2">
          {releasedMarkers && <button type="button" onClick={() => setRefreshId(value => value + 1)} disabled={loading || applying}
            className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-medium disabled:opacity-50">Обновить</button>}
          <button type="button" onClick={() => void apply()}
            disabled={loading || applying || !report?.eligible}
            className="rounded-lg bg-amber-700 px-3 py-2 text-sm font-medium text-white disabled:opacity-50">
            {applying ? 'Подтверждение…' : `${releasedMarkers ? 'Очистить маркеры' : 'Подтвердить восстановление'}${report?.eligible ? ` (${report.eligible})` : ''}`}
          </button>
          </div>
        </div>
        {error && <p role="alert" className="mt-3 text-sm text-red-700">{error}</p>}
        {loading && <p className="mt-3 text-sm text-slate-500">Проверка…</p>}
        {!loading && report && (
          <>
            <p className="mt-3 text-sm text-slate-700">
              Проверено: {report.inspected}. {releasedMarkers ? 'Можно очистить маркеров' : 'Можно восстановить резервов'}: {report.eligible}. Без изменений: {report.retained}.
            </p>
            {report.items.length === 0 ? (
              <p className="mt-3 text-sm text-slate-500">{releasedMarkers ? 'На этой странице освобождённых резервов нет.' : 'На этой странице старых резервов нет.'}</p>
            ) : (
              <ul className="mt-3 divide-y divide-slate-100 rounded-lg border border-slate-200">
                {report.items.map(item => (
                  <li key={item.key} className="space-y-1 p-2 text-sm">
                    <div className="flex flex-wrap justify-between gap-2">
                      <code className="break-all text-xs text-slate-600">{item.key}</code>
                      <span className={item.status === 'eligible' || item.status === 'eligibleReleasedMarker' ? 'font-medium text-emerald-700' : 'text-amber-800'}>
                        {STATUS_LABELS[item.status] ?? 'Требует разбора — резерв сохранён'}
                      </span>
                    </div>
                    {item.relativePath && <p className="break-all text-xs text-slate-600">Файл: {item.relativePath}</p>}
                    <p className="text-xs text-slate-500">
                      {releasedMarkers ? 'Размер исходной загрузки' : 'Ожидалось'}: {item.expectedBytes.toLocaleString('ru-RU')} Б
                      {typeof item.observedBytes === 'number' && ` · найдено: ${item.observedBytes.toLocaleString('ru-RU')} Б`}
                      {' · '}обновлён: {formatDateTimeInTimeZone(item.updatedAt, timeZone)}
                    </p>
                  </li>
                ))}
              </ul>
            )}
            <div className="mt-3 flex gap-2">
              <button type="button" onClick={previousPage} disabled={previousKeys.length === 0 || applying}
                className="rounded-lg border border-slate-300 px-3 py-2 text-sm disabled:opacity-50">Назад</button>
              <button type="button" onClick={nextPage} disabled={!report.hasMore || !report.nextAfterKey || applying}
                className="rounded-lg border border-slate-300 px-3 py-2 text-sm disabled:opacity-50">Далее</button>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
