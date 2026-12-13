// @vitest-environment node

import { describe, expect, it } from 'vitest';
import {
  groupNotificationTypesByDomain,
  notificationPriorityBadgeClass,
  notificationPriorityLabel,
  isUserNotificationTypeEnabled,
  isUserNotificationChannelEnabled,
  parseUserNotificationTypePreferences,
  serializeUserNotificationTypePreferences,
  toggleUserNotificationChannelPreference,
  toggleUserNotificationTypePreference,
} from './userNotificationPreferences';

describe('userNotificationPreferences', () => {
  it('normalizes disabled types against known notification types', () => {
    const preferences = parseUserNotificationTypePreferences(
      '{"disabledTypes":["taskChanged","unknown","taskChanged"]}',
      ['taskChanged', 'taskAssigned'],
    );

    expect(preferences.disabledTypes).toEqual(['taskChanged']);
    expect(isUserNotificationTypeEnabled(preferences, 'taskChanged')).toBe(false);
    expect(isUserNotificationTypeEnabled(preferences, 'taskAssigned')).toBe(true);
  });

  it('toggles and serializes type preferences', () => {
    const disabled = toggleUserNotificationTypePreference({ disabledTypes: [], disabledChannels: {} }, 'taskComment', false);
    const enabled = toggleUserNotificationTypePreference(disabled, 'taskComment', true);

    expect(disabled.disabledTypes).toEqual(['taskComment']);
    expect(enabled.disabledTypes).toEqual([]);
    expect(serializeUserNotificationTypePreferences(disabled, ['taskComment'])).toBe('{"disabledTypes":["taskComment"],"disabledChannels":{}}');
  });

  it('normalizes and toggles disabled channels by type', () => {
    const preferences = parseUserNotificationTypePreferences(
      '{"disabledChannels":{"taskAssigned":["email","toast","forcedModal","webPush","sms","unknown","email"],"unknown":["inApp"]}}',
      ['taskAssigned'],
    );

    expect(preferences.disabledChannels).toEqual({ taskAssigned: ['email', 'toast', 'forcedModal', 'webPush', 'sms'] });
    expect(isUserNotificationChannelEnabled(preferences, 'taskAssigned', 'email')).toBe(false);
    expect(isUserNotificationChannelEnabled(preferences, 'taskAssigned', 'toast')).toBe(false);
    expect(isUserNotificationChannelEnabled(preferences, 'taskAssigned', 'forcedModal')).toBe(false);
    expect(isUserNotificationChannelEnabled(preferences, 'taskAssigned', 'webPush')).toBe(false);
    expect(isUserNotificationChannelEnabled(preferences, 'taskAssigned', 'sms')).toBe(false);
    expect(isUserNotificationChannelEnabled(preferences, 'taskAssigned', 'telegram')).toBe(true);

    const enabled = toggleUserNotificationChannelPreference(preferences, 'taskAssigned', 'sms', true);
    const disabled = toggleUserNotificationChannelPreference(enabled, 'taskAssigned', 'telegram', false);

    expect(enabled.disabledChannels).toEqual({ taskAssigned: ['email', 'toast', 'forcedModal', 'webPush'] });
    expect(disabled.disabledChannels).toEqual({ taskAssigned: ['email', 'toast', 'forcedModal', 'webPush', 'telegram'] });
  });
});

describe('notification display in settings and inbox', () => {
  it('orders domains, preserves item order and defaults missing domains to system', () => {
    const type = (domain: string, key: string) => ({
      key, domain, label: key, description: '', tone: '', priority: '', domainLabel: '', channels: [],
      deduplicate: false, digestible: false, showToastByDefault: false, toastPriority: '',
      pushEligible: false, pushPriority: '', groupingWindowSeconds: 0, requiresAction: false,
    });
    const types = [type('extra', 'a'), type('', 'b'), type('task', 'c'), type('task', 'd')];
    const groups = groupNotificationTypesByDomain(types);
    expect(groups.map(group => group.key)).toEqual(['task', 'system', 'extra']);
    expect(groups[0].items.map(item => item.key)).toEqual(['c', 'd']);
    expect(groups[1].label).toBe('Система');
    expect(types[0].key).toBe('a');
  });

  it('matches priorities case-insensitively and falls back for unknown keys', () => {
    expect(notificationPriorityLabel('CRITICAL')).toBe('Критичный приоритет');
    expect(notificationPriorityBadgeClass('High')).toContain('amber');
    expect(notificationPriorityLabel('future')).toBe('Обычный приоритет');
    expect(notificationPriorityBadgeClass()).toBe(notificationPriorityBadgeClass('future'));
  });
});
