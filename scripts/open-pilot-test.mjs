import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { JSDOM, VirtualConsole } from 'jsdom';

export function openPilot(context, builder) {
  const entry = fileURLToPath(new URL(builder, import.meta.url));
  const html = execFileSync(process.execPath, [entry], { encoding: 'utf8' });
  const errors = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', error => errors.push(error.message));
  const dom = new JSDOM(html, {
    runScripts: 'dangerously', // Only the locally compiled fixture above.
    virtualConsole,
    beforeParse(window) {
      const offline = () => {
        errors.push('Unexpected network request');
        throw new Error('Offline');
      };
      Object.defineProperty(window.navigator, 'mediaDevices', { value: { getUserMedia: offline } });
      window.open = window.fetch = window.XMLHttpRequest = window.WebSocket = window.EventSource = offline;
    },
  });
  context.after(() => dom.window.close());
  const doc = dom.window.document;
  const policy = doc.querySelector('[http-equiv="Content-Security-Policy"]').content;
  for (const directive of ['default-src', 'form-action', 'connect-src', 'base-uri']) {
    assert.ok(policy.includes(directive + " 'none'"));
  }
  for (const type of ['style', 'script']) {
    assert.equal(doc.querySelectorAll(type).length, 1);
    const digest = createHash('sha256').update(doc.querySelector(type).textContent).digest('base64');
    assert.ok(policy.includes(type + "-src 'sha256-" + digest + "'"));
  }

  const root = doc.getElementById('root');
  async function until(condition) {
    for (let attempt = 0; attempt < 100 && !condition(); attempt++) await wait(10);
    assert.deepEqual(errors, []);
    assert.ok(condition());
  }
  async function click(text) {
    const target = () => [...root.querySelectorAll('button')].find(button => !button.disabled && button.textContent === text);
    await until(target);
    target().click();
  }
  return { dom, doc, root, until, click, errors };
}
