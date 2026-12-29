// @vitest-environment node
import { expect, it } from 'vitest';
import fixture from '../../../scripts/fixtures/telephony-api-pilot-scenarios.json';
import { applyCall, emptyCalls, type CallEvent } from './calls';

// Replay the existing synthetic reference after its account, line and delivery
// checks. The owner and remote number are examples, never a real PBX mapping.
type Delivery = (typeof fixture.cases)[number]['events'][number];

function replay(events: readonly Delivery[]) {
  const delivered = new Set<string>();
  let state = emptyCalls();
  for (const event of events) {
    if (('verified' in event && !event.verified)
      || ('account' in event && event.account !== fixture.pilot.account)
      || ('line' in event && event.line !== fixture.pilot.line)
      || !('call' in event) || !event.call || delivered.has(event.id)) continue;
    delivered.add(event.id);
    const phase: CallEvent['phase'] = event.kind.endsWith('-no-answer') ? 'missed'
      : event.kind === 'confirmed-answer' ? 'ended'
      : event.kind === 'leg-answered' ? 'answered' : 'ringing';
    state = applyCall(state, {
      connection: fixture.pilot.account, callId: event.call, sequence: event.at,
      direction: event.direction === 'inbound' ? 'incoming' : 'outgoing',
      final: event.kind.startsWith('confirmed-'), phase, phone: '+70000001001', owner: 'Анна',
    });
  }
  return state;
}

it.each(fixture.cases)('CNT-04 matches the delivery checkpoints of $id', scenario => {
  for (const checkpoint of scenario.checkpoints) {
    const events = scenario.events.slice(0, checkpoint.after);
    const { calls, tasks } = replay(events);
    const expected = checkpoint.calls.map(row => row.slice(0, 3));
    expect(calls.map(call => [
      call.callId, call.direction === 'incoming' ? 'inbound' : 'outbound',
      call.phase === 'ended' || call.phase === 'answered' ? 'answered'
        : !call.final ? 'pending' : call.direction === 'outgoing' ? 'unanswered' : call.phase,
    ])).toEqual(expected);
    expect(tasks.map(task => task.callId)).toEqual(expected.filter(row => row[2] === 'missed').map(row => row[0]));
    expect(replay([...events, ...events])).toEqual({ calls, tasks });
  }
});
