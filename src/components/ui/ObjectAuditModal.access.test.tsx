import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ObjectAuditLauncher } from './ObjectAuditModal';
import { ObjectAuditHistoryCard } from './ObjectAuditHistoryCard';

vi.mock('../../hooks/useUserTimeZone', () => ({ useUserTimeZone: () => 'Asia/Novosibirsk' }));
vi.mock('../../services/api', () => ({
  apiService: { getObjectAuditHistory: async () => [{
    id: 1, objectType: 'client', objectId: 10, action: 'update', actorUserName: 'Тестовый автор',
    createdAt: '2026-02-10T13:00:00Z', sessionId: 'test+id',
  }] },
}));

const testState = vi.hoisted(() => ({
  isAdmin: vi.fn(),
  permissions: {
    audit: {
      canView: false,
      canCreate: false,
      canEdit: false,
      canDelete: false,
      canExport: false,
      viewScope: 'own',
    },
  },
}));

vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({
    user: { id: 7, role: { id: 3, name: 'lawyer' } },
    isAdmin: testState.isAdmin,
  }),
}));

vi.mock('../../hooks/useRolePermissions', () => ({
  useRolePermissions: () => testState.permissions,
}));

describe('ObjectAuditLauncher access', () => {
  beforeEach(() => {
    testState.isAdmin.mockReturnValue(false);
    testState.permissions.audit.canView = false;
  });

  it.each([true, false])('restricts audit session links to administrators (admin=%s)', async admin => {
    testState.isAdmin.mockReturnValue(admin);
    testState.permissions.audit.canView = true;
    render(<ObjectAuditHistoryCard objectType="client" objectId={10} />);
    await screen.findByText('Тестовый автор');
    const link = screen.queryByRole('link', { name: 'События сеанса' });
    if (admin) expect(link?.getAttribute('href')).toBe('/?ppTab=settings&settingsSection=security-center#security-session=test%2Bid');
    else expect(link).toBeNull();
  });

  it('hides object history launcher without audit access', () => {
    render(
      <ObjectAuditLauncher
        objectType="client"
        objectId={10}
        triggerTitle="История клиента"
      />,
    );

    expect(screen.queryByText('История клиента')).toBeNull();
    expect(screen.queryByRole('button', { name: 'История' })).toBeNull();
  });

  it('shows object history launcher with audit access', () => {
    testState.permissions.audit.canView = true;

    render(
      <ObjectAuditLauncher
        objectType="client"
        objectId={10}
        triggerTitle="История клиента"
      />,
    );

    expect(screen.getByText('История клиента')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'История' })).toBeTruthy();
  });

  it('shows object history launcher for admin', () => {
    testState.isAdmin.mockReturnValue(true);

    render(
      <ObjectAuditLauncher
        objectType="client"
        objectId={10}
        triggerTitle="История клиента"
      />,
    );

    expect(screen.getByText('История клиента')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'История' })).toBeTruthy();
  });
});
