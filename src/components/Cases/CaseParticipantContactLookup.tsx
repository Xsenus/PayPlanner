import { useEffect, useRef, useState } from 'react';
import type { ActResponsible } from '../../types';
import { useLegalEntities } from '../../hooks/useLegalEntities';
import { useDialog } from '../../hooks/useDialog';
import type { DocumentReadOwner } from '../../hooks/useDocumentDeliveryOwner';
import { apiService, type ContactDirectoryItemDto, type UpsertExternalContactRequestDto } from '../../services/api';
import { ContactEditorModal } from '../Contacts/ContactEditorModal';

interface Props {
  search: string;
  pageSize: number;
  directoryOwner: DocumentReadOwner;
  externalResults: number | null;
  canCreate: boolean;
  canViewLegalEntities: boolean;
  responsibles?: ActResponsible[];
  onChooseContacts: (search: string, savedId?: number) => void;
}

async function findContacts(search: string, pageSize: number, signal: AbortSignal) {
  const rows = await apiService.getContacts({ scope: 'external', search, page: 1, pageSize }, { signal });
  if (!Array.isArray(rows) || rows.length > pageSize || rows.some(row => row?.sourceType !== 'external'
    || !Number.isSafeInteger(row.sourceId) || row.sourceId <= 0 || !row.fullName?.trim())
    || new Set(rows.map(row => row.sourceId)).size !== rows.length) {
    throw new Error('Не удалось подтвердить результаты поиска в контактах.');
  }
  return rows;
}

// Mounted only for a settled query. Reuse the contact directory when it is already selected.
export function CaseParticipantContactLookup({ search, pageSize, directoryOwner, externalResults, canCreate, canViewLegalEntities, responsibles, onChooseContacts }: Props) {
  const [count, setCount] = useState<number | 'error' | null>(externalResults);
  const [attempt, setAttempt] = useState(0);
  const [editing, setEditing] = useState(false);
  const organizations = useLegalEntities({
    enabled: editing && canCreate && canViewLegalEntities,
    ownerScope: directoryOwner.scope,
  });
  const pending = useRef<AbortController | null>(null);
  const { confirm } = useDialog();
  const { capture } = directoryOwner;

  useEffect(() => {
    if (externalResults !== null) return;
    const operation = capture();
    if (!operation) return;
    const controller = new AbortController();
    const current = () => !controller.signal.aborted && operation.isCurrent();
    void findContacts(search, pageSize, controller.signal).then(rows => {
      if (current()) setCount(rows.length);
    }).catch(() => { if (current()) setCount('error'); });
    return () => controller.abort();
  }, [attempt, capture, externalResults, pageSize, search]);

  useEffect(() => () => pending.current?.abort(), []);
  function close() {
    pending.current?.abort();
    setEditing(false);
  }

  async function checkBeforeCreate(payload: UpsertExternalContactRequestDto) {
    const owner = capture();
    if (!owner || !canCreate) return false;
    if (!payload.isActive) throw new Error('Для участия в деле нужен активный контакт.');
    const controller = new AbortController();
    pending.current?.abort();
    pending.current = controller;
    const { signal } = controller;
    const current = () => !signal.aborted && owner.isCurrent();
    const fields = new Map<string, Set<string>>();
    function addTerm(label: string, value: string | null | undefined) {
      const term = value?.trim();
      if (!term) return;
      const labels = fields.get(term) ?? new Set<string>();
      labels.add(label);
      fields.set(term, labels);
    }
    addTerm(payload.contactType === 'Organization' ? 'Название организации' : 'ФИО', payload.fullName);
    addTerm('ИНН', payload.inn);
    for (const phone of payload.phones) addTerm('Телефоны', phone);
    for (const email of payload.emails) addTerm('Email', email);

    const matchedFields = new Set<string>();
    const contacts = new Set<number>();
    for (const [term, labels] of fields) {
      const rows = await findContacts(term, pageSize, signal);
      if (!current()) return false;
      if (!rows.length) continue;
      for (const label of labels) matchedFields.add(label);
      for (const row of rows) contacts.add(row.sourceId);
    }
    if (!contacts.size) return current();

    // Directory search spans several fields and returns a bounded page. Report
    // which inputs produced results without exposing values or claiming an exact match.
    const inputs = [...matchedFields].map(label => `«${label}»`).join(', ');
    const found = contacts.size === 1 ? 'один контакт' : 'разные контакты';
    const confirmed = await confirm({
      title: 'Возможный повтор контакта',
      description: `Поиск по ${matchedFields.size === 1 ? 'полю' : 'полям'} ${inputs} нашёл ${found}. Если нужный контакт уже есть, вернитесь к поиску. Создать отдельный контакт?`,
      confirmLabel: 'Создать отдельный контакт',
      cancelLabel: 'Вернуться к форме',
      signal,
    });
    return confirmed && current();
  }

  function saved(contact: ContactDirectoryItemDto) {
    if (!capture()) return;
    onChooseContacts(contact.fullName.trim(), contact.sourceId);
  }

  const button = 'rounded-md font-semibold text-blue-700 underline underline-offset-2 hover:text-blue-900 focus-visible:outline focus-visible:outline-2';
  if (count === null) return <p role="status" className="mt-3 text-sm text-slate-600">Ищем в контактах…</p>;
  if (count === 'error') return (
    <div role="alert" className="mt-3 flex flex-wrap gap-2 text-sm text-amber-800">
      Не удалось проверить контакты.
      <button type="button" className={button} onClick={() => {
        if (!capture()) return;
        setCount(null);
        setAttempt(value => value + 1);
      }}>Повторить поиск в контактах</button>
    </div>
  );
  if (count && externalResults !== null && !canCreate) return null;
  return (
    <div className="mt-3 flex flex-wrap items-center gap-2 text-sm text-slate-700">
      {count === 0 ? <span role="status">В контактах совпадений нет.</span>
        : externalResults === null ? <span role="status">Есть совпадения в контактах.</span>
        : <span>Нет нужной записи?</span>}
      {count > 0 && externalResults === null ? (
        <button type="button" className={button} onClick={() => { if (capture()) onChooseContacts(search); }}>Перейти к найденным контактам</button>
      ) : canCreate ? (
        <button type="button" className={button} onClick={() => { if (capture()) setEditing(true); }}>Создать контакт</button>
      ) : null}
      {editing && canCreate ? (
        <ContactEditorModal open mode="create-external" contact={null} initialSearch={search}
          compactParticipant legalEntities={organizations.legalEntities} canViewLegalEntities={canViewLegalEntities}
          legalEntitiesLoading={organizations.loading} legalEntitiesError={organizations.error} onRetryLegalEntities={organizations.refresh}
          responsibles={responsibles ?? []} canManageResponsible={responsibles !== undefined}
          ownerScope={directoryOwner.scope} editorOwner={directoryOwner}
          onBeforeCreate={checkBeforeCreate} onSaved={saved} onClose={close} />
      ) : null}
    </div>
  );
}
