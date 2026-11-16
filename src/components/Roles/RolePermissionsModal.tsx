import { SystemCheckbox } from '../ui/SystemCheckbox';
import { SystemSelect } from '../ui/SystemSelect';
import { useEffect, useId, useMemo, useState } from 'react';
import {
  BarChart3,
  Banknote,
  Briefcase,
  ClipboardList,
  Building2,
  Calculator,
  CalendarDays,
  Cloud,
  FileCheck2,
  FileSignature,
  ListTodo,
  Lock,
  Mail,
  RotateCcw,
  Search,
  Settings,
  Shield,
  ShieldCheck,
  StickyNote,
  Unlock,
  Users,
  WalletCards,
  X,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { Role } from './types';
import {
  getRolePermissions,
  getRolePermissionsVersion,
  hasConfirmedRolePermissions,
  refreshRolePermissions,
  refreshRolePermissionsAfterSignal,
  resetRolePermissions,
  setRolePermissions,
  subscribeOnPermissionsChange,
} from '../../services/permissionsService';
import { ApiHttpFailure, apiService, type NavigationSettingsDto, type RoleCalendarVisibleUserOptionDto } from '../../services/api';
import { navigationEntriesLosingAccess, navigationGroupLayoutKey, navigationGroupsLosingEntries, navigationGroupSections, revokeNavigationGroup } from './navigationGroupPermissions';
import {
  MENU_PERMISSION_KEYS,
  MENU_SECTION_KEYS,
  type DataVisibilityScope,
  type MenuPermissionKey,
  type MenuSectionKey,
  type RolePermissions,
} from '../../types/permissions';
import { useAsyncOperationOwner } from '../../hooks/useAsyncOperationOwner';
import { useUserTimeZone } from '../../hooks/useUserTimeZone';
import { getObjectAuditActorLabel } from '../../utils/objectAudit';
import { formatDateTimeInTimeZone } from '../../utils/timeZoneDate';
import { USER_NOTIFICATIONS_EVENT, type UserNotificationsChangedDetail } from '../../utils/userNotifications';

type PermissionsDraft = {
  baseline: RolePermissions;
  latest: RolePermissions;
  edited: RolePermissions;
};

function newPermissionsDraft(permissions: RolePermissions): PermissionsDraft {
  return { baseline: permissions, latest: permissions, edited: permissions };
}

function permissionsKey(permissions: RolePermissions): string {
  return JSON.stringify({
    ...permissions,
    calendar: { ...permissions.calendar, visibleUserIds: [...(permissions.calendar.visibleUserIds ?? [])].sort((a, b) => a - b) },
  });
}

function receiveRolePermissions(draft: PermissionsDraft, latest: RolePermissions): PermissionsDraft {
  const latestKey = permissionsKey(latest);
  const editedKey = permissionsKey(draft.edited);
  if (latestKey === editedKey || editedKey === permissionsKey(draft.baseline)) return newPermissionsDraft(latest);
  return { ...draft, latest };
}

interface RolePermissionsModalProps {
  role: Role;
  canEdit: boolean;
  onClose: () => void;
  onSaved?: () => void;
}

type SectionConfig = {
  key: MenuSectionKey;
  title: string;
  description: string;
  icon: LucideIcon;
};

type PermissionMeta = {
  key: MenuPermissionKey;
  label: string;
  description: string;
};

type GroupKey = 'core' | 'crm' | 'finance' | 'administration';

type GroupConfig = {
  key: GroupKey;
  title: string;
  description: string;
  sections: MenuSectionKey[];
};

const SECTION_CONFIG: Record<MenuSectionKey, SectionConfig> = {
  companyProfile: {
    key: 'companyProfile',
    title: 'Профиль компании',
    description: 'Просмотр и редактирование реквизитов только компаний, назначенных сотруднику в его профиле. Права на счета и акты задаются отдельно.',
    icon: Building2,
  },
  calendar: {
    key: 'calendar',
    title: 'Календарь',
    description: 'Права на работу с календарём, событиями и аналитикой.',
    icon: CalendarDays,
  },
  reports: {
    key: 'reports',
    title: 'Отчёты',
    description: 'Доступ к отчётам, обзорам и аналитическим данным.',
    icon: BarChart3,
  },
  tasks: {
    key: 'tasks',
    title: 'Журнал задач',
    description: 'Постановка задач, контроль сроков, исполнителей и результатов.',
    icon: ListTodo,
  },
  notes: {
    key: 'notes',
    title: 'Заметки',
    description: 'Доступ к рабочим доскам с быстрыми заметками и напоминаниями сотрудников.',
    icon: StickyNote,
  },
  calculator: {
    key: 'calculator',
    title: 'Калькулятор',
    description: 'Работа с калькулятором и расчётными сценариями.',
    icon: Calculator,
  },
  legalEntities: {
    key: 'legalEntities',
    title: 'Юридические лица',
    description: 'Просмотр и управление карточками юридических лиц.',
    icon: Building2,
  },
  clients: {
    key: 'clients',
    title: 'Клиенты',
    description: 'Доступ к списку клиентов, карточкам и связанным данным.',
    icon: Users,
  },
  cases: {
    key: 'cases',
    title: 'Дела',
    description: 'Доступ к реестру дел, карточкам дел и юридическому рабочему контуру.',
    icon: Briefcase,
  },
  requests: {
    key: 'requests',
    title: 'Заявки',
    description: 'Воронка заявок до оплаты. По умолчанию закрыто всем ролям, юристы заявок не видят.',
    icon: ClipboardList,
  },
  accounts: {
    key: 'accounts',
    title: 'Счета',
    description: 'Работа со счетами, реестром и связанными операциями.',
    icon: WalletCards,
  },
  acts: {
    key: 'acts',
    title: 'Акты',
    description: 'Создание и сопровождение актов оказанных услуг.',
    icon: FileCheck2,
  },
  payments: {
    key: 'payments',
    title: 'Платежи',
    description: 'Журналы платежей, денежные операции и банковские выписки. Доступ к счетам и актам настраивается в их разделах.',
    icon: Banknote,
  },
  contracts: {
    key: 'contracts',
    title: 'Договоры',
    description: 'Работа с договорами, связями и карточками документов.',
    icon: FileSignature,
  },
  dictionaries: {
    key: 'dictionaries',
    title: 'Справочники',
    description: 'Настройка и поддержка справочников системы.',
    icon: Settings,
  },
  notifications: {
    key: 'notifications',
    title: 'Уведомления',
    description: 'Настройка отправителей, шаблонов и журнала доставки уведомлений.',
    icon: Mail,
  },
  roles: {
    key: 'roles',
    title: 'Роли и правила',
    description: 'Доступ к списку ролей и настройке правил доступа.',
    icon: Shield,
  },
  audit: {
    key: 'audit',
    title: 'Аудит объектов',
    description: 'Просмотр удалённых объектов и восстановление записей.',
    icon: ShieldCheck,
  },
  integrations: {
    key: 'integrations',
    title: 'Интеграции',
    description: 'Просмотр и изменение серверных ключей внешних сервисов.',
    icon: Settings,
  },
  yandexDisk: {
    key: 'yandexDisk',
    title: 'Я.Диск',
    description: 'Доступ к подключению Яндекс.Диска и операциям с файлами в облачном хранилище.',
    icon: Cloud,
  },
  s3Storage: {
    key: 's3Storage',
    title: 'S3-хранилища',
    description: 'Подключение S3-совместимых хранилищ, проверка доступа и подготовка резервных копий.',
    icon: Cloud,
  },
};

const NAVIGATION_ITEM_TITLES: Record<string, string> = {
  accountingOverview: 'Обзор бухгалтерии', installments: 'Рассрочка', money: 'Деньги',
  contacts: 'Контакты', courtCases: 'Судебные дела', settings: 'Настройки',
};

function navigationItemTitle(id: string, labels?: Record<string, string>) {
  return labels?.[id]?.trim()
    || (Object.hasOwn(NAVIGATION_ITEM_TITLES, id) ? NAVIGATION_ITEM_TITLES[id] : SECTION_CONFIG[id as MenuSectionKey]?.title)
    || id;
}

const GROUPS: GroupConfig[] = [
  {
    key: 'core',
    title: 'Основные разделы',
    description: 'Базовые рабочие модули и аналитика.',
    sections: ['calendar', 'tasks', 'notes', 'reports', 'calculator'],
  },
  {
    key: 'crm',
    title: 'Клиенты и документы',
    description: 'Карточки клиентов, юрлица, договоры и справочники.',
    sections: ['legalEntities', 'clients', 'cases', 'requests', 'contracts', 'dictionaries'],
  },
  {
    key: 'finance',
    title: 'Финансовый контур',
    description: 'Счета, акты и платёжные операции.',
    sections: ['accounts', 'acts', 'payments'],
  },
  {
    key: 'administration',
    title: 'Администрирование прав',
    description: 'Просмотр ролей, уведомлений и делегирование управления правилами.',
    sections: ['companyProfile', 'notifications', 'roles', 'audit', 'integrations', 'yandexDisk', 's3Storage'],
  },
];

const DATA_SCOPE_SECTIONS = new Set<MenuSectionKey>([
  'calendar',
  'tasks',
  'legalEntities',
  'clients',
  'cases',
  'requests',
  'accounts',
  'acts',
  'payments',
  'contracts',
]);

const DATA_SCOPE_OPTIONS: Array<{ value: DataVisibilityScope; label: string; description: string }> = [
  {
    value: 'own',
    label: 'Только ответственный',
    description: 'Пользователь видит записи, где он указан ответственным или участником документа.',
  },
  {
    value: 'department',
    label: 'Ответственный и отдел',
    description: 'Пользователь видит свои записи и записи ответственных из своего отдела.',
  },
  {
    value: 'all',
    label: 'Все записи',
    description: 'Раздел открыт без ограничения по ответственному.',
  },
];

const CALENDAR_SCOPE_OPTIONS: Array<{ value: DataVisibilityScope; label: string; description: string }> = [
  {
    value: 'own',
    label: 'Только свой календарь',
    description: 'Пользователь видит календарь задач только по себе.',
  },
  {
    value: 'department',
    label: 'Календари отдела',
    description: 'Пользователь видит свои календарные задачи и задачи сотрудников своего отдела.',
  },
  {
    value: 'specific',
    label: 'Конкретные сотрудники',
    description: 'Пользователь видит свой календарь и календарные задачи только выбранных сотрудников.',
  },
  {
    value: 'all',
    label: 'Календари всех сотрудников',
    description: 'Пользователь может контролировать календарные задачи всех сотрудников.',
  },
];

function getDataScopeOptions(sectionKey: MenuSectionKey) {
  return sectionKey === 'calendar' ? CALENDAR_SCOPE_OPTIONS : DATA_SCOPE_OPTIONS;
}

const DEFAULT_PERMISSION_META: PermissionMeta[] = [
  {
    key: 'canView',
    label: 'Просмотр',
    description: 'Открывать раздел и просматривать данные.',
  },
  {
    key: 'canCreate',
    label: 'Создание',
    description: 'Создавать новые записи и документы.',
  },
  {
    key: 'canEdit',
    label: 'Редактирование',
    description: 'Изменять существующие записи и настройки раздела.',
  },
  {
    key: 'canDelete',
    label: 'Удаление',
    description: 'Удалять записи и очищать данные в разделе.',
  },
  {
    key: 'canExport',
    label: 'Экспорт',
    description: 'Выгружать данные и использовать экспортные действия.',
  },
];

const TASK_OTHER_PERMISSION_META: Array<{
  key: 'canEditOthers' | 'canCompleteOthers' | 'canDeleteOthers';
  label: string;
  description: string;
}> = [
  {
    key: 'canEditOthers',
    label: 'Редактирование чужих задач',
    description: 'Изменять поля задач, в которых пользователь не является постановщиком или исполнителем.',
  },
  {
    key: 'canCompleteOthers',
    label: 'Завершение чужих задач',
    description: 'Завершать чужие задачи или отправлять их на обязательное согласование.',
  },
  {
    key: 'canDeleteOthers',
    label: 'Удаление чужих задач',
    description: 'Удалять задачи, в которых пользователь не является постановщиком или исполнителем.',
  },
];

const STORAGE_PERMISSION_META: PermissionMeta[] = [
  {
    key: 'canView',
    label: 'Просмотр',
    description: 'Открывать раздел в настройках, видеть подключения, файлы, папки и журналы операций.',
  },
  {
    key: 'canCreate',
    label: 'Создание, загрузка и копирование',
    description: 'Добавлять подключения, создавать папки, загружать файлы и создавать копии объектов.',
  },
  {
    key: 'canEdit',
    label: 'Редактирование и перемещение',
    description: 'Менять настройки подключений, редактировать текстовые файлы и перемещать объекты.',
  },
  {
    key: 'canDelete',
    label: 'Удаление',
    description: 'Удалять подключения, файлы и папки в хранилище.',
  },
  {
    key: 'canExport',
    label: 'Скачивание',
    description: 'Скачивать файлы и использовать действия выгрузки из хранилища.',
  },
];

const ROLES_PERMISSION_META: PermissionMeta[] = [
  {
    key: 'canView',
    label: 'Просмотр ролей',
    description: 'Открывать список ролей и смотреть состав правил.',
  },
  {
    key: 'canCreate',
    label: 'Создание и копирование',
    description: 'Создавать новые роли и копировать существующие.',
  },
  {
    key: 'canEdit',
    label: 'Настройка правил',
    description: 'Менять имя роли, описание и её правила доступа.',
  },
  {
    key: 'canDelete',
    label: 'Удаление ролей',
    description: 'Удалять пользовательские роли, если они никому не назначены.',
  },
];

const AUDIT_PERMISSION_META: PermissionMeta[] = [
  {
    key: 'canView',
    label: 'Просмотр корзины',
    description: 'Открывать удалённые объекты и читать аудит по ним.',
  },
  {
    key: 'canEdit',
    label: 'Восстановление',
    description: 'Возвращать удалённые объекты в рабочие списки.',
  },
];

const NOTIFICATION_PERMISSION_META: PermissionMeta[] = [
  {
    key: 'canView',
    label: 'Просмотр настроек',
    description: 'Открывать отправителей, шаблоны и журнал доставки уведомлений.',
  },
  {
    key: 'canEdit',
    label: 'Настройка уведомлений',
    description: 'Менять отправителей, шаблоны писем и выполнять повторные отправки.',
  },
];

function getSectionPermissionMeta(sectionKey: MenuSectionKey): PermissionMeta[] {
  switch (sectionKey) {
    case 'companyProfile':
      return DEFAULT_PERMISSION_META.filter(({ key }) => key === 'canView' || key === 'canEdit');
    case 'roles':
      return ROLES_PERMISSION_META;
    case 'audit':
      return AUDIT_PERMISSION_META;
    case 'notifications':
    case 'integrations':
      return NOTIFICATION_PERMISSION_META;
    case 'yandexDisk':
    case 's3Storage':
      return STORAGE_PERMISSION_META;
    default:
      return DEFAULT_PERMISSION_META;
  }
}

type PermissionToggleProps = {
  label: string;
  description: string;
  checked: boolean;
  onChange: () => void;
  disabled: boolean;
};

function PermissionToggle({
  label,
  description,
  checked,
  onChange,
  disabled,
}: PermissionToggleProps) {
  return (
    <label
      className={`flex min-h-[108px] items-start gap-4 rounded-2xl border px-4 py-4 transition-colors ${
        checked
          ? 'border-blue-200 bg-blue-50/60'
          : 'border-slate-200 bg-white'
      } ${
        disabled
          ? 'cursor-not-allowed opacity-60'
          : 'cursor-pointer hover:border-slate-300 hover:bg-slate-50'
      }`}
    >
      <SystemCheckbox
        type="checkbox"
        className="mt-1 h-4 w-4 shrink-0 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
        checked={checked}
        onChange={onChange}
        disabled={disabled}
      />
      <div className="min-w-0">
        <div className="text-base font-semibold text-slate-900">{label}</div>
        <div className="mt-2 text-sm leading-6 text-slate-500">{description}</div>
      </div>
    </label>
  );
}

function formatDateTime(value?: string | null, timeZoneId?: string | null) {
  if (!value) return '—';

  return formatDateTimeInTimeZone(value, timeZoneId) || value;
}

function formatAuditUserName(value?: string | null) {
  return value?.trim() ? getObjectAuditActorLabel(value) : 'После создания права не менялись';
}

function getOpenedSectionsCount(permissions: RolePermissions, sections: MenuSectionKey[]) {
  return sections.filter((sectionKey) => permissions[sectionKey].canView).length;
}

function getEnabledPermissionCount(sectionKey: MenuSectionKey, permissions: RolePermissions) {
  const section = permissions[sectionKey];

  if (sectionKey === 'audit' || sectionKey === 'notifications' || sectionKey === 'integrations' || sectionKey === 'companyProfile') {
    let count = 0;
    if (section.canView) {
      count += 1;
    }
    if (section.canEdit) {
      count += 1;
    }
    return count;
  }

  let count = MENU_PERMISSION_KEYS.filter((permissionKey) => section[permissionKey]).length;

  if (sectionKey === 'tasks') {
    count += TASK_OTHER_PERMISSION_META.filter((permission) => permissions.tasks[permission.key]).length;
  }

  if ((sectionKey === 'calendar' || sectionKey === 'requests') && permissions[sectionKey].canViewAnalytics) {
    count += 1;
  }

  return count;
}

function getTotalPermissionCount(sectionKey: MenuSectionKey) {
  if (sectionKey === 'calendar' || sectionKey === 'requests') {
    return MENU_PERMISSION_KEYS.length + 1;
  }

  if (sectionKey === 'tasks') {
    return MENU_PERMISSION_KEYS.length + TASK_OTHER_PERMISSION_META.length;
  }

  if (sectionKey === 'audit') {
    return AUDIT_PERMISSION_META.length;
  }

  if (sectionKey === 'notifications' || sectionKey === 'integrations' || sectionKey === 'companyProfile') {
    return NOTIFICATION_PERMISSION_META.length;
  }

  return MENU_PERMISSION_KEYS.length;
}

function hasDataScope(sectionKey: MenuSectionKey) {
  return DATA_SCOPE_SECTIONS.has(sectionKey);
}

function normalizeDataScope(sectionKey: MenuSectionKey, value?: DataVisibilityScope | null): DataVisibilityScope {
  if (sectionKey === 'calendar' && value === 'specific') {
    return 'specific';
  }

  return value === 'department' || value === 'all' ? value : 'own';
}

function describePermissionChanges(
  sectionKey: MenuSectionKey,
  baseline: RolePermissions,
  current: RolePermissions,
  calendarUserNames: ReadonlyMap<number, string>,
): string[] {
  const before = baseline[sectionKey];
  const after = current[sectionKey];
  const meta = getSectionPermissionMeta(sectionKey);
  const changes: string[] = [];
  const describeToggle = (label: string, enabled: boolean) => `${label} (${enabled ? 'разрешено' : 'запрещено'})`;

  for (const { key, label } of DEFAULT_PERMISSION_META) {
    if (before[key] !== after[key]) {
      changes.push(describeToggle(meta.find(permission => permission.key === key)?.label ?? label, after[key]));
    }
  }
  const scope = normalizeDataScope(sectionKey, after.viewScope);
  if (normalizeDataScope(sectionKey, before.viewScope) !== scope) {
    const scopeLabel = getDataScopeOptions(sectionKey).find(option => option.value === scope)?.label;
    changes.push(`Область видимости (${scopeLabel ?? scope})`);
  }
  if (sectionKey === 'tasks') {
    for (const { key, label } of TASK_OTHER_PERMISSION_META) {
      if (baseline.tasks[key] !== current.tasks[key]) {
        changes.push(describeToggle(label, current.tasks[key]));
      }
    }
  }
  if (sectionKey === 'calendar' || sectionKey === 'requests') {
    const analytics = current[sectionKey].canViewAnalytics === true;
    if ((baseline[sectionKey].canViewAnalytics === true) !== analytics) {
      changes.push(describeToggle(sectionKey === 'calendar' ? 'Аналитика календаря' : 'Аналитика заявок', analytics));
    }
  }
  if (sectionKey === 'calendar') {
    const previousIds = new Set(baseline.calendar.visibleUserIds ?? []);
    const currentIds = new Set(current.calendar.visibleUserIds ?? []);
    const nameOf = (id: number) => calendarUserNames.get(id) || `сотрудник №${id}`;
    const added = [...currentIds].filter(id => !previousIds.has(id)).map(nameOf);
    const removed = [...previousIds].filter(id => !currentIds.has(id)).map(nameOf);
    if (added.length) changes.push(`Добавлены календари (${added.join(', ')})`);
    if (removed.length) changes.push(`Убраны календари (${removed.join(', ')})`);
  }
  return changes;
}

function PermissionConflictDetails({
  draft,
  calendarUsers,
}: {
  draft: PermissionsDraft;
  calendarUsers: RoleCalendarVisibleUserOptionDto[];
}) {
  const calendarUserNames = new Map(calendarUsers.map(user => [user.id, user.name]));
  const sections = MENU_SECTION_KEYS.map(key => ({
    key,
    savedChanges: describePermissionChanges(key, draft.baseline, draft.latest, calendarUserNames),
    draftChanges: describePermissionChanges(key, draft.baseline, draft.edited, calendarUserNames),
  })).filter(({ savedChanges, draftChanges }) => savedChanges.length || draftChanges.length);

  if (!sections.length) return null;
  return (
    <details open>
      <summary className="cursor-pointer font-semibold">Что изменилось по разделам</summary>
      <div className="mt-2 overflow-x-auto">
        <table className="w-full border-collapse text-left text-sm">
          <thead>
            <tr>
              <th scope="col" className="px-2 py-1">Раздел</th>
              <th scope="col" className="px-2 py-1">Сохранено в другой сессии</th>
              <th scope="col" className="px-2 py-1">Ваш черновик</th>
            </tr>
          </thead>
          <tbody>
            {sections.map(({ key, savedChanges, draftChanges }) => (
              <tr key={key} className="border-t border-amber-200 align-top">
                <th scope="row" className="px-2 py-1">{SECTION_CONFIG[key].title}</th>
                {[savedChanges, draftChanges].map((changes, index) => (
                  <td key={index} className="px-2 py-1">
                    {changes.length ? <ul>{changes.map(change => <li key={change}>{change}</li>)}</ul> : 'Без изменений'}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

export function RolePermissionsModal({
  role,
  canEdit,
  onClose,
  onSaved,
}: RolePermissionsModalProps) {
  const timeZoneId = useUserTimeZone();
  const isProtectedRole = Boolean(role.isSystemRole);
  const isReadOnly = isProtectedRole || !canEdit;
  const operationOwner = useAsyncOperationOwner(`${role.id}:${isReadOnly}`);

  const [permissionDraft, setPermissionDraft] = useState(() => newPermissionsDraft(getRolePermissions(role.id)));
  const permissions = permissionDraft.edited;
  const [permissionsConfirmed, setPermissionsConfirmed] = useState(() => hasConfirmedRolePermissions(role.id));
  const [checkingPermissions, setCheckingPermissions] = useState(false);
  const serverPermissionsChanged = permissionsKey(permissionDraft.latest) !== permissionsKey(permissionDraft.baseline);
  const setPermissionsState = (update: (previous: RolePermissions) => RolePermissions) => {
    setPermissionDraft(previous => ({ ...previous, edited: update(previous.edited) }));
  };
  const [saving, setSaving] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [checkingNavigationGroup, setCheckingNavigationGroup] = useState(false);
  const [navigationGroupMessage, setNavigationGroupMessage] = useState<string | null>(null);

  useEffect(() => {
    setSaving(false);
    setResetting(false);
    setCheckingNavigationGroup(false);
    setNavigationGroupMessage(null);
  }, [role.id, isReadOnly]);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [activeGroup, setActiveGroup] = useState<GroupKey>('core');
  const sectionHeadingPrefix = useId();
  const [sectionToFocus, setSectionToFocus] = useState<MenuSectionKey | null>(null);
  const [calendarUsers, setCalendarUsers] = useState<RoleCalendarVisibleUserOptionDto[]>([]);
  const [calendarUsersLoading, setCalendarUsersLoading] = useState(false);
  const [calendarUserSearch, setCalendarUserSearch] = useState('');
  const [navigationSettings, setNavigationSettings] = useState<NavigationSettingsDto | null>(null);
  const navigationGroups = navigationSettings?.groups ?? [];
  const groupedNavigationItems = new Set(navigationGroups.flatMap(group => group.itemIds));
  const rootNavigationItems = (navigationSettings?.order ?? []).filter(id => !groupedNavigationItems.has(id));
  const [navigationGroupsError, setNavigationGroupsError] = useState(false);

  useEffect(() => {
    let cancelled = false;
    apiService.getNavigationSettings().then((settings) => {
      if (!cancelled) setNavigationSettings(settings);
    }).catch(() => {
      if (!cancelled) setNavigationGroupsError(true);
    });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    setPermissionDraft(newPermissionsDraft(getRolePermissions(role.id)));
    setPermissionsConfirmed(hasConfirmedRolePermissions(role.id));
    setErrorMessage(null);
    setActiveGroup('core');
    setSectionToFocus(null);
    setCalendarUserSearch('');
  }, [role.id]);

  useEffect(() => {
    let cancelled = false;
    setCalendarUsersLoading(true);

    apiService
      .getRoleCalendarVisibleUserOptions()
      .then((items) => {
        if (!cancelled) {
          setCalendarUsers(items);
        }
      })
      .catch((error) => {
        if (!cancelled) {
          setCalendarUsers([]);
          setErrorMessage(error instanceof Error ? error.message : 'Не удалось загрузить сотрудников для выбора календарей');
        }
      })
      .finally(() => {
        if (!cancelled) {
          setCalendarUsersLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const unsubscribe = subscribeOnPermissionsChange((changedRoleId) => {
      if (changedRoleId === undefined || changedRoleId === role.id) {
        const latest = getRolePermissions(role.id);
        const confirmed = hasConfirmedRolePermissions(role.id);
        setPermissionsConfirmed(confirmed);
        if (confirmed) setPermissionDraft(previous => receiveRolePermissions(previous, latest));
      }
    });

    return unsubscribe;
  }, [role.id]);

  useEffect(() => {
    let active = true;
    let request = 0;
    setCheckingPermissions(false);

    const recheck = (event: Event) => {
      const detail = event instanceof CustomEvent ? event.detail as UserNotificationsChangedDetail | null : null;
      if (detail?.source !== 'realtime' || !['reconnected', 'role-permissions-changed'].includes(detail.reason ?? '')) return;
      const current = ++request;
      setCheckingPermissions(true);
      void refreshRolePermissionsAfterSignal(role.id, event).finally(() => {
        if (active && current === request) setCheckingPermissions(false);
      });
    };
    window.addEventListener(USER_NOTIFICATIONS_EVENT, recheck);
    return () => {
      active = false;
      window.removeEventListener(USER_NOTIFICATIONS_EVENT, recheck);
    };
  }, [role.id]);

  const activeGroupConfig = useMemo(
    () => GROUPS.find((group) => group.key === activeGroup) ?? GROUPS[0],
    [activeGroup],
  );
  useEffect(() => {
    if (!sectionToFocus || !activeGroupConfig.sections.includes(sectionToFocus)) return;
    document.getElementById(`${sectionHeadingPrefix}-${sectionToFocus}`)?.focus();
    setSectionToFocus(null);
  }, [activeGroupConfig, sectionHeadingPrefix, sectionToFocus]);

  const openedSectionsCount = useMemo(
    () =>
      (Object.keys(permissions) as MenuSectionKey[]).filter((sectionKey) => permissions[sectionKey].canView)
        .length,
    [permissions],
  );
  const selectedCalendarUserIds = useMemo(
    () => new Set(permissions.calendar.visibleUserIds ?? []),
    [permissions.calendar.visibleUserIds],
  );
  const filteredCalendarUsers = useMemo(() => {
    const query = calendarUserSearch.trim().toLowerCase();
    if (!query) {
      return calendarUsers;
    }

    return calendarUsers.filter((user) => [
      user.name,
      user.email,
      user.department ?? '',
      user.roleName,
    ].some((value) => value.toLowerCase().includes(query)));
  }, [calendarUserSearch, calendarUsers]);

  const updateSection = <K extends MenuSectionKey>(
    key: K,
    updater: (section: RolePermissions[K]) => RolePermissions[K],
  ) => {
    setPermissionsState((prev) => ({
      ...prev,
      [key]: updater(prev[key]),
    }));
  };

  const toggleBasePermission = (sectionKey: MenuSectionKey, permissionKey: MenuPermissionKey) => {
    updateSection(sectionKey, (section) => {
      const nextValue = !section[permissionKey];
      const updated = {
        ...section,
        [permissionKey]: nextValue,
      } as typeof section;

      if (permissionKey === 'canView' && !nextValue) {
        MENU_PERMISSION_KEYS.forEach((key) => {
          if (key !== 'canView') {
            updated[key] = false;
          }
        });

        if (sectionKey === 'calendar' || sectionKey === 'requests') {
          (updated as RolePermissions['calendar' | 'requests']).canViewAnalytics = false;
        }
        if (sectionKey === 'tasks') {
          const taskSection = updated as RolePermissions['tasks'];
          taskSection.canEditOthers = false;
          taskSection.canCompleteOthers = false;
          taskSection.canDeleteOthers = false;
        }
      }

      return updated;
    });
  };

  const toggleSectionAnalytics = (sectionKey: 'calendar' | 'requests') => {
    updateSection(sectionKey, (section) => ({
      ...section,
      canViewAnalytics: !section.canViewAnalytics,
    }));
  };

  const toggleTaskOtherPermission = (
    permissionKey: 'canEditOthers' | 'canCompleteOthers' | 'canDeleteOthers',
  ) => {
    updateSection('tasks', (section) => ({
      ...section,
      [permissionKey]: !section[permissionKey],
    }));
  };

  const toggleCalendarVisibleUser = (userId: number) => {
    updateSection('calendar', (section) => {
      const current = new Set(section.visibleUserIds ?? []);
      if (current.has(userId)) {
        current.delete(userId);
      } else {
        current.add(userId);
      }

      return {
        ...section,
        visibleUserIds: Array.from(current).sort((a, b) => a - b),
      };
    });
  };

  const clearCalendarVisibleUsers = () => {
    updateSection('calendar', (section) => ({
      ...section,
      visibleUserIds: [],
    }));
  };

  const selectFilteredCalendarUsers = () => {
    updateSection('calendar', (section) => {
      const currentUserIds = new Set(section.visibleUserIds ?? []);
      filteredCalendarUsers.forEach((user) => currentUserIds.add(user.id));

      return {
        ...section,
        visibleUserIds: Array.from(currentUserIds).sort((a, b) => a - b),
      };
    });
  };

  const setSectionViewScope = (sectionKey: MenuSectionKey, viewScope: DataVisibilityScope) => {
    if (!hasDataScope(sectionKey)) {
      return;
    }

    updateSection(sectionKey, (section) => ({
      ...section,
      viewScope,
    }));
  };

  const setSectionAll = (sectionKey: MenuSectionKey, value: boolean) => {
    updateSection(sectionKey, (section) => {
      if (sectionKey === 'audit' || sectionKey === 'notifications' || sectionKey === 'integrations' || sectionKey === 'companyProfile') {
        return {
          ...section,
          canView: value,
          canCreate: false,
          canEdit: value,
          canDelete: false,
          canExport: false,
        } as typeof section;
      }

      const next = {
        ...section,
        canView: value,
        canCreate: value,
        canEdit: value,
        canDelete: value,
        canExport: sectionKey === 'roles' ? false : value,
      } as typeof section;

      if (sectionKey === 'calendar' || sectionKey === 'requests') {
        (next as RolePermissions['calendar' | 'requests']).canViewAnalytics = value;
      }
      if (sectionKey === 'tasks') {
        const taskSection = next as RolePermissions['tasks'];
        taskSection.canEditOthers = value;
        taskSection.canCompleteOthers = value;
        taskSection.canDeleteOthers = value;
      }

      return next;
    });
  };

  const setAllSections = (value: boolean) => {
    setPermissionsState((prev) => {
      const next = { ...prev };

      for (const key of Object.keys(prev) as MenuSectionKey[]) {
        if (key === 'audit') {
          next.audit = {
            ...prev.audit,
            canView: value,
            canCreate: false,
            canEdit: value,
            canDelete: false,
            canExport: false,
          };
          continue;
        }

        if (key === 'notifications') {
          next.notifications = {
            ...prev.notifications,
            canView: value,
            canCreate: false,
            canEdit: value,
            canDelete: false,
            canExport: false,
          };
          continue;
        }

        if (key === 'integrations') {
          next.integrations = {
            ...prev.integrations,
            canView: value,
            canCreate: false,
            canEdit: value,
            canDelete: false,
            canExport: false,
          };
          continue;
        }

        if (key === 'calendar' || key === 'requests') {
          next[key] = {
            ...prev[key],
            canView: value,
            canCreate: value,
            canEdit: value,
            canDelete: value,
            canExport: value,
            canViewAnalytics: value,
          };
          continue;
        }

        if (key === 'tasks') {
          next.tasks = {
            ...prev.tasks,
            canView: value,
            canCreate: value,
            canEdit: value,
            canDelete: value,
            canExport: value,
          };
          continue;
        }

        next[key] = {
          ...prev[key],
          canView: value,
          canCreate: value,
          canEdit: value,
          canDelete: value,
          canExport: key === 'roles' ? false : value,
        } as RolePermissions[typeof key];
      }

      return next;
    });
  };

  const handleClose = () => {
    operationOwner.invalidate();
    onClose();
  };

  const readWriteVersion = async (owner: number) => {
    await refreshRolePermissions(role.id);
    if (!operationOwner.isCurrent(owner)) return;
    if (!hasConfirmedRolePermissions(role.id)) {
      setPermissionsConfirmed(false);
      return;
    }
    const latest = getRolePermissions(role.id);
    const latestKey = permissionsKey(latest);
    if (latestKey !== permissionsKey(permissionDraft.baseline) && latestKey !== permissionsKey(permissions)) {
      setPermissionDraft(previous => receiveRolePermissions(previous, latest));
      return;
    }

    const version = getRolePermissionsVersion(role.id);
    if (!version) setErrorMessage('Не удалось получить версию прав роли. Обновите страницу и попробуйте ещё раз.');
    return version;
  };

  const handleWriteError = async (error: unknown, fallback: string, owner: number) => {
    if (!operationOwner.isCurrent(owner)) return;
    if (error instanceof ApiHttpFailure && error.status === 412) {
      await refreshRolePermissions(role.id);
      if (!operationOwner.isCurrent(owner)) return;
      setErrorMessage('Права роли изменились перед записью. Проверьте текущие права и повторите действие.');
      return;
    }
    if (!hasConfirmedRolePermissions(role.id)) {
      setPermissionsConfirmed(false);
      return;
    }
    setErrorMessage(error instanceof Error ? error.message : fallback);
  };

  const handleSave = async () => {
    if (isReadOnly || saving || resetting || checkingNavigationGroup || serverPermissionsChanged || checkingPermissions || !hasConfirmedRolePermissions(role.id)) return;
    const owner = operationOwner.capture();
    setSaving(true);
    setErrorMessage(null);

    try {
      const version = await readWriteVersion(owner);
      if (!version || !operationOwner.isCurrent(owner)) return;
      const confirmed = await setRolePermissions(role.id, permissions, version);
      if (!operationOwner.isCurrent(owner)) return;
      setPermissionsConfirmed(confirmed);
      if (!confirmed) {
        setErrorMessage('Сервер принял изменения. Проверьте сохранённые права роли, прежде чем повторять запись.');
        return;
      }
      const saved = getRolePermissions(role.id);
      if (permissionsKey(saved) !== permissionsKey(permissions)) {
        setPermissionDraft(previous => receiveRolePermissions(previous, saved));
        setErrorMessage('После сохранения сервер вернул другой набор прав. Сверьте его с отметками в форме.');
        return;
      }
      onSaved?.();
      onClose();
    } catch (error) {
      await handleWriteError(error, 'Не удалось сохранить права', owner);
    } finally {
      if (operationOwner.isCurrent(owner)) setSaving(false);
    }
  };

  const handleReset = async () => {
    if (isReadOnly || saving || resetting || checkingNavigationGroup || serverPermissionsChanged || checkingPermissions || !hasConfirmedRolePermissions(role.id)) return;
    const owner = operationOwner.capture();
    setResetting(true);
    setErrorMessage(null);

    try {
      const version = await readWriteVersion(owner);
      if (!version || !operationOwner.isCurrent(owner)) return;
      await resetRolePermissions(role.id, version);
      await refreshRolePermissions(role.id);
      if (!operationOwner.isCurrent(owner)) return;
      const confirmed = hasConfirmedRolePermissions(role.id);
      setPermissionsConfirmed(confirmed);
      if (!confirmed) return;
      setPermissionDraft(newPermissionsDraft(getRolePermissions(role.id)));
      onSaved?.();
    } catch (error) {
      await handleWriteError(error, 'Не удалось сбросить права к стандартным значениям', owner);
    } finally {
      if (operationOwner.isCurrent(owner)) setResetting(false);
    }
  };

  const handleCloseNavigationGroup = async (sections: MenuSectionKey[]) => {
    if (!navigationSettings || isReadOnly || saving || resetting || checkingNavigationGroup) return;
    const owner = operationOwner.capture();
    setCheckingNavigationGroup(true);
    setNavigationGroupMessage(null);
    try {
      const latest = await apiService.getNavigationSettings();
      if (!operationOwner.isCurrent(owner)) return;
      setNavigationSettings(latest);
      if (navigationGroupLayoutKey(latest) !== navigationGroupLayoutKey(navigationSettings)) {
        setNavigationGroupMessage('Состав меню изменился. Проверьте обновлённый список разделов и при необходимости нажмите кнопку закрытия группы ещё раз.');
        return;
      }
      setPermissionsState(previous => revokeNavigationGroup(previous, sections));
    } catch {
      if (operationOwner.isCurrent(owner)) {
        setNavigationGroupMessage('Не удалось проверить состав меню. Нажмите кнопку закрытия группы ещё раз.');
      }
    } finally {
      if (operationOwner.isCurrent(owner)) setCheckingNavigationGroup(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-[2px]">
      <div className="flex h-[92vh] w-full max-w-[1260px] flex-col overflow-hidden rounded-[30px] bg-white shadow-2xl">
        <div className="flex items-start justify-between border-b border-slate-200 px-8 py-6">
          <div className="flex items-start gap-4">
            <div className="rounded-2xl bg-slate-100 p-3 text-slate-700">
              <ShieldCheck className="h-6 w-6" />
            </div>

            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-[30px] font-semibold leading-none text-slate-900">
                  Права роли «{role.name}»
                </h2>
                {isProtectedRole ? (
                  <span className="inline-flex items-center rounded-full border border-amber-200 bg-amber-50 px-2.5 py-1 text-xs font-medium text-amber-700">
                    Системная роль
                  </span>
                ) : null}
              </div>

              <p className="mt-2 text-sm text-slate-500">
                Детальная настройка доступа по разделам. Каждая группа прав редактируется отдельно.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={handleClose}
            className="rounded-xl p-2 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-600"
            aria-label="Закрыть"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="grid min-h-0 flex-1 lg:grid-cols-[320px_minmax(0,1fr)]">
          <aside className="min-h-0 border-r border-slate-200 bg-slate-50/80">
            <div className="flex h-full flex-col gap-5 overflow-y-auto p-5">
              <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
                <div className="text-xs font-semibold uppercase tracking-[0.18em] text-slate-500">
                  Глобальные действия
                </div>

                <div className="mt-4 grid gap-2">
                  <button
                    type="button"
                    onClick={() => setAllSections(true)}
                    disabled={isReadOnly || saving || resetting}
                    className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-emerald-200 px-4 py-3 text-sm font-semibold text-emerald-700 transition-colors hover:bg-emerald-50 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <Unlock className="h-4 w-4" />
                    Принять всё
                  </button>
                  <button
                    type="button"
                    onClick={() => setAllSections(false)}
                    disabled={isReadOnly || saving || resetting}
                    className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-slate-200 px-4 py-3 text-sm font-semibold text-slate-600 transition-colors hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <Lock className="h-4 w-4" />
                    Отклонить всё
                  </button>
                </div>
              </div>

              {!isProtectedRole ? (
                <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
                  <div className="text-xs font-semibold uppercase tracking-[0.18em] text-slate-500">
                    Сервисное действие
                  </div>

                  <button
                    type="button"
                    onClick={handleReset}
                    disabled={isReadOnly || saving || resetting || checkingNavigationGroup || serverPermissionsChanged || checkingPermissions || !permissionsConfirmed}
                    className="mt-4 inline-flex w-full items-center justify-center gap-2 rounded-xl border border-slate-300 px-4 py-3 text-sm font-semibold text-slate-700 transition-colors hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <RotateCcw className="h-4 w-4" />
                    Сбросить к стандарту
                  </button>
                </div>
              ) : null}

              <div className="space-y-3">
                {GROUPS.map((group) => {
                  const openedInGroup = getOpenedSectionsCount(permissions, group.sections);
                  const isActive = group.key === activeGroup;

                  return (
                    <button
                      key={group.key}
                      type="button"
                      onClick={() => setActiveGroup(group.key)}
                      className={`w-full rounded-2xl border p-4 text-left transition-colors ${
                        isActive
                          ? 'border-blue-200 bg-blue-50 text-blue-900 shadow-sm'
                          : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300 hover:bg-slate-50'
                      }`}
                    >
                      <div className="text-lg font-semibold">{group.title}</div>
                      <div className="mt-1 text-sm leading-6 text-slate-500">{group.description}</div>
                      <div className="mt-4 text-sm font-medium text-slate-500">
                        Разделов открыто: {openedInGroup} из {group.sections.length}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          </aside>

          <div className="min-h-0 overflow-y-auto bg-white">
            <div className="px-6 py-5">
              {checkingPermissions && <p role="status" className="mb-5 text-sm text-slate-600">Проверяем сохранённые права роли…</p>}
              {!checkingPermissions && !permissionsConfirmed && (
                <div role="status" className="mb-5 space-y-2 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950">
                  <p>Пока не удалось подтвердить сохранённые права роли.</p>
                  <button type="button" className="font-semibold underline" onClick={() => void refreshRolePermissions(role.id)}>
                    Проверить права ещё раз
                  </button>
                </div>
              )}
              {!checkingPermissions && permissionsConfirmed && serverPermissionsChanged && (
                <div className="mb-5 space-y-2 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950">
                  <p role="alert">Сохранённые права роли изменились. Ваши отметки остались в форме. Загрузите актуальные права и внесите нужные изменения заново.</p>
                  <PermissionConflictDetails draft={permissionDraft} calendarUsers={calendarUsers} />
                  <button type="button" disabled={saving || resetting} className="font-semibold underline disabled:opacity-50"
                    onClick={() => setPermissionDraft(previous => newPermissionsDraft(previous.latest))}>
                    Заменить черновик актуальными правами
                  </button>
                </div>
              )}
              {errorMessage ? (
                <div className="mb-5 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
                  {errorMessage}
                </div>
              ) : null}

              <div className="grid gap-3 xl:grid-cols-3">
                <div className="rounded-2xl border border-slate-200 bg-slate-50/80 px-4 py-4">
                  <div className="text-xs font-semibold uppercase tracking-[0.18em] text-slate-500">
                    Последнее изменение
                  </div>
                  <div className="mt-3 text-xl font-semibold text-slate-900">
                    {role.permissionsUpdatedAt ? formatDateTime(role.permissionsUpdatedAt, timeZoneId) : '—'}
                  </div>
                  <div className="mt-2 text-sm leading-6 text-slate-500">
                    {formatAuditUserName(role.permissionsUpdatedByUserName)}
                  </div>
                </div>

                <div className="rounded-2xl border border-slate-200 bg-slate-50/80 px-4 py-4">
                  <div className="text-xs font-semibold uppercase tracking-[0.18em] text-slate-500">
                    Сводка
                  </div>
                  <div className="mt-3 text-xl font-semibold text-slate-900">
                    {openedSectionsCount} из {role.totalSectionsCount ?? Object.keys(permissions).length} разделов открыто
                  </div>
                  <div className="mt-2 text-sm leading-6 text-slate-500">
                    {(role.assignedUsersCount ?? 0) > 0
                      ? `Роль назначена пользователям: ${role.assignedUsersCount}`
                      : 'Роль пока никому не назначена'}
                  </div>
                </div>

                <div className="rounded-2xl border border-slate-200 bg-slate-50/80 px-4 py-4">
                  <div className="text-xs font-semibold uppercase tracking-[0.18em] text-slate-500">
                    Режим
                  </div>
                  <div className="mt-3 text-xl font-semibold text-slate-900">
                    {isProtectedRole
                      ? 'Только просмотр'
                      : isReadOnly
                        ? 'Редактирование запрещено'
                        : 'Редактирование доступно'}
                  </div>
                  <div className="mt-2 text-sm leading-6 text-slate-500">
                    {isProtectedRole
                      ? 'Стандартная роль администратора защищена от изменения и удаления.'
                      : isReadOnly
                        ? 'Текущий пользователь может только просматривать права.'
                        : 'Можно применять массовые действия по секциям и по всей роли.'}
                  </div>
                </div>
              </div>

              <div className="mt-8">
                <details className="mb-4 rounded-lg border border-slate-200 p-3">
                  <summary className="cursor-pointer font-semibold text-slate-900">Какие разделы открыты для роли ({openedSectionsCount})</summary>
                  {openedSectionsCount === 0 ? <p className="mt-2 text-sm text-slate-600">Просмотр разделов в этой форме отключён.</p> : (
                    <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-2 text-sm">
                      {GROUPS.flatMap(group => group.sections.filter(key => permissions[key].canView).map(key => (
                        <li key={key}>
                          <button type="button" className="text-blue-700 underline" onClick={() => {
                            setActiveGroup(group.key);
                            setSectionToFocus(key);
                          }}>{SECTION_CONFIG[key].title}</button>
                        </li>
                      )))}
                    </ul>
                  )}
                </details>
                <div className="mb-4 rounded-lg border border-slate-200 p-3">
                  <h3 className="font-semibold text-slate-900">Закрыть группу меню</h3>
                  <p className="mt-1 text-sm text-slate-600">Действие снимает права перечисленных разделов для всей роли, в том числе за пределами группы. Сохраните изменения внизу окна.</p>
                  {navigationGroupsError ? <p className="mt-2 text-sm text-red-700">Не удалось загрузить группы меню. Закрывайте разделы по отдельности.</p> : null}
                  {checkingNavigationGroup && <p role="status" className="mt-2 text-sm text-slate-600">Проверяем состав меню…</p>}
                  {navigationGroupMessage && <p role="alert" className="mt-2 text-sm text-amber-800">{navigationGroupMessage}</p>}
                  {navigationGroups.map((group) => {
                    const { sections, unsupported } = navigationGroupSections(group);
                    const affectedGroups = unsupported.length === 0
                      ? navigationGroupsLosingEntries(navigationGroups, group.id, permissions, sections) : [];
                    const affectedRootEntries = unsupported.length === 0
                      ? navigationEntriesLosingAccess(rootNavigationItems, permissions, sections) : [];
                    const closed = sections.length > 0 && sections.every((key) =>
                      MENU_PERMISSION_KEYS.every((permissionKey) => !permissions[key][permissionKey])
                      && (key !== 'calendar' || !permissions.calendar.canViewAnalytics)
                      && (key !== 'requests' || !permissions.requests.canViewAnalytics)
                      && (key !== 'tasks' || !(permissions.tasks.canEditOthers || permissions.tasks.canCompleteOthers || permissions.tasks.canDeleteOthers)));
                    return <div key={group.id} className="mt-3 flex flex-wrap items-center gap-2">
                      <button type="button" disabled={isReadOnly || saving || resetting || checkingNavigationGroup || unsupported.length > 0 || sections.length === 0}
                        onClick={() => void handleCloseNavigationGroup(sections)}
                        className="rounded-lg border border-slate-300 px-3 py-1 text-sm disabled:opacity-50">
                        Закрыть «{group.name}»
                      </button>
                      <span className="text-sm text-slate-600">{sections.map((key) => SECTION_CONFIG[key].title).join(', ') || 'Нет управляемых разделов'}{unsupported.length ? ' — есть пункты без отдельного права; закройте их отдельно' : ''}</span>
                      {affectedGroups.length > 0 && (
                        <p className="basis-full text-sm text-amber-800">
                          После закрытия группы пропадут пункты и в других группах меню: {affectedGroups.map(item => `«${item.name}»`).join(', ')}.
                        </p>
                      )}
                      {affectedRootEntries.length > 0 && (
                        <p className="basis-full text-sm text-amber-800">
                          Также пропадут отдельные пункты меню: {affectedRootEntries.map(id => `«${navigationItemTitle(id, navigationSettings?.labels)}»`).join(', ')}.
                        </p>
                      )}
                      {closed && unsupported.length === 0 ? <span role="status" className="text-sm text-emerald-700">Права разделов сняты в форме</span> : null}
                    </div>;
                  })}
                </div>
                <h3 className="text-[28px] font-semibold text-slate-900">
                  {activeGroupConfig.title}
                </h3>
                <p className="mt-2 text-sm text-slate-500">{activeGroupConfig.description}</p>
              </div>

              <div className="mt-6 space-y-6 pb-6">
                {activeGroupConfig.sections.map((sectionKey) => {
                  const sectionConfig = SECTION_CONFIG[sectionKey];
                  const section = permissions[sectionKey];
                  const permissionMeta = getSectionPermissionMeta(sectionKey);
                  const Icon = sectionConfig.icon;
                  const enabledPermissionCount = getEnabledPermissionCount(sectionKey, permissions);
                  const totalPermissionCount = getTotalPermissionCount(sectionKey);
                  const sectionScope = normalizeDataScope(sectionKey, section.viewScope);
                  const scopeOptions = getDataScopeOptions(sectionKey);
                  const sectionScopeDescription =
                    scopeOptions.find((option) => option.value === sectionScope)?.description ?? '';

                  return (
                    <section
                      key={sectionKey}
                      className="overflow-hidden rounded-[24px] border border-slate-200 bg-white shadow-sm"
                    >
                      <div className="flex flex-col gap-4 border-b border-slate-200 px-5 py-5 xl:flex-row xl:items-center xl:justify-between">
                        <div className="flex items-start gap-4">
                          <div className="rounded-2xl bg-slate-100 p-3 text-slate-600">
                            <Icon className="h-5 w-5" />
                          </div>

                          <div>
                            <div className="flex flex-wrap items-center gap-3">
                              <h4 id={`${sectionHeadingPrefix}-${sectionKey}`} tabIndex={-1} className="text-2xl font-semibold text-slate-900">
                                {sectionConfig.title}
                              </h4>
                              <span className="rounded-full border border-slate-200 bg-slate-50 px-3 py-1 text-xs font-medium text-slate-500">
                                {enabledPermissionCount} из {totalPermissionCount} операций
                              </span>
                            </div>
                            <p className="mt-2 text-sm leading-6 text-slate-500">
                              {sectionConfig.description}
                            </p>
                          </div>
                        </div>

                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            onClick={() => setSectionAll(sectionKey, true)}
                            disabled={isReadOnly || saving || resetting}
                            className="inline-flex items-center gap-2 rounded-xl border border-emerald-200 px-4 py-2.5 text-sm font-semibold text-emerald-700 transition-colors hover:bg-emerald-50 disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            <Unlock className="h-4 w-4" />
                            Принять всё
                          </button>
                          <button
                            type="button"
                            onClick={() => setSectionAll(sectionKey, false)}
                            disabled={isReadOnly || saving || resetting}
                            className="inline-flex items-center gap-2 rounded-xl border border-slate-200 px-4 py-2.5 text-sm font-semibold text-slate-600 transition-colors hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            <Lock className="h-4 w-4" />
                            {sectionKey === 'payments' ? 'Закрыть платежи и деньги' : 'Отклонить всё'}
                          </button>
                        </div>
                      </div>

                      <div className="grid gap-4 px-5 py-5 xl:grid-cols-2">
                        {permissionMeta.filter((permission) => sectionKey !== 'companyProfile' || permission.key === 'canView' || permission.key === 'canEdit').map((permission) => (
                          <PermissionToggle
                            key={`${sectionKey}-${permission.key}`}
                            label={permission.label}
                            description={permission.description}
                            checked={section[permission.key]}
                            onChange={() => toggleBasePermission(sectionKey, permission.key)}
                            disabled={
                              isReadOnly
                              || saving
                              || resetting
                              || (permission.key !== 'canView' && !section.canView)
                            }
                          />
                        ))}

                        {sectionKey === 'tasks'
                          ? TASK_OTHER_PERMISSION_META.map((permission) => (
                              <PermissionToggle
                                key={`tasks-${permission.key}`}
                                label={permission.label}
                                description={permission.description}
                                checked={permissions.tasks[permission.key]}
                                onChange={() => toggleTaskOtherPermission(permission.key)}
                                disabled={isReadOnly || saving || resetting || !permissions.tasks.canView}
                              />
                            ))
                          : null}

                        {sectionKey === 'calendar' || sectionKey === 'requests' ? (
                          <PermissionToggle
                            label={sectionKey === 'calendar' ? 'Аналитика календаря' : 'Аналитика заявок'}
                            description={sectionKey === 'calendar' ? 'Просмотр аналитических блоков и расширенных представлений календаря.' : 'Просмотр отчёта и журнала заявок в разрешённой области видимости.'}
                            checked={permissions[sectionKey].canViewAnalytics === true}
                            onChange={() => toggleSectionAnalytics(sectionKey)}
                            disabled={
                              isReadOnly
                              || saving
                              || resetting
                              || !permissions[sectionKey].canView
                            }
                          />
                        ) : null}

                        {hasDataScope(sectionKey) ? (
                          <div className="rounded-2xl border border-slate-200 bg-slate-50/80 px-4 py-4 xl:col-span-2">
                            <label className="block space-y-2">
                              <span className="text-sm font-semibold text-slate-700">
                                {sectionKey === 'calendar' ? 'Видимость календарей' : 'Область видимости данных'}
                              </span>
                              <SystemSelect
                                value={sectionScope}
                                onChange={(event) =>
                                  setSectionViewScope(sectionKey, event.target.value as DataVisibilityScope)
                                }
                                disabled={isReadOnly || saving || resetting || !section.canView}
                                className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-900 disabled:bg-slate-100 disabled:text-slate-500"
                              >
                                {scopeOptions.map((option) => (
                                  <option key={option.value} value={option.value}>
                                    {option.label}
                                  </option>
                                ))}
                              </SystemSelect>
                            </label>
                            <div className="mt-2 text-sm leading-6 text-slate-500">
                              {section.canView
                                ? sectionScopeDescription
                                : 'Сначала откройте просмотр раздела, затем выберите область видимости.'}
                            </div>
                          </div>
                        ) : null}

                        {sectionKey === 'calendar' && sectionScope === 'specific' ? (
                          <div className="rounded-2xl border border-blue-100 bg-blue-50/50 px-4 py-4 xl:col-span-2">
                            <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
                              <div>
                                <div className="text-sm font-semibold text-slate-800">Выбранные календари сотрудников</div>
                                <div className="mt-1 text-xs leading-5 text-slate-500">
                                  Сотрудники из списка будут видны в календаре CRM. Если убрать сотрудника, его события исчезнут из календаря этой роли.
                                </div>
                              </div>
                              <div className="text-xs font-semibold text-blue-700">
                                Выбрано: {selectedCalendarUserIds.size}
                              </div>
                            </div>

                            <div className="mt-3 flex flex-col gap-2 lg:flex-row">
                              <label className="relative min-w-0 flex-1">
                                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                                <input
                                  type="search"
                                  value={calendarUserSearch}
                                  onChange={(event) => setCalendarUserSearch(event.target.value)}
                                  placeholder="Поиск по ФИО, email, отделу или роли"
                                  disabled={isReadOnly || saving || resetting || !section.canView}
                                  className="w-full rounded-xl border border-slate-300 bg-white py-2.5 pl-9 pr-3 text-sm text-slate-900 disabled:bg-slate-100 disabled:text-slate-500"
                                />
                              </label>
                              <button
                                type="button"
                                onClick={selectFilteredCalendarUsers}
                                disabled={isReadOnly || saving || resetting || !section.canView || filteredCalendarUsers.length === 0}
                                className="inline-flex items-center justify-center rounded-xl border border-blue-200 bg-white px-3 py-2 text-sm font-semibold text-blue-700 transition hover:bg-blue-50 disabled:cursor-not-allowed disabled:opacity-50"
                              >
                                Выбрать найденных
                              </button>
                              <button
                                type="button"
                                onClick={clearCalendarVisibleUsers}
                                disabled={isReadOnly || saving || resetting || !section.canView || selectedCalendarUserIds.size === 0}
                                className="inline-flex items-center justify-center rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-semibold text-slate-600 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
                              >
                                Очистить
                              </button>
                            </div>

                            <div className="mt-3 max-h-64 overflow-auto rounded-xl border border-slate-200 bg-white">
                              {calendarUsersLoading ? (
                                <div className="px-3 py-4 text-sm text-slate-500">Загрузка сотрудников...</div>
                              ) : filteredCalendarUsers.length === 0 ? (
                                <div className="px-3 py-4 text-sm text-slate-500">Сотрудники не найдены.</div>
                              ) : (
                                <div className="divide-y divide-slate-100">
                                  {filteredCalendarUsers.map((user) => {
                                    const checked = selectedCalendarUserIds.has(user.id);
                                    const details = [user.department, user.roleName, user.email].filter(Boolean).join(' · ');
                                    return (
                                      <label
                                        key={user.id}
                                        className={`flex cursor-pointer items-start gap-3 px-3 py-2.5 transition hover:bg-slate-50 ${
                                          checked ? 'bg-blue-50/60' : 'bg-white'
                                        }`}
                                      >
                                        <SystemCheckbox
                                          type="checkbox"
                                          checked={checked}
                                          onChange={() => toggleCalendarVisibleUser(user.id)}
                                          disabled={isReadOnly || saving || resetting || !section.canView}
                                          className="mt-1 h-4 w-4 shrink-0 rounded border-slate-300 text-blue-600 focus:ring-blue-500 disabled:opacity-50"
                                        />
                                        <span className="min-w-0">
                                          <span className="block truncate text-sm font-semibold text-slate-900">{user.name}</span>
                                          <span className="block truncate text-xs text-slate-500">{details || 'Без дополнительных данных'}</span>
                                        </span>
                                      </label>
                                    );
                                  })}
                                </div>
                              )}
                            </div>
                          </div>
                        ) : null}
                      </div>
                    </section>
                  );
                })}
              </div>
            </div>
          </div>
        </div>

        <div className="border-t border-slate-200 bg-white px-6 py-4 shadow-[0_-10px_24px_rgba(15,23,42,0.04)]">
          <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
            <div className="text-sm text-slate-500">
              {isReadOnly
                ? 'Раздел открыт в режиме просмотра.'
                : 'Сохранение применит изменения ко всем пользователям с этой ролью.'}
            </div>

            <div className="flex flex-col gap-3 sm:flex-row">
              <button
                type="button"
                onClick={handleClose}
                className="inline-flex items-center justify-center rounded-xl border border-slate-300 px-5 py-3 text-sm font-semibold text-slate-700 transition-colors hover:bg-slate-50"
              >
                Закрыть
              </button>

              {!isReadOnly ? (
                <button
                  type="button"
                  onClick={handleSave}
                  disabled={saving || resetting || checkingNavigationGroup || serverPermissionsChanged || checkingPermissions || !permissionsConfirmed}
                  className="inline-flex items-center justify-center gap-2 rounded-xl bg-slate-900 px-5 py-3 text-sm font-semibold text-white transition-colors hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <ShieldCheck className={`h-4 w-4 ${saving ? 'animate-spin' : ''}`} />
                  {saving ? 'Сохранение...' : 'Сохранить права'}
                </button>
              ) : null}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
