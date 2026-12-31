import assert from 'node:assert/strict';
import test from 'node:test';
import { openPilot } from './open-pilot-test.mjs';

test('AI-02 standalone demo uses one local bundle and respects changes to sources and access', async context => {
  const { dom, doc, root, until, click, errors } = openPilot(context, './build-ai-pilot.mjs');
  async function change(select, value) {
    select.value = value;
    select.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    await until(() => !root.querySelector('[aria-label="Черновик ответа"]'));
  }
  await click('Когда встреча?');
  await click('Найти ответ');
  await until(() => root.querySelector('[aria-label="Черновик ответа"]')?.textContent.includes('12 апреля 2030'));
  const [profile, , revision] = root.querySelectorAll('select');
  await change(revision, '2');
  await click('Когда встреча?');
  await click('Найти ответ');
  await until(() => root.querySelector('[aria-label="Источники"]')?.textContent.includes('15 апреля 2030'));
  await change(profile, 'trainee');
  await click('Когда встреча?');
  await click('Найти ответ');
  await until(() => root.textContent.includes('нет ответа'));
  assert.ok(!root.textContent.includes('15 апреля 2030'));
  assert.equal(doc.querySelectorAll('[src],link,iframe,object,embed,a[href]').length, 0);
  assert.deepEqual(errors, []);
});
