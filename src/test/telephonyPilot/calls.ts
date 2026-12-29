// C0, synthetic events only. final means the PBX has reconciled the whole call
// across all legs. Neither silence nor a missed leg proves a missed call.
export type CallEvent = {
  connection: string;
  callId: string;
  sequence: number;
  direction: 'incoming' | 'outgoing';
  phase: 'ringing' | 'answered' | 'missed' | 'ended' | 'failed';
  final: boolean;
  phone: string;
  owner: string | null;
};

export type CallState = {
  calls: CallEvent[];
  tasks: { connection: string; callId: string; owner: string }[];
};

export function emptyCalls(): CallState {
  return { calls: [], tasks: [] };
}

function validId(value: string) {
  return typeof value === 'string' && /^[\p{L}\p{N}._:@/-]{1,128}$/u.test(value);
}

// Ignore incomplete envelopes. A null owner is explicit and must never
// inherit an earlier assignment or produce a task.
function valid(event: CallEvent) {
  return event && validId(event.connection) && validId(event.callId)
    && Number.isSafeInteger(event.sequence) && event.sequence >= 0
    && (event.direction === 'incoming' || event.direction === 'outgoing')
    && ['ringing', 'answered', 'missed', 'ended', 'failed'].includes(event.phase)
    && typeof event.final === 'boolean' && !(event.final && event.phase === 'ringing')
    && typeof event.phone === 'string' && /^\+[1-9]\d{6,14}$/.test(event.phone)
    && (event.owner === null || (typeof event.owner === 'string' && event.owner.length <= 128
      && event.owner.length > 0 && event.owner.trim() === event.owner));
}

function reconcile(previous: CallEvent, incoming: CallEvent): CallEvent {
  // Keep a quarantined identity closed even if another callback claims an answer.
  if (previous.phase === 'failed' && previous.final && previous.owner === null) return previous;
  const [latest, older] = incoming.sequence > previous.sequence ? [incoming, previous] : [previous, incoming];
  const conflict = (): CallEvent => ({ ...latest, phase: 'failed', final: true, owner: null });
  if (previous.phone !== incoming.phone || previous.direction !== incoming.direction
    || (previous.owner && incoming.owner && previous.owner !== incoming.owner)) return conflict();

  if (latest.sequence === older.sequence) {
    return latest.phase === older.phase && latest.final === older.final && latest.owner === older.owner
      ? previous : conflict();
  }
  // An answer on any leg vetoes missed, even if delivered late or out of order.
  // A subsequent terminal event still ends the conversation.
  if (older.phase === 'answered' && latest.final && (latest.phase === 'ended' || latest.phase === 'failed')) {
    return latest;
  }
  if (latest.phase === 'answered') return latest;
  if (older.phase === 'answered') return older;

  // Quarantine conflicting versions and contradictory final outcomes, including
  // a purported final that predates an already observed later event.
  if (older.final) {
    if (latest.phase !== older.phase || latest.final !== older.final || latest.owner !== older.owner) {
      return conflict();
    }
  }
  return latest;
}

export function applyCall(state: CallState, event: CallEvent): CallState {
  if (!valid(event)) return state;
  const index = state.calls.findIndex(row => row.connection === event.connection && row.callId === event.callId);
  const current = state.calls[index];
  const next = current ? reconcile(current, event) : event;
  if (next === current) return state;

  const calls = state.calls.slice();
  calls[index < 0 ? calls.length : index] = { ...next };
  // Pure, reversible task intentions. Replaying a snapshot never dispatches work.
  const tasks = calls.flatMap(({ connection, callId, direction, phase, final, owner }) =>
    final && direction === 'incoming' && phase === 'missed' && owner
      ? [{ connection, callId, owner }] : []);
  return { calls, tasks };
}
