import { useLayoutEffect, useRef, useState } from 'react';
import { ContractChoice, type Choice } from './CaseTaskContractChoice';
import { useDocumentDeliveryOwner } from '../../hooks/useDocumentDeliveryOwner';
import { apiService } from '../../services/api';
import type { TaskBillingContractOption, TaskJournalUpsertPayload } from '../../utils/taskJournalStore';

export function useCaseTaskCreation(scope: string) {
  const owner = useDocumentDeliveryOwner(scope);
  const pending = useRef<Choice | null>(null);
  const [choice, setChoice] = useState<Choice | null>(null);
  useLayoutEffect(() => () => pending.current?.finish(null), [owner.scope]);

  const create = async (payload: TaskJournalUpsertPayload, allowed: () => boolean = () => true) => {
    const operation = owner.begin('create-case-task');
    if (!operation) return null;
    const current = () => operation.isCurrent() && allowed();
    try {
      if (!current() || !payload.clientCaseId) return null;
      const context = await apiService.getTaskBillingContext({
        clientId: payload.clientId ?? undefined, legalEntityId: payload.legalEntityId ?? undefined,
        clientCaseId: payload.clientCaseId,
      });
      if (!current()) return null;
      if (context.clientCaseId !== payload.clientCaseId || (context.clientId ?? null) !== (payload.clientId ?? null)
        || (context.legalEntityId ?? null) !== (payload.legalEntityId ?? null)) {
        throw new Error('Данные дела изменились. Обновите карточку.');
      }
      if (context.requireContractOnTaskCreation) {
        const contracts = context.contracts.filter(contract => contract.status === 'Concluded');
        if (!contracts.length) throw new Error('Обновите список действующих договоров.');
        const contract = contracts.length === 1 ? contracts[0] : await new Promise<TaskBillingContractOption | null>(resolve => {
          const dialog: Choice = {
            contracts, title: payload.title, current,
            finish(selected) {
              if (pending.current !== dialog) return;
              pending.current = null;
              if (operation.isCurrent()) setChoice(null);
              resolve(selected);
            },
          };
          pending.current = dialog;
          setChoice(dialog);
        });
        if (!contract || !current()) return null;
        payload = { ...payload, clientBillingClassification: 'billable', billingContractId: contract.id, billingMode: contract.billingMode };
      }
      const created = await apiService.createTaskJournalItem(payload);
      return current() ? created : null;
    } catch (error) {
      if (current()) throw error;
      return null;
    } finally {
      operation.finish();
    }
  };

  return { create, dialog: choice?.current() ? <ContractChoice choice={choice} /> : null };
}
