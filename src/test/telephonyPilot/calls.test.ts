// @vitest-environment node

import { describe, expect, it } from 'vitest';
import { applyCall, emptyCalls, type CallEvent, type CallState } from './calls';

const ring: CallEvent = {
  connection: 'demo-a', callId: 'c1', sequence: 1, direction: 'incoming',
  phase: 'ringing', final: false, phone: '+70000001001', owner: null,
};
const preliminary: CallEvent = { ...ring, sequence: 2, phase: 'missed', owner: 'Анна' };
const answered: CallEvent = { ...preliminary, sequence: 3, phase: 'answered' };
const missed: CallEvent = { ...preliminary, sequence: 4, final: true };
const task = { connection: 'demo-a', callId: 'c1', owner: 'Анна' };
const play = (...events: CallEvent[]) => events.reduce(applyCall, emptyCalls());

describe('CNT-04 synthetic call history', () => {
  it('waits for a whole-call result and permits an answer after a missed leg', () => {
    const pending = play(ring, preliminary, ring);
    expect(pending).toEqual({ calls: [preliminary], tasks: [] });
    expect(applyCall(pending, answered)).toEqual({ calls: [answered], tasks: [] });
    expect(applyCall(pending, missed)).toEqual({ calls: [missed], tasks: [task] });
    expect(pending).toEqual({ calls: [preliminary], tasks: [] });
  });

  it('deduplicates two listeners, delayed intermediate events and replay after JSON restore', () => {
    const input = { ...missed };
    const first = play(ring, preliminary, input, { ...input });
    input.owner = 'Максим';
    const restored: CallState = JSON.parse(JSON.stringify(first));
    expect([preliminary, ring, missed].reduce(applyCall, restored)).toEqual({ calls: [missed], tasks: [task] });
    expect(play(missed, ring, preliminary)).toEqual(restored);
    expect(applyCall(restored, { ...missed, sequence: 5 }).tasks).toEqual([task]);
  });

  it('vetoes missed for an earlier or later answer regardless of delivery order', () => {
    for (const answer of [answered, { ...answered, sequence: 5, final: true }]) {
      const restored: CallState = JSON.parse(JSON.stringify(play(missed)));
      expect(applyCall(restored, answer)).toEqual({ calls: [answer], tasks: [] });
      expect(play(ring, answer, missed, preliminary, missed)).toEqual({ calls: [answer], tasks: [] });
      expect(play(missed, answer, missed)).toEqual({ calls: [answer], tasks: [] });
    }
  });

  it.each(['ended', 'failed'] as const)('retains the terminal %s after an answer, including reverse delivery', phase => {
    const end = { ...missed, phase };
    expect(play(ring, answered, end, answered)).toEqual({ calls: [end], tasks: [] });
    expect(play(end, answered, preliminary, ring)).toEqual({ calls: [end], tasks: [] });
  });

  it('never restores a quarantined identity from a later answer', () => {
    const conflict = play(missed, { ...missed, phone: '+70000001002' });
    expect(applyCall(conflict, { ...answered, sequence: 5 })).toBe(conflict);
    expect(play(missed, { ...answered, sequence: missed.sequence }).calls[0].phase).toBe('failed');
  });

  it('keeps connections and call IDs separate even when phones or joined keys coincide', () => {
    const other = { ...missed, connection: 'demo-b' };
    const a = { ...missed, connection: 'a:b', callId: 'c' };
    const b = { ...missed, connection: 'a', callId: 'b:c' };
    const state = play(missed, other, a, b, answered);
    expect(state.calls).toEqual([answered, other, a, b]);
    expect(state.tasks).toEqual([other, a, b].map(({ connection, callId }) => ({ ...task, connection, callId })));
  });

  it('does not infer missed or an owner from an outgoing, ended, failed or unassigned call', () => {
    const results: CallEvent[] = [
      { ...missed, direction: 'outgoing' }, { ...missed, phase: 'ended' },
      { ...missed, phase: 'failed' }, { ...missed, owner: null },
    ];
    for (const result of results) expect(play(result)).toEqual({ calls: [result], tasks: [] });
    expect(play(preliminary, { ...missed, owner: null }).tasks).toEqual([]);
  });

  it('fails closed on inconsistent identity, sequence or final outcome even after retries', () => {
    const collisions: CallEvent[] = [
      { ...missed, phone: '+70000001002' }, { ...missed, owner: 'Максим' },
      { ...missed, direction: 'outgoing' }, { ...missed, final: false },
      { ...missed, phase: 'ended', sequence: 5 }, { ...ring, sequence: 5 },
    ];
    for (const event of collisions) {
      for (const state of [play(event, missed), play(missed, event)]) {
        expect(state.calls).toMatchObject([{ phase: 'failed', final: true, owner: null }]);
        expect(applyCall(state, missed).tasks).toEqual([]);
      }
    }
  });

  it('ignores malformed or incomplete envelopes without changing another call', () => {
    const before = play({ ...missed, callId: 'other' });
    for (const invalid of [
      { connection: '' }, { callId: ' ' }, { callId: 'c1 ' }, { callId: 1 },
      { sequence: -1 }, { sequence: 1.5 }, { sequence: NaN }, { sequence: Number.MAX_SAFE_INTEGER + 1 },
      { phase: 'unknown' }, { direction: 'unknown' }, { final: 'true' }, { phase: 'ringing' },
      { phone: '' }, { owner: '  ' }, { owner: undefined },
    ]) {
      expect(applyCall(before, { ...missed, ...invalid } as CallEvent)).toBe(before);
    }
  });
});
