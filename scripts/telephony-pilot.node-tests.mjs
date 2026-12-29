import assert from 'node:assert/strict';
import test from 'node:test';
import { openPilot } from './open-pilot-test.mjs';

test('CNT-04/05 offline call desk offers a single follow-up, never dials or opens a recording', async context => {
  const { doc, root, until, click, errors } = openPilot(context, './build-telephony-pilot.mjs');
  const has = text => root.textContent.includes(text);
  await click('Показать входящий звонок');
  await until(() => has('Мария Лесная'));
  await click('Нет ответа на одной линии');
  await until(() => has('Задача пока не нужна'));
  assert.ok(has('Перезвонить · 0'));
  await click('Подтвердить пропущенный');
  await until(() => has('Перезвонить · 1'));
  await click('Повторить последнее событие');
  await click('Начать исходящий вызов');
  await click('Абонент ответил');
  await click('Завершить вызов');
  await click('Проверить доступ к записи');
  await until(() => has('Доступ подтверждён'));
  assert.ok(has('Перезвонить · 1') && has('История · 2'));
  doc.querySelector('input[type=checkbox]').click();
  await until(() => !has('Мария Лесная') && !has('Доступ подтверждён'));
  assert.equal(doc.querySelectorAll('[src],link,iframe,object,embed,a[href],audio,video').length, 0);
  assert.deepEqual(errors, []);
});
