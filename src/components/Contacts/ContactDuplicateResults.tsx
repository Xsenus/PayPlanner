import { useMemo, useState } from 'react';
import { EyeOff, RefreshCw } from 'lucide-react';
import type { ContactDirectoryItemDto } from '../../services/api';
import {
  allContactDuplicateCriteria,
  contactDuplicatePairKey,
  findContactDuplicateGroups,
  type ContactDuplicateGroup,
} from '../../utils/contactDuplicates';
import { TablePagination } from '../ui/TablePagination';
import { contactKindLabel } from './contactFormatters';

type Props = {
  contacts: ContactDirectoryItemDto[];
  ready: boolean;
  disabled: boolean;
  onChoose: (group: ContactDuplicateGroup) => void;
  onClearSelection: (onlyPair?: string) => void;
  onRefresh: () => void;
};

const criteriaLabels = [
  ['phone', 'Телефон'],
  ['email', 'Email'],
  ['inn', 'ИНН организаций'],
] as const;

const russianPlural = new Intl.PluralRules('ru');

function groupSize(count: number) {
  const form = russianPlural.select(count);
  return `${count} ${form === 'one' ? 'запись' : form === 'few' ? 'записи' : 'записей'}`;
}

export function ContactDuplicateResults({ contacts, ready, disabled, onChoose, onClearSelection, onRefresh }: Props) {
  const [criteria, setCriteria] = useState(allContactDuplicateCriteria);
  const [hidden, setHidden] = useState<Set<string>>(() => new Set());
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const groups = useMemo(() => ready ? findContactDuplicateGroups(contacts, criteria, hidden) : [], [contacts, criteria, hidden, ready]);
  const pageCount = Math.ceil(groups.length / pageSize);
  const currentPage = Math.min(page, Math.max(1, pageCount));
  const visible = groups.slice((currentPage - 1) * pageSize, currentPage * pageSize);
  const onlyOne = Object.values(criteria).filter(Boolean).length === 1;

  const resetHidden = () => {
    setPage(1);
    setHidden(new Set());
  };

  return (
    <>
      <p role="status" aria-label="Результат поиска дублей" className="sr-only">
        {ready ? `Групп возможных совпадений: ${groups.length}.` : ''}
      </p>
      {ready && (
        <section className="space-y-2 rounded-xl border border-slate-200 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">Возможные совпадения: {groups.length}</h3>
            <button type="button" disabled={disabled} onClick={() => { resetHidden(); onRefresh(); }}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-2 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50">
              <RefreshCw aria-hidden="true" className="h-3.5 w-3.5" /> Обновить поиск
            </button>
          </div>
          <fieldset className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-slate-700">
            <legend className="sr-only">Признаки совпадения</legend>
            {criteriaLabels.map(([key, label]) => (
              <label key={key} className="inline-flex items-center gap-1.5">
                <input type="checkbox" checked={criteria[key]} disabled={disabled || (onlyOne && criteria[key])}
                  onChange={() => {
                    if (disabled || (onlyOne && criteria[key])) return;
                    onClearSelection();
                    setPage(1);
                    setCriteria({ ...criteria, [key]: !criteria[key] });
                  }} />
                {label}
              </label>
            ))}
          </fieldset>
          <p className="text-xs text-slate-600">
            Достаточно одного совпадения. Телефон или почта могут быть общими. Ошибочную пару можно скрыть до обновления поиска.
          </p>
          {hidden.size > 0 && (
            <button type="button" disabled={disabled} onClick={resetHidden} className="text-xs font-medium text-blue-700 underline">
              Вернуть скрытые пары ({hidden.size})
            </button>
          )}
          {groups.length === 0 ? (
            <p className="text-sm text-slate-500">
              {hidden.size ? 'Больше нет совпадений по выбранным признакам.' : 'Совпадений не найдено.'} Можно выбрать две карточки вручную.
            </p>
          ) : (
            <div key={currentPage} className="flex max-h-44 flex-wrap gap-2 overflow-y-auto">
              {visible.map((group) => {
                const { primary: main, duplicate: other, matches } = group.suggestion;
                const pair = contactDuplicatePairKey(main, other);
                const label = (item: ContactDirectoryItemDto) => main.fullName === other.fullName
                  ? `${item.fullName} (${contactKindLabel(item)} #${item.sourceId})` : item.fullName;
                return (
                  <div key={pair} className="flex min-w-0 max-w-full rounded-lg border border-blue-200 bg-blue-50 text-blue-800">
                    <button type="button" disabled={disabled} onClick={() => onChoose(group)}
                      className="min-w-0 rounded-l-lg px-2.5 py-1.5 text-left text-xs [overflow-wrap:anywhere] hover:bg-blue-100">
                      <span className="block font-semibold">Основная — {label(main)} · Дубль — {label(other)}</span>{' '}
                      <span>В группе {groupSize(group.contacts.length)} · {matches.join(', ')}</span>
                    </button>
                    <button type="button" disabled={disabled} title="Скрыть пару до обновления поиска"
                      aria-label={`Скрыть пару ${label(main)} и ${label(other)}`}
                      className="rounded-r-lg border-l border-blue-200 px-2.5 hover:bg-blue-100"
                      onClick={() => {
                        onClearSelection(pair);
                        setHidden(new Set(hidden).add(pair));
                      }}>
                      <EyeOff className="h-4 w-4" aria-hidden="true" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
          {groups.length > 10 && (
            <TablePagination page={currentPage} totalPages={pageCount} totalItems={groups.length}
              pageSize={pageSize} pageSizeOptions={[10, 25, 50]} onPageChange={setPage}
              onPageSizeChange={(size) => { setPageSize(size); setPage(1); }}
              recordsLabel="Групп" pageSizeLabel="Групп на странице" previousLabel="Предыдущие группы" nextLabel="Следующие группы" />
          )}
        </section>
      )}
    </>
  );
}
