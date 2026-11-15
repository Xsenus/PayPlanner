// @vitest-environment node

import { describe, expect, it } from 'vitest';
import {
  getTaskCompletionPopupMode,
  setTaskCompletionPopupMode,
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

  it.each([
    ['[]', 'forcedModal'],
    ['["toast"]', 'forcedModal'],
    ['["forcedModal"]', 'toast'],
    ['["forcedModal","toast"]', 'none'],
  ] as const)('reflects the active completion popup for an existing preference %s', (channels, mode) => {
    const preferences = parseUserNotificationTypePreferences(`{"disabledChannels":{"taskCompleted":${channels}}}`);
    expect(getTaskCompletionPopupMode(preferences)).toBe(mode);
  });

  it.each(['forcedModal', 'toast', 'none'] as const)('saves exactly the selected completion popup mode %s', (mode) => {
    const initial = parseUserNotificationTypePreferences(
      '{"disabledTypes":["taskCompleted"],"disabledChannels":{"taskCompleted":["max"],"taskAssigned":["toast"]}}',
    );
    const preferences = setTaskCompletionPopupMode(initial, mode);
    expect(getTaskCompletionPopupMode(preferences)).toBe(mode);
    expect(preferences.disabledTypes).toEqual(['taskCompleted']);
    expect(preferences.disabledChannels.taskAssigned).toEqual(['toast']);
    expect(preferences.disabledChannels.taskCompleted).toContain('max');
    expect(preferences.disabledChannels.taskCompleted.includes('toast')).toBe(mode !== 'toast');
    expect(preferences.disabledChannels.taskCompleted.includes('forcedModal')).toBe(mode !== 'forcedModal');
    expect(initial.disabledChannels.taskCompleted).toEqual(['max']);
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
