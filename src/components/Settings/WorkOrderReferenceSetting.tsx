import { SystemCheckbox } from '../ui/SystemCheckbox';

interface Props {
  kind: 'act' | 'contract';
  checked: boolean;
  disabled: boolean;
  onChange: (checked: boolean) => void;
}

export function WorkOrderReferenceSetting({ kind, checked, disabled, onChange }: Props) {
  const act = kind === 'act';
  return (
    <div className="mt-3 rounded-lg border border-gray-200 bg-gray-50 p-3">
      <label className="flex items-center gap-2 text-sm font-medium text-gray-800">
        <SystemCheckbox
          type="checkbox" checked={checked} disabled={disabled}
          onChange={event => onChange(event.target.checked)}
        />
        Добавлять номер заказ-наряда в {act ? 'комментарий нового акта' : 'описание нового договора'}
      </label>
      <p className="mt-1 text-xs text-gray-600">
        При создании из заказ-наряда система добавит строку «По заказ-наряду №123.» с его внутренним номером.
        Клиент увидит её, если шаблон выводит {act ? 'комментарий' : 'описание'}.
        Вручную введённый текст и уже созданные документы сохранятся без изменений.
      </p>
    </div>
  );
}
