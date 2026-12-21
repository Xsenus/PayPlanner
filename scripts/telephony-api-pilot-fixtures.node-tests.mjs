import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { isDeepStrictEqual } from 'node:util';

// Offline reference for synthetic acceptance cases. No PayPlanner runtime or provider client.
const fixture = JSON.parse(await readFile(new URL('./fixtures/telephony-api-pilot-scenarios.json', import.meta.url)));
const { account, line, company } = fixture.pilot;

function replay(deliveries) {
  const unique = new Map();
  let rejected = 0;
  let conflicts = 0;
  for (const delivery of deliveries) {
    const event = { account, line, verified: true, ...delivery };
    if (!event.verified || event.account !== account || event.line !== line) {
      rejected++;
      continue;
    }

    const original = unique.get(event.id);
    if (original) {
      if (!isDeepStrictEqual(original, event)) conflicts++;
      continue;
    }
    unique.set(event.id, event);
  }

  const calls = new Map();
  const unresolved = new Set();
  for (const event of unique.values()) {
    if (!event.call) {
      assert.ok(event.sourceSession);
      unresolved.add(event.sourceSession);
      continue;
    }
    const events = calls.get(event.call) ?? [];
    events.push(event);
    calls.set(event.call, events);
  }

  const rows = [...calls].sort(([first], [second]) => first.localeCompare(second))
    .map(([id, orderedByDelivery]) => {
      const events = orderedByDelivery.toSorted((first, second) => first.at - second.at);
      const direction = events[0].direction;
      const finalAnswer = events.findLast((event) => event.kind === 'confirmed-answer');
      const answeredLeg = events.findLast((event) => event.kind === 'leg-answered');
      const finalNoAnswer = events.findLast((event) => event.kind === 'confirmed-no-answer');
      if (finalAnswer || answeredLeg) {
        return [id, direction, 'answered', finalAnswer?.extension ?? answeredLeg?.extension ?? null, finalAnswer?.talkSeconds ?? null];
      }
      if (finalNoAnswer) {
        return [id, direction, direction === 'inbound' ? 'missed' : 'unanswered',
          finalNoAnswer.extension ?? null, finalNoAnswer.talkSeconds ?? null];
      }
      return [id, direction, 'pending', null, null];
    });
  return { rows, unique: unique.size, rejected, conflicts, unresolved: unresolved.size };
}

function comparablePhone(phone, type) {
  if (type !== 'russian' || phone === null) return null;
  const digits = phone.replace(/[^0-9]/g, '');
  assert.match(digits, /^[78][0-9]{10}$/);
  return '7' + digits.slice(1);
}

function matchingContacts(phone, type) {
  const number = comparablePhone(phone, type);
  if (!number) return [];
  return fixture.contacts.filter((item) => item.company === company && comparablePhone(item.phone, 'russian') === number);
}

function canView(actor, extension) {
  return actor.company === company && actor.line === line &&
    (extension === null ? actor.seesUnassigned === true : actor.extensions?.includes(extension) === true);
}

function reviewOptions(actorName, candidates) {
  return candidates.filter((contact) => contact.visibleTo.includes(actorName)).map((contact) => contact.id);
}

for (const scenario of fixture.cases) {
  test(scenario.id, () => {
    for (const checkpoint of scenario.checkpoints) {
      assert.deepEqual(replay(scenario.events.slice(0, checkpoint.after)).rows, checkpoint.calls);
    }

    const final = replay(scenario.events);
    assert.equal(final.unique, scenario.uniqueEvents);
    assert.equal(final.rejected, scenario.rejectedEvents ?? 0);
    assert.equal(final.conflicts, scenario.conflictingDeliveries ?? 0);
    assert.equal(final.unresolved, scenario.unresolvedSessions ?? 0);
    if (!final.conflicts) {
      assert.deepEqual(replay(scenario.events.toReversed()), final);
    }
  });
}

for (const scenario of fixture.contactCases) {
  test(scenario.id, () => {
    const candidates = matchingContacts(scenario.phone, scenario.phoneType);
    assert.equal(candidates.length === 1 ? candidates[0].id : null, scenario.autoLink);
    if (scenario.reviewer) {
      const options = reviewOptions(scenario.reviewer, candidates);
      assert.deepEqual(options, scenario.options);
      if (scenario.reviewState) {
        assert.equal(options.length > 1 ? 'needs-review' : 'unlinked', scenario.reviewState);
      }
    }
  });
}

for (const scenario of fixture.accessCases) {
  test(`access ${scenario.actor} / ${scenario.extension} / ${scenario.linkContact ?? 'read'}`, () => {
    const actor = fixture.actors[scenario.actor];
    const visible = canView(actor, scenario.extension);
    const options = visible && actor.link
      ? reviewOptions(scenario.actor, matchingContacts('+70000000002', 'russian')) : [];
    assert.equal(visible, scenario.visible);
    assert.deepEqual(options, scenario.options);
    if (scenario.linkContact) {
      assert.equal(visible && actor.link && options.includes(scenario.linkContact), scenario.canLink);
    }
  });
}

for (const scenario of fixture.redactionCases) {
  test(`linked contact projection / ${scenario.actor}`, () => {
    assert.ok(canView(fixture.actors[scenario.actor], scenario.extension));
    const contact = fixture.contacts.find((item) => item.id === scenario.linkedContact);
    const projection = contact.visibleTo.includes(scenario.actor)
      ? { link: contact.id, displayNumber: contact.phone, state: 'linked' }
      : { link: null, displayNumber: null, state: 'unlinked' };
    assert.deepEqual(projection, scenario.projection);
  });
}
