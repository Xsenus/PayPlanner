import { defineConfig } from 'vitest/config';
import base from './vitest.config';

// Only reviewed jsdom suites without shared servers, files or browser profiles.
// New integration files default to the serial project until explicitly reviewed.
export const isolatedComponents = [
  'src/components/Accounts/Accounts.integration.test.tsx',
  'src/components/Accounts/InstallmentPlanner.integration.test.tsx',
  'src/components/Accounts/InvoiceModal.integration.test.tsx',
  'src/components/Accounts/InvoicePaymentReturn.integration.test.tsx',
  'src/components/Acts/ActModal.integration.test.tsx',
  'src/components/Calendar/Calendar.integration.test.tsx',
  'src/components/Calendar/PaymentModal.integration.test.tsx',
  'src/components/Cases/CasePostalJournal.integration.test.tsx',
  'src/components/Clients/ClientAddressEntriesForm.integration.test.tsx',
  'src/components/Clients/ClientDetail.integration.test.tsx',
  'src/components/Clients/ClientPassportEntriesForm.integration.test.tsx',
  'src/components/Contracts/ContractDetailPage.integration.test.tsx',
  'src/components/Contracts/ContractModal.integration.test.tsx',
  'src/components/LegalEntities/LegalEntityModal.integration.test.tsx',
  'src/components/Money/MoneyOperations.integration.test.tsx',
  'src/components/Payments/Payments.integration.test.tsx',
  'src/components/Tasks/useTaskBulkBilling.integration.test.tsx',
];

export default defineConfig({
  test: {
    ...base.test,
    projects: [
      {
        extends: true,
        test: {
          name: 'components',
          include: isolatedComponents,
          isolate: true,
          maxWorkers: 2,
          sequence: { groupOrder: 1 },
        },
      },
      {
        extends: true,
        test: {
          name: 'serial',
          include: ['src/**/*.integration.test.*', '*.integration.test.*'],
          exclude: isolatedComponents,
          isolate: true,
          maxWorkers: 1,
          sequence: { groupOrder: 2 },
        },
      },
    ],
  },
});
