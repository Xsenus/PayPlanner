import { SystemCheckbox } from '../ui/SystemCheckbox';
import { SystemSelect } from '../ui/SystemSelect';
import { useId, useLayoutEffect, useMemo, useState, useRef } from 'react';
import { Loader2, Plus, Save, Trash2, X } from 'lucide-react';
import { apiService, type ContactDirectoryItemDto, type ContactRole, type ContactType, type UpsertExternalContactRequestDto, type UpdateClientContactRequestDto } from '../../services/api';
import type { ActResponsible, LegalEntitySummary } from '../../types';
import { useDocumentDeliveryOwner, type DocumentReadOwner } from '../../hooks/useDocumentDeliveryOwner';
import { captureAuthSessionIdentity } from '../../services/authService';
import { useModalFocusTrap } from '../../hooks/useModalFocusTrap';
import { useFormRequirements } from '../../hooks/useFormRequirements';
import { useToast } from '../../hooks/useToast';
import { extractDisplayErrorMessage } from '../../utils/errorUtils';
import { ObjectAuditLauncher } from '../ui/ObjectAuditModal';

type ContactEditorMode = 'create-external' | 'edit-client' | 'edit-external';

interface ContactEditorModalProps {
  open: boolean;
  mode: ContactEditorMode;
  contact: ContactDirectoryItemDto | null;
  initialSearch?: string;
  onBeforeCreate?: (payload: UpsertExternalContactRequestDto) => Promise<boolean>;
  compactParticipant?: boolean;
  legalEntities: LegalEntitySummary[];
  responsibles: ActResponsible[];
  organizationContacts?: ContactDirectoryItemDto[];
  canManageResponsible: boolean;
  ownerScope?: string;
  editorOwner?: DocumentReadOwner;
  allowSave?: boolean;
  canViewLegalEntities?: boolean;
  legalEntitiesLoading?: boolean;
  legalEntitiesError?: string | null;
  onRetryLegalEntities?: () => void;
  responsiblesLoading?: boolean;
  responsiblesError?: string | null;
  onRetryResponsibles?: () => void;

  onClose: () => void;
  onSaved: (contact: ContactDirectoryItemDto) => void;
}

type ContactFormState = {
  fullName: string;
  contactType: ContactType;
  inn: string;
  roles: ContactRole[];
  phonesText: string;
  emailsText: string;
  position: string;
  powerOfAttorney: string;
  notes: string;
  legalEntityId: string;
  parentContactId: string;
  syncToPhonebook: boolean;
  isActive: boolean;
  responsibleUserId: string;
};

const DEFAULT_FORM: ContactFormState = {
  fullName: '',
  contactType: 'Person',
  inn: '',
  roles: ['Contact'],
  phonesText: '',
  emailsText: '',
  position: '',
  powerOfAttorney: '',
  notes: '',
  legalEntityId: '',
  parentContactId: '',
  syncToPhonebook: true,
  isActive: true,
  responsibleUserId: '',
};

const contactSeparator = /[\r\n,;]+/;

function toMultiline(values: string[], primary?: string | null) {
  const items = values.flatMap(value => value.split(contactSeparator)).map(item => item.trim()).filter(Boolean);
  const first = primary?.trim();
  if (first) {
    const index = items.findIndex(item => item.toLowerCase() === first.toLowerCase());
    if (index >= 0) items.splice(index, 1);
    items.unshift(first);
  }
  return items.join('\n');
}

function parseMultiline(value: string) {
  return Array.from(
    new Set(
      value
        .split(contactSeparator)
        .map((item) => item.trim())
        .filter(Boolean),
    ),
  );
}

function requiredMark(required: boolean) {
  return required ? <span className="ml-1 text-rose-500">*</span> : null;
}

function ContactValueRows({ kind, value, required, onChange }: {
  kind: 'phone' | 'email';
  value: string;
  required: boolean;
  onChange: (value: string) => void;
}) {
  const phone = kind === 'phone';
  const label = phone ? 'Телефоны' : 'Email';
  const item = phone ? 'телефон' : 'email';
  const rows = value.split('\n');
  const firstId = useId();
  const list = useRef<HTMLDivElement>(null);
  const focusRow = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (focusRow.current === null) return;
    list.current?.querySelectorAll('input')[focusRow.current]?.focus();
    focusRow.current = null;
  }, [value]);

  const replace = (index: number, count: number, additions: string[], focus = true) => {
    const next = rows.slice();
    next.splice(index, count, ...additions);
    if (focus) focusRow.current = Math.max(0, Math.min(next.length - 1, index + Math.max(0, additions.length - 1)));
    onChange(next.join('\n'));
  };
  const buttonClass = 'inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-slate-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-500 disabled:opacity-40';
  return (
    <div className="min-w-0">
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={firstId} className="text-sm font-medium text-slate-700">{label}{requiredMark(required)}</label>
        <button type="button" aria-label={`Добавить ${item}`} title={`Добавить ${item}`}
          className={`${buttonClass} text-blue-700 hover:bg-blue-50`} onClick={() => replace(rows.length, 0, [''])}>
          <Plus aria-hidden="true" className="h-4 w-4" />
        </button>
      </div>
      <p id={firstId + '-primary'} className="mt-1 text-xs text-slate-600">
        {phone ? 'Первый заполненный номер будет основным.' : 'Первый заполненный email будет основным.'}
      </p>
      <div ref={list} className="mt-1 space-y-2">
        {rows.map((row, index) => (
          <div key={index} className="flex min-w-0 items-center gap-2">
            <input
              id={index === 0 ? firstId : undefined}
              aria-describedby={firstId + '-primary'}
              aria-label={index === 0 ? label : `${phone ? 'Телефон' : 'Email'} ${index + 1}`}
              type={phone ? 'tel' : 'text'}
              inputMode={phone ? 'tel' : 'email'}
              value={row}
              placeholder={phone ? 'Номер телефона' : 'Адрес email'}
              className="min-w-0 flex-1 rounded-xl border border-slate-300 px-3 py-2.5 text-sm outline-none focus:border-blue-400 focus:ring-4 focus:ring-blue-100"
              onChange={(event) => {
                const parts = event.target.value.split(contactSeparator);
                replace(index, 1, parts.length === 1 ? parts : parts.map(part => part.trim()), parts.length > 1);
              }}
              onPaste={(event) => {
                const text = event.clipboardData.getData('text/plain');
                if (!contactSeparator.test(text)) return;
                event.preventDefault();
                const input = event.currentTarget;
                const start = input.selectionStart ?? 0;
                const end = input.selectionEnd ?? start;
                const append = Boolean(row.trim()) && start === end;
                const combined = append ? text : row.slice(0, start) + text + row.slice(end);
                const parts = combined.split(contactSeparator).map(part => part.trim()).filter(Boolean);
                if (parts.length) replace(append ? index + 1 : index, append ? 0 : 1, parts);
              }}
            />
            <button type="button" aria-label={`Удалить ${item} ${index + 1}`} title={`Удалить ${item}`}
              disabled={rows.length === 1 && !row}
              className={`${buttonClass} text-slate-500 hover:bg-rose-50 hover:text-rose-700`}
              onClick={() => replace(index, 1, [])}>
              <Trash2 aria-hidden="true" className="h-4 w-4" />
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}

function ambiguousContactNumber(value?: string) {
  const digits = value?.trim() ?? '';
  return /^(?:\d{10}|\d{12})$/.test(digits) ? digits : '';
}

function initialContactForm(contact: ContactDirectoryItemDto | null, initialSearch?: string): ContactFormState {
  if (!contact) {
    const search = initialSearch?.trim() ?? '';
    if (ambiguousContactNumber(search)) return { ...DEFAULT_FORM };
    if (/^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(search)) return { ...DEFAULT_FORM, emailsText: search };
    if (/^\+?[\d ()-]+$/.test(search) && /^[78]?\d{10}$/.test(search.replace(/\D/g, ''))) {
      return { ...DEFAULT_FORM, phonesText: search };
    }
    return { ...DEFAULT_FORM, fullName: search };
  }
  return {
    fullName: contact.fullName ?? '',
    contactType: contact.contactType ?? 'Person',
    inn: contact.inn ?? '',
    roles: contact.roles?.length ? contact.roles : ['Contact'],
    phonesText: toMultiline(contact.phones ?? [], contact.phone),
    emailsText: toMultiline(contact.emails ?? [], contact.email),
    position: contact.position ?? '',
    powerOfAttorney: contact.powerOfAttorney ?? '',
    notes: contact.notes ?? '',
    legalEntityId: contact.legalEntityId ? String(contact.legalEntityId) : '',
    parentContactId: contact.parentContactId ? String(contact.parentContactId) : '',
    syncToPhonebook: contact.syncToPhonebook,
    isActive: contact.isActive,
    responsibleUserId: contact.responsibleUserId ? String(contact.responsibleUserId) : '',
  };
}

export function ContactEditorModal(props: ContactEditorModalProps) {
  const identity = useRef({ contact: props.contact, revision: 0 });
  if (identity.current.contact !== props.contact) identity.current = { contact: props.contact, revision: identity.current.revision + 1 };
  const key = JSON.stringify([props.open, props.mode, props.ownerScope, props.editorOwner?.scope, props.allowSave, props.compactParticipant,
    props.canManageResponsible, props.canViewLegalEntities, identity.current.revision, captureAuthSessionIdentity()]);
  return <ContactEditorScreen key={key} {...props} />;
}

function ContactEditorScreen({
  open,
  mode,
  contact,
  initialSearch,
  onBeforeCreate,
  compactParticipant = false,
  legalEntities,
  responsibles,
  organizationContacts = [],
  canManageResponsible,
  ownerScope,
  editorOwner,
  allowSave = true,
  canViewLegalEntities = true,
  legalEntitiesLoading = false,
  legalEntitiesError = null,
  onRetryLegalEntities,
  responsiblesLoading = false,
  responsiblesError = null,
  onRetryResponsibles,
  onClose,
  onSaved,
}: ContactEditorModalProps) {
  const toast = useToast();
  const participantCreate = compactParticipant && mode === 'create-external';
  const postPending = useRef(false);
  const [posting, setPosting] = useState(false);
  const hintId = useId();
  const mutationOwner = useDocumentDeliveryOwner(JSON.stringify([open, ownerScope, editorOwner?.scope, mode, contact?.sourceType, contact?.sourceId, allowSave, canManageResponsible, canViewLegalEntities]));
  const captureCurrent = () => {
    const local = mutationOwner.capture(); const parent = editorOwner?.capture();
    if (!open || !allowSave || !local || (editorOwner && !parent)) return null;
    return { isCurrent: () => local.isCurrent() && (!parent || parent.isCurrent()) };
  };
  const handleClose = () => {
    if (postPending.current || !open || !mutationOwner.capture() || (editorOwner && !editorOwner.capture())) return;
    mutationOwner.invalidate();
    onClose();
  };

  const dialogRef = useRef<HTMLDivElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const onKeyDown = useModalFocusTrap(dialogRef, open, handleClose, nameRef);
  const requirementsSection = mode === 'edit-client' ? 'contacts-client' : 'contacts-external';
  const { isRequired } = useFormRequirements(requirementsSection, open, {
    ownerScope: JSON.stringify([ownerScope, mode, contact?.sourceType, contact?.sourceId, canManageResponsible]),
  });
  const [form, setForm] = useState<ContactFormState>(() =>
    initialContactForm(contact, mode === 'create-external' ? initialSearch : undefined));
  const [unassignedNumber, setUnassignedNumber] = useState(() =>
    mode === 'create-external' && !contact ? ambiguousContactNumber(initialSearch) : '');
  const currentDraft = useRef<ContactFormState | null>(form);
  useLayoutEffect(() => {
    currentDraft.current = form;
    return () => { currentDraft.current = null; };
  }, [form]);
  const saving = mutationOwner.busy;
  const [error, setError] = useState<string | null>(null);

  const title = useMemo(() => {
    if (mode === 'create-external') {
      return 'Новый контакт';
    }

    return mode === 'edit-client' ? 'Контакт клиента' : 'Контакт';
  }, [mode]);

  if (!open) {
    return null;
  }

  const phones = parseMultiline(form.phonesText);
  const emails = parseMultiline(form.emailsText);
  const legalRequired = isRequired('LegalEntityId');
  const responsibleRequired = isRequired('ResponsibleUserId');
  const legalDenied = participantCreate && legalRequired && !canViewLegalEntities;
  const responsibleDenied = participantCreate && responsibleRequired && !canManageResponsible;
  const showLegal = participantCreate
    ? legalRequired || (form.contactType === 'Person' && canViewLegalEntities)
    : form.contactType === 'Person';
  const showParent = mode !== 'edit-client' && form.contactType === 'Person'
    && (!participantCreate || (showLegal && organizationContacts.length > 0));
  const updateValues = (field: 'phonesText' | 'emailsText', value: string) => {
    if (saving || !captureCurrent()) return;
    setForm(previous => ({ ...previous, [field]: value }));
  };

  const placeNumber = (target: 'phone' | 'inn') => {
    if (!unassignedNumber || saving || !allowSave || !captureCurrent()) return;
    if (target === 'inn') {
      if (form.contactType !== 'Organization' || form.inn.trim()) return;
      setForm(previous => ({ ...previous, inn: unassignedNumber }));
    } else {
      if (form.phonesText.trim()) return;
      setForm(previous => ({ ...previous, phonesText: unassignedNumber }));
    }
    setUnassignedNumber('');
    nameRef.current?.focus();
  };

  const save = async () => {
    const owner = captureCurrent(); if (!owner || legalDenied || responsibleDenied) return;
    const message = !form.fullName.trim() ? 'Укажите ФИО контакта'
      : participantCreate && legalRequired && !form.legalEntityId ? 'Выберите юридическое лицо.'
      : participantCreate && responsibleRequired && !form.responsibleUserId ? 'Выберите ответственного.'
      : null;
    if (message) {
      setError(message);
      toast.error(message, 'Контакты');
      return;
    }

    const operation = mutationOwner.begin('save'); if (!operation) return;
    const current = () => owner.isCurrent() && operation.isCurrent();
    setError(null);

    try {
      let saved: ContactDirectoryItemDto;

      if (mode === 'edit-client' && contact) {
        const payload: UpdateClientContactRequestDto = {
          fullName: form.fullName.trim(),
          phone: phones[0] ?? null,
          email: emails[0] ?? null,
          phones,
          emails,
          position: form.position.trim() || null,
          powerOfAttorney: form.powerOfAttorney.trim() || null,
          notes: form.notes.trim() || null,
          legalEntityId: form.legalEntityId ? Number(form.legalEntityId) : null,
          syncToPhonebook: form.syncToPhonebook,
        };

        saved = await apiService.updateClientContact(contact.sourceId, payload);
      } else {
        const payload: UpsertExternalContactRequestDto = {
          fullName: form.fullName.trim(),
          contactType: form.contactType,
          inn: form.contactType === 'Organization' ? form.inn.trim() || null : null,
          roles: form.roles.length ? form.roles : ['Contact'],
          phone: phones[0] ?? null,
          email: emails[0] ?? null,
          phones,
          emails,
          position: form.position.trim() || null,
          powerOfAttorney: form.powerOfAttorney.trim() || null,
          notes: form.notes.trim() || null,
          legalEntityId: form.legalEntityId ? Number(form.legalEntityId) : null,
          parentContactId: form.contactType === 'Person' && form.parentContactId ? Number(form.parentContactId) : null,
          responsibleUserId: form.responsibleUserId ? Number(form.responsibleUserId) : null,
          isActive: form.isActive,
          syncToPhonebook: form.syncToPhonebook,
        };

        if (mode === 'create-external' && onBeforeCreate) {
          const allowed = await onBeforeCreate({ ...payload, roles: [...payload.roles], phones: [...phones], emails: [...emails] });
          if (allowed !== true || !current() || currentDraft.current !== form) return;
        }

        if (mode === 'edit-external' && contact) {
          saved = await apiService.updateExternalContact(contact.sourceId, payload);
        } else {
          if (participantCreate) {
            postPending.current = true;
            setPosting(true);
          }
          saved = await apiService.createExternalContact(payload);
          if (participantCreate && (saved?.sourceType !== 'external' || !Number.isSafeInteger(saved.sourceId)
            || saved.sourceId <= 0 || saved.isActive !== true || saved.auditIsDeleted || typeof saved.fullName !== 'string' || !saved.fullName.trim())) {
            throw new Error('Не удалось подтвердить новый контакт.');
          }
        }
      }

      if (!current()) return;
      onSaved(saved);
      if (!current()) return;
      toast.success('Контакт сохранён', 'Контакты');
      postPending.current = false;
      handleClose();
    } catch (nextError) {
      if (!current()) return;
      const status = nextError && typeof nextError === 'object' && 'status' in nextError ? nextError.status : null;
      const uncertain = postPending.current && !(typeof status === 'number' && status >= 400 && status < 500 && status !== 408);
      const message = uncertain
        ? 'Не удалось подтвердить новый контакт. Проверьте справочник перед повторным созданием.'
        : extractDisplayErrorMessage(nextError, 'Не удалось сохранить контакт');
      setError(message);
      toast.error(message, 'Контакты');
    } finally {
      postPending.current = false;
      if (participantCreate && currentDraft.current) setPosting(false);
      operation.finish();
    }
  };

  return (
    <div className="fixed inset-0 z-[120] flex items-center justify-center bg-slate-950/45 px-4 py-8">
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-label={title} onKeyDown={event => {
        if (participantCreate && event.key === 'Escape') {
          event.stopPropagation();
          // SystemSelect already handled Escape when closing its menu, including the portal.
          if (event.defaultPrevented) return;
        }
        onKeyDown(event);
      }} className="flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-2xl">
        <div className="flex items-start justify-between border-b border-slate-200 px-6 py-5">
          <div>
            <h3 className="text-2xl font-semibold text-slate-900">{title}</h3>
            <p className="mt-1 text-sm text-slate-500">
              {participantCreate ? 'После сохранения проверьте роль участника и нажмите «Добавить» в деле.' : 'Редактирование контактных данных и параметров синхронизации с телефонией.'}
            </p>
          </div>
          <button
            type="button"
            onClick={handleClose}
            disabled={posting}
            className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-slate-200 text-slate-500 transition hover:bg-slate-50 hover:text-slate-900 disabled:opacity-50"
            aria-label="Закрыть"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="min-h-0 overflow-y-auto px-6 py-6">
          <fieldset data-testid="contact-editor-fields" disabled={saving || !allowSave || !mutationOwner.capture()} className="m-0 min-w-0 border-0 p-0">
            {unassignedNumber && (
              <div className="mb-4 rounded-lg bg-blue-50 p-3 text-sm text-slate-700">
                <p>Число из поиска <strong>{unassignedNumber}</strong> может быть телефоном или ИНН.
                  {form.contactType !== 'Organization' && ' Для ИНН выберите тип «Организация».'}</p>
                <div className="flex flex-wrap gap-x-4">
                  {!form.phonesText.trim() && (
                    <button type="button" className="py-2 font-medium text-blue-800 underline" onClick={() => placeNumber('phone')}>
                      Вставить в телефон
                    </button>
                  )}
                  {form.contactType === 'Organization' && !form.inn.trim() && (
                    <button type="button" className="py-2 font-medium text-blue-800 underline" onClick={() => placeNumber('inn')}>
                      Вставить в ИНН
                    </button>
                  )}
                </div>
              </div>
            )}
            <div className="grid gap-5 md:grid-cols-2">
              {mode !== 'edit-client' ? (
                <label className="block">
                  <span className="text-sm font-medium text-slate-700">Тип контакта</span>
                  <SystemSelect
                    value={form.contactType}
                    disabled={saving || !allowSave}
                    onChange={(event) => { if (saving || !captureCurrent()) return; setForm((prev) => ({
                      ...prev,
                      contactType: event.target.value as ContactType,
                      parentContactId: event.target.value === 'Organization' ? '' : prev.parentContactId,
                      syncToPhonebook: event.target.value === 'Organization' ? false : prev.syncToPhonebook,
                    })); }}
                    className="mt-1 w-full rounded-xl border border-slate-300 px-4 py-2.5 text-sm"
                  >
                    <option value="Person">Физическое лицо</option>
                    <option value="Organization">Организация</option>
                  </SystemSelect>
                </label>
              ) : null}

              <label className="block">
                <span className="text-sm font-medium text-slate-700">
                  {form.contactType === 'Organization' ? 'Название организации' : 'ФИО'}
                  {requiredMark(isRequired('FullName'))}
                </span>
                <input
                  type="text"
                  ref={nameRef}
                  value={form.fullName}
                  onChange={(event) => setForm((prev) => ({ ...prev, fullName: event.target.value }))}
                  className="mt-1 w-full rounded-xl border border-slate-300 px-4 py-2.5 text-sm outline-none transition focus:border-blue-400 focus:ring-4 focus:ring-blue-100"
                  placeholder={form.contactType === 'Organization' ? 'Например: ООО «Ромашка»' : 'Например: Иванов Иван Иванович'}
                />
              </label>

              {mode !== 'edit-client' && form.contactType === 'Organization' ? (
                <label className="block">
                  <span className="text-sm font-medium text-slate-700">ИНН</span>
                  <input
                    type="text"
                    value={form.inn}
                    onChange={(event) => setForm((prev) => ({ ...prev, inn: event.target.value }))}
                    className="mt-1 w-full rounded-xl border border-slate-300 px-4 py-2.5 text-sm"
                    placeholder="10 или 12 цифр"
                  />
                </label>
              ) : null}

              {showLegal ? <label className={participantCreate && !showParent && form.contactType === 'Person' ? 'block md:col-span-2' : 'block'}>
                <span className="text-sm font-medium text-slate-700">
                  Организация
                  {requiredMark(legalRequired)}
                </span>
                <SystemSelect
                  value={form.legalEntityId}
                  aria-label="Организация"
                  aria-describedby={`${hintId}-entity`}
                  data-testid="contact-legal-entity-select"
                  disabled={saving || !allowSave || !canViewLegalEntities || legalEntitiesLoading || Boolean(legalEntitiesError)}
                  onChange={(event) => {
                    if (saving || !canViewLegalEntities || legalEntitiesLoading || legalEntitiesError || !captureCurrent()) return;
                    const value = event.target.value;
                    if (value && !legalEntities.some(item => String(item.id) === value)) return;
                    setForm(prev => ({ ...prev, legalEntityId: value }));
                  }}
                  className="mt-1 w-full rounded-xl border border-slate-300 px-4 py-2.5 text-sm outline-none transition focus:border-blue-400 focus:ring-4 focus:ring-blue-100"
                >
                  <option value="">{participantCreate && legalRequired ? 'Выберите юридическое лицо' : 'Без привязки'}</option>
                  {form.legalEntityId && !legalEntities.some(item => String(item.id) === form.legalEntityId) ? <option value={form.legalEntityId}>Связанная организация</option> : null}
                  {legalEntities.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.shortName}
                    </option>
                  ))}
                </SystemSelect>
                <span id={`${hintId}-entity`} className="mt-1 block text-xs text-slate-600">Связь с карточкой юридического лица в CRM.</span>
                {legalDenied ? <span role="alert" className="mt-1 block text-xs text-rose-700">Для создания контакта обязательно выбрать юридическое лицо. У вас нет доступа к справочнику юридических лиц.</span>
                  : legalEntitiesError ? <span role="alert" className="mt-1 block text-xs text-rose-700">{extractDisplayErrorMessage(new Error(legalEntitiesError), 'Не удалось загрузить организации.')} {onRetryLegalEntities ? <button type="button" onClick={onRetryLegalEntities} className="underline">Повторить загрузку организаций</button> : null}</span> : null}
              </label> : null}

              {showParent ? (
                <label className="block">
                  <span className="text-sm font-medium text-slate-700">Организация из быстрых контактов</span>
                  <SystemSelect
                    value={form.parentContactId}
                    aria-label="Организация из быстрых контактов"
                    aria-describedby={`${hintId}-parent`}
                    disabled={saving || !allowSave}
                    onChange={(event) => {
                      if (saving || !captureCurrent()) return;
                      const value = event.target.value;
                      if (value && !organizationContacts.some(item => String(item.sourceId) === value)) return;
                      setForm(prev => ({ ...prev, parentContactId: value }));
                    }}
                    className="mt-1 w-full rounded-xl border border-slate-300 px-4 py-2.5 text-sm"
                  >
                    <option value="">Без привязки</option>
                    {organizationContacts.filter((item) => item.sourceType === 'external' && item.sourceId !== contact?.sourceId).map((item) => (
                      <option key={item.sourceId} value={item.sourceId}>{item.fullName}</option>
                    ))}
                  </SystemSelect>
                  <span id={`${hintId}-parent`} className="mt-1 block text-xs text-slate-600">Связь с организацией из справочника контактов.</span>
                </label>
              ) : null}

              <ContactValueRows kind="phone" value={form.phonesText} required={isRequired('Phones')}
                onChange={value => updateValues('phonesText', value)} />
              <ContactValueRows kind="email" value={form.emailsText} required={isRequired('Emails')}
                onChange={value => updateValues('emailsText', value)} />

              <label className="block">
                <span className="text-sm font-medium text-slate-700">
                  Должность
                  {requiredMark(isRequired('Position'))}
                </span>
                <input
                  type="text"
                  value={form.position}
                  onChange={(event) => setForm((prev) => ({ ...prev, position: event.target.value }))}
                  className="mt-1 w-full rounded-xl border border-slate-300 px-4 py-2.5 text-sm outline-none transition focus:border-blue-400 focus:ring-4 focus:ring-blue-100"
                  placeholder="Например: директор"
                />
              </label>

              <label className="block">
                <span className="text-sm font-medium text-slate-700">
                  Доверенность
                  {requiredMark(isRequired('PowerOfAttorney'))}
                </span>
                <input
                  type="text"
                  value={form.powerOfAttorney}
                  aria-label="Доверенность"
                  aria-describedby={`${hintId}-authority`}
                  onChange={(event) => setForm((prev) => ({ ...prev, powerOfAttorney: event.target.value }))}
                  className="mt-1 w-full rounded-xl border border-slate-300 px-4 py-2.5 text-sm outline-none transition focus:border-blue-400 focus:ring-4 focus:ring-blue-100"
                  placeholder="Сведения о доверенности"
                />
                <span id={`${hintId}-authority`} className="mt-1 block text-xs text-slate-600">Сведения о полномочиях представителя. Запись сама по себе не даёт прав в CRM.</span>
              </label>

              {responsibleDenied ? (
                <p role="alert" className="text-sm text-rose-700">Для создания контакта обязательно выбрать ответственного. У вас нет права назначать ответственного.</p>
              ) : mode !== 'edit-client' && canManageResponsible ? (
                <label className="block">
                  <span className="text-sm font-medium text-slate-700">
                    Ответственный
                    {requiredMark(responsibleRequired)}
                  </span>
                  <SystemSelect
                    value={form.responsibleUserId}
                    data-testid="contact-responsible-select"
                    disabled={saving || !allowSave || responsiblesLoading || Boolean(responsiblesError)}
                    onChange={(event) => {
                      if (saving || responsiblesLoading || responsiblesError || !captureCurrent()) return;
                      const value = event.target.value;
                      if (value && !responsibles.some(item => String(item.id) === value)) return;
                      setForm(prev => ({ ...prev, responsibleUserId: value }));
                    }}
                    className="mt-1 w-full rounded-xl border border-slate-300 px-4 py-2.5 text-sm outline-none transition focus:border-blue-400 focus:ring-4 focus:ring-blue-100"
                  >
                    <option value="">{participantCreate && responsibleRequired ? 'Выберите ответственного' : 'Текущий пользователь'}</option>
                    {form.responsibleUserId && !responsibles.some(item => String(item.id) === form.responsibleUserId) ? <option value={form.responsibleUserId}>Назначенный ответственный</option> : null}
                    {responsibles.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.fullName}
                      </option>
                    ))}
                  </SystemSelect>
                  {responsiblesError ? <span role="alert" className="mt-1 block text-xs text-rose-700">{extractDisplayErrorMessage(new Error(responsiblesError), 'Не удалось загрузить ответственных.')} {onRetryResponsibles ? <button type="button" onClick={onRetryResponsibles} className="underline">Повторить загрузку ответственных</button> : null}</span> : null}
                </label>
              ) : (
                <div className="hidden md:block" />
              )}

              <label className="block md:col-span-2">
                <span className="text-sm font-medium text-slate-700">Комментарий</span>
                <textarea
                  value={form.notes}
                  onChange={(event) => setForm((prev) => ({ ...prev, notes: event.target.value }))}
                  rows={3}
                  className="mt-1 w-full rounded-xl border border-slate-300 px-4 py-2.5 text-sm outline-none transition focus:border-blue-400 focus:ring-4 focus:ring-blue-100"
                  placeholder="Дополнительные примечания по контакту"
                />
              </label>
            </div>

            {mode !== 'edit-client' ? (
              <div className="mt-5">
                <div className="text-sm font-medium text-slate-700">Роли контакта</div>
                <div className="mt-2 flex flex-wrap gap-2">
                  {([
                    ['Contact', 'Контакт'],
                    ['Client', 'Клиент'],
                    ['Supplier', 'Поставщик'],
                    ['Agent', 'Агент'],
                  ] as Array<[ContactRole, string]>).map(([role, label]) => (
                    <label key={role} className="flex items-center gap-2 rounded-xl border border-slate-200 px-3 py-2 text-sm">
                      <SystemCheckbox
                        checked={form.roles.includes(role)}
                        onChange={(event) => setForm((prev) => ({
                          ...prev,
                          roles: event.target.checked
                            ? Array.from(new Set([...prev.roles, role]))
                            : prev.roles.filter((item) => item !== role),
                        }))}
                      />
                      {label}
                    </label>
                  ))}
                </div>
              </div>
            ) : null}

            <div className="mt-6 grid gap-3 md:grid-cols-2">
              {mode !== 'edit-client' ? (
                <label className="flex items-center gap-3 rounded-2xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm font-medium text-slate-700">
                  <SystemCheckbox
                    type="checkbox"
                    checked={form.isActive}
                    onChange={(event) => setForm((prev) => ({ ...prev, isActive: event.target.checked }))}
                    className="h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                  />
                  Активный контакт
                </label>
              ) : null}

              {form.contactType === 'Person' ? <label className="flex items-center gap-3 rounded-2xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm font-medium text-slate-700">
                <SystemCheckbox
                  type="checkbox"
                  checked={form.syncToPhonebook}
                  onChange={(event) => setForm((prev) => ({ ...prev, syncToPhonebook: event.target.checked }))}
                  className="h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                />
                Участвует в синхронизации Yealink
              </label> : null}
            </div>

            {contact ? (
              <div className="mt-5">
                <ObjectAuditLauncher
                  objectType={contact.sourceType === 'client' ? 'client' : 'contact'}
                  objectId={contact.sourceId}
                  createdAt={contact.createdAt}
                  createdByUserName={contact.auditCreatedByUserName}
                  updatedAt={contact.auditUpdatedAt}
                  updatedByUserName={contact.auditUpdatedByUserName}
                  isDeleted={contact.auditIsDeleted}
                  deletedAt={contact.auditDeletedAt}
                  deletedByUserName={contact.auditDeletedByUserName}
                  triggerTitle="Аудит контакта"
                  triggerDescription="Паспорт контакта и история изменений открываются в отдельном окне."
                  title="История контакта"
                />
              </div>
            ) : null}

            {error ? (
              <div role="alert" className="mt-5 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
                {error}
              </div>
            ) : null}
          </fieldset>
        </div>

        <div className="flex items-center justify-end gap-3 border-t border-slate-200 px-6 py-4">
          <button
            type="button"
            onClick={handleClose}
            disabled={posting}
            className="rounded-xl border border-slate-300 px-4 py-2.5 text-sm font-medium text-slate-700 transition hover:bg-slate-50 disabled:opacity-50"
          >
            Отмена
          </button>
          <button
            type="button"
            onClick={save}
            disabled={saving || !allowSave || legalDenied || responsibleDenied}
            className="inline-flex items-center gap-2 rounded-xl bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
            Сохранить
          </button>
        </div>
      </div>
    </div>
  );
}
