import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { createServer as createControlServer } from 'node:http';
import { prepareSyntheticBrowserUi } from './synthetic-browser-ui.mjs';
import { closeCaseBrowserSession, createCaseReadLifecycle, createCaseStartupReadTrace, isCaseBoundaryRead, isNativePdfViewerAsset, createInvoiceTableInitializationCheck, createSessionActivityCheck, observeInvoicePrintPdf } from './case-retirement-browser-lifecycle.mjs';
import { redactChatBrowserDiagnostic } from './chat-browser-read-lifecycle.mjs';

const api = new URL(process.env.CASE_RETIREMENT_API);
assert.equal(api.hostname, '127.0.0.1');
assert.equal(api.protocol, 'http:');
const root = process.env.CASE_RETIREMENT_ROOT;
assert.match(basename(root), /^pp_task_upload_browser_[a-f0-9]{32}$/);
const caseId = Number(process.env.CASE_RETIREMENT_ID);
const port = Number(process.env.CASE_RETIREMENT_PORT);
assert.ok(Number.isSafeInteger(caseId) && caseId > 0);
assert.ok(Number.isSafeInteger(port) && port > 0 && port < 65536);
const flow = process.env.CASE_RETIREMENT_FLOW;
assert.match(flow, /^financial-(invoice|act|contract)-(edit|modal|editor)(-lost)?$/);
const clientId = Number(process.env.CASE_RETIREMENT_CLIENT_ID);
assert.ok(Number.isSafeInteger(clientId) && clientId > 0);
assert.equal(process.env.CASE_RETIREMENT_BOUNDARY, flow.endsWith('-lost') ? 'false' : 'true');
// Use the already installed CLI; never download packages or browsers in this gate.
let cliPath = process.env.CASE_RETIREMENT_CLI;
if (cliPath) {
  assert.ok(isAbsolute(cliPath), 'The configured Playwright CLI path must be absolute.');
} else if (process.platform === 'win32' && process.env.LOCALAPPDATA) {
  const cache = join(process.env.LOCALAPPDATA, 'npm-cache', '_npx');
  for (const entry of (await readdir(cache)).sort()) {
    const packageDir = join(cache, entry, 'node_modules', '@playwright', 'cli');
    try {
      const metadata = JSON.parse(await readFile(join(packageDir, 'package.json'), 'utf8'));
      if (metadata.name === '@playwright/cli' && metadata.version === '0.1.23') {
        cliPath = join(packageDir, metadata.bin['playwright-cli']); break;
      }
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
}
assert.ok(cliPath, 'Provide PAYPLANNER_TEST_PLAYWRIGHT_CLI pointing to an installed Playwright CLI.');
const cliMetadata = JSON.parse(await readFile(join(dirname(cliPath), 'package.json'), 'utf8'));
assert.equal(cliMetadata.name, '@playwright/cli');
assert.equal(cliMetadata.version, '0.1.23', 'Use the CLI version pinned by the browser gate.');
assert.equal(resolve(cliPath), resolve(dirname(cliPath), cliMetadata.bin['playwright-cli']));
const browser = process.env.CASE_RETIREMENT_BROWSER ?? (process.platform === 'win32' ? 'msedge' : 'chrome');
assert.ok(['msedge', 'chrome'].includes(browser), 'Use an installed Edge or Chrome channel.');
const session = `case-retire-${basename(root).slice(-12)}`;
const scenarioPath = join(root, 'financial-browser-scenario.js');
const execute = promisify(execFile);
const sessionDirectory = join(root, 'financial-browser-sessions');
async function cli(...args) {
  const result = await execute(process.execPath, [cliPath, `-s=${session}`, ...args], {
    timeout: 110_000, maxBuffer: 1024 * 1024, windowsHide: true,
    env: { ...process.env, PWTEST_DAEMON_SESSION_DIR: sessionDirectory },
  });
  assert.ok(!result.stdout.includes('### Error'), result.stdout + result.stderr);
  return result.stdout;
}
process.env.VITE_RESTORED_RUNTIME_ISOLATION = 'false';
process.env.VITE_API_URL = new URL('/api', api).href;
const ui = `http://127.0.0.1:${port}`;
let vite;
let openAttempted = false;
let daemonPid;
async function closeFinancialBrowser() {
  if (daemonPid !== undefined) await closeCaseBrowserSession(daemonPid, () => cli('close'));
  else await cli('close');
  openAttempted = false;
}
let control;
let controlUrl;
const phase = name => console.log('PP_FINANCIAL_BROWSER_PHASE ' + name);
function describeFinancialRead(request) {
  const url = new URL(request.url());
  const path = url.pathname.toLowerCase();
  if (/^\/api\/invoices\/\d+\/document$/.test(path)) {
    const format = url.searchParams.get('format');
    return format === 'pdf' || format === 'word' ? 'invoice-document-' + format : 'invoice-document';
  }
  if (/^\/api\/invoices\/\d+\/image-print-defaults$/.test(path)) return 'invoice-print-defaults';
  if (/^\/api\/invoices\/\d+$/.test(path)) return 'invoice-details';
  if (path === '/api/notifications/inbox') return 'notification-inbox';
  if (path.startsWith('/api/notifications/inbox/')) return 'notification-counter-or-settings';
  if (/^\/api\/v2\/cases\/\d+\/activity$/.test(path)) return 'case-activity';
  if (/^\/api\/v2\/cases\/\d+(?:\/|$)/.test(path)) return 'case-read';
  if (path === '/api/form-requirements') return 'form-requirements';
  if (path.startsWith('/api/payments/') || path === '/api/payments') return 'payments';
  return 'other-api-read';
}
try {
  if (process.env.CASE_RETIREMENT_BOUNDARY === 'true') {
    let applied = false;
    control = createControlServer(async (request, response) => {
      if (request.method !== 'POST' || request.url !== '/apply' || applied) {
        response.writeHead(404).end(); return;
      }
      applied = true;
      try {
        await new Promise((resolve, reject) => {
          let input = '';
          const timer = setTimeout(() => finish(new Error('Owned boundary acknowledgement timed out')), 45000);
          const receive = chunk => {
            input += chunk.toString();
            if (input.includes('\n')) finish(input.trim() === 'BOUNDARY_APPLIED' ? null : new Error('Invalid owned boundary acknowledgement'));
          };
          const finish = error => {
            clearTimeout(timer); process.stdin.off('data', receive); process.stdin.pause();
            if (error) reject(error); else resolve();
          };
          process.stdin.on('data', receive);
          console.log('CASE_RETIREMENT_BOUNDARY_READY');
        });
        response.writeHead(200, { 'Content-Type': 'application/json' }).end('{}');
      } catch (error) { response.writeHead(500).end(error.message); }
    });
    await new Promise((resolve, reject) => {
      control.once('error', reject); control.listen(0, '127.0.0.1', resolve);
    });
    controlUrl = `http://127.0.0.1:${control.address().port}/apply`;
  }
  phase('vite-create');
  // Reuse only a fully qualified production artifact; API/data/port remain scenario-owned.
  const browserUi = await prepareSyntheticBrowserUi({ api, port });
  phase('vite-listen');
  vite = await browserUi.startPreview();
  assert.equal(vite.config.isProduction, true, 'The financial browser must qualify production React behavior.');
  assert.equal(vite.config.env.DEV, false, 'The release browser must not use development-only mount effects.');
  phase('cli-open');
  openAttempted = true;
  const openResult = await cli('open', 'about:blank', '--browser', browser);
  const opened = new RegExp(`^### Browser \`${session}\` opened with pid ([1-9]\\d*)\\.\\r?$`, 'm').exec(openResult);
  assert.ok(opened, 'Financial browser did not confirm an owned session: ' + openResult);
  daemonPid = Number(opened[1]);
  assert.ok(Number.isSafeInteger(daemonPid));
  phase('cli-goto');
  await cli('goto', ui + '/cases/' + caseId);
  phase('cli-snapshot');
  await cli('snapshot');
  const settings = JSON.stringify({ api: api.origin, ui, caseId, clientId, flow, controlUrl,
    downloadPath: join(root, 'financial-browser-download.html'), printRoot: root,
    email: process.env.CASE_RETIREMENT_EMAIL, password: process.env.CASE_RETIREMENT_PASSWORD });
  phase('scenario');
  await writeFile(scenarioPath, String.raw`async (page) => {
    const settings = ${settings};
    const isSessionActivity = (${createSessionActivityCheck})(page, settings.api);
    const check = (value, message) => { if (!value) throw new Error(message); };
    const checkpoint = name => page.evaluate(value => { globalThis.__ppFinancialGatePhase = value; }, name);
    await checkpoint('started');
    // Wait for response bodies and the next render frame, using the same
    // five-second budget. Periodic inbox refreshes need no artificial quiet gap.
    const reads = (${createCaseReadLifecycle})(page,
      request => (${isCaseBoundaryRead})(request, settings.api, settings.caseId), 5000, (${describeFinancialRead}));
    const initialReads = (${createCaseReadLifecycle})(page,
      request => (${isCaseBoundaryRead})(request, settings.api, settings.caseId), 45000);
    const startupTrace = (${createCaseStartupReadTrace})(page, settings.api, settings.caseId);
    const kind = settings.flow.split('-')[1]; const modal = settings.flow.split('-')[2] === 'modal'; const lost = settings.flow.endsWith('-lost');
    const editor = settings.flow.split('-')[2] === 'editor';
    let firstHandled; const first = new Promise(resolve => { firstHandled = resolve; });
    const path = '/api/v2/cases/' + settings.caseId + '/work-order/create-' + kind;
    const keys = []; const outside = []; const errors = []; const unexpectedWrites = [];
    let printingInvoice = false;
    let otherWrites = 0; let invoiceId = 0; let checkingInvoiceCard = false; let tablePreferenceWrites = 0; let invoicePrintWrites = 0;
    let openingInvoiceCard = false; let invoiceViewRequests = 0;
    const observeTab = tab => {
      tab.setDefaultTimeout(45000);
      tab.on('pageerror', error => errors.push(error.message));
      tab.on('console', message => {
        if (message.type() !== 'error') return;
        const expectedPending = message.location().url === settings.api + path && (lost ? /Failed to fetch|net::ERR_FAILED|Failed to load resource/.test(message.text()) : message.text().includes('503'));
        if (!expectedPending) errors.push(message.text());
      });
    };
    observeTab(page);
    let invoiceActivity = () => false;
    let initializesTable = () => false;
    await page.context().route('**/*', async route => {
      const request = route.request(); const url = new URL(request.url());
      if ((${isNativePdfViewerAsset})(request, printingInvoice)) return route.continue();
      if (![settings.api, settings.ui].includes(url.origin)) { outside.push(url.origin); return route.abort(); }
      if (url.origin === settings.api && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method())
        && !isSessionActivity(request) && !invoiceActivity(request)
        && !['/api/auth/login', '/api/user-activity', '/api/user-activity/heartbeat', '/api/notifications/mark-read',
          '/api/v2/cases/' + settings.caseId + '/activity'].includes(url.pathname)) {
        if (openingInvoiceCard && request.method() === 'POST' && url.pathname === '/api/invoices/' + invoiceId + '/viewed') {
          invoiceViewRequests++;
        } else if (checkingInvoiceCard && request.method() === 'POST' && url.pathname === '/api/invoices/' + invoiceId + '/print') {
          invoicePrintWrites++;
        } else if (checkingInvoiceCard && initializesTable(request)) {
          tablePreferenceWrites++;
        } else if (url.pathname !== path && !url.pathname.startsWith('/hubs/')) {
          otherWrites++; unexpectedWrites.push(request.method() + ' ' + url.pathname);
        }
      }
      if (url.pathname !== path || request.method() !== 'POST') return route.continue();
      const key = request.headers()['x-upload-key'];
      check(/^[a-f0-9-]{36}$/i.test(key), 'Financial generation key is missing'); keys.push(key);
      check(keys.length === 1, 'Unexpected automatic financial generation');
      const response = await route.fetch();
      check(response.status() === (lost ? 201 : 503), 'Unexpected financial result at copy boundary: ' + response.status());
      const result = await response.json();
      if (lost) {
        check(result.documentId > 0 && result.amount === 35, 'Lost acknowledgement has no complete financial result');
        if (kind === 'invoice') invoiceId = result.paymentId;
        await route.abort('failed');
      } else {
        check(result.status === 'pending', 'Financial pending response lost its state');
        await route.fulfill({ response });
      }
      firstHandled();
    });
    const loginEmail = page.getByLabel('Email', { exact: true });
    await loginEmail.waitFor({ state: 'visible' });
    await checkpoint('login-read-boundary');
    await initialReads.drain('client-navigation');
    await checkpoint('login-fields');
    await loginEmail.fill(settings.email);
    await page.locator('input[type="password"]').fill(settings.password);
    await page.getByRole('button', { name: 'Войти', exact: true }).click();
    await loginEmail.waitFor({ state: 'hidden' });
    await checkpoint('authenticated');
    await page.getByRole('button', { name: 'Заказ-наряд', exact: true }).waitFor();
    try {
      await initialReads.drain('document-tab');
    } catch (error) {
      if (error && typeof error.message === 'string')
        error.message += '\nFINANCIAL_STARTUP_READS ' + JSON.stringify(startupTrace.snapshot());
      throw error;
    } finally {
      initialReads.dispose();
      startupTrace.dispose();
    }
    await page.getByRole('button', { name: 'Заказ-наряд', exact: true }).click();
    const buttonName = kind === 'invoice' ? 'Создать счет' : kind === 'act' ? 'Создать акт' : 'Создать договор';
    const createButton = page.getByRole('button', { name: buttonName, exact: true });
    await createButton.click(); await first;
    await page.waitForFunction(name => [...document.querySelectorAll('button')]
      .some(button => button.textContent.trim() === name && !button.disabled), buttonName);
    await page.waitForFunction(() => JSON.parse(sessionStorage.getItem('pp.case-document-upload-attempts.v1'))?.length === 1);
    const accepted = await page.evaluate(() => JSON.parse(sessionStorage.getItem('pp.case-document-upload-attempts.v1')));
    check(accepted[0].key === keys[0], 'Pending financial request lost its identity');
    let card = page;
    if (modal) {
      await reads.drain('client-navigation');
      // Opening the cases tab unmounts the client profile and cancels its form-rule request.
      const [requirements] = await Promise.all([
        page.waitForResponse(response => {
          const url = new URL(response.url());
          return url.origin === settings.api && url.pathname === '/api/form-requirements'
            && url.searchParams.get('section') === 'clients' && response.request().method() === 'GET';
        }),
        page.goto(settings.ui + '/clients/' + settings.clientId, { waitUntil: 'domcontentloaded' }),
      ]);
      check(requirements.ok() && await requirements.finished() === null, 'Client profile form rules must finish before opening cases');
      await page.locator('main').getByRole('button', { name: 'Дела', exact: true }).click();
      await page.getByRole('button', { name: 'Редактировать дело Synthetic financial browser case', exact: true }).click();
      card = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: 'Дело', exact: true }) });
      await card.waitFor();
      await card.getByRole('textbox', { name: 'Стратегия и план действий', exact: true }).fill('Unsaved financial strategy');
    } else if (editor) {
      await page.getByRole('button', { name: 'Редактировать дело', exact: true }).click();
      await page.getByRole('textbox', { name: 'Стратегия и план действий', exact: true }).fill('Unsaved financial strategy');
    } else await page.getByRole('button', { name: 'Документы', exact: true }).click();
    const pendingName = card.getByText(new RegExp('case-' + settings.caseId + '-' + kind + '-[0-9]+\\.html')).first();
    if (!(editor && lost)) await pendingName.waitFor();
    check(keys.length === 1, 'Opening document state started another financial request');
    if (!lost) {
      const boundary = await page.request.post(settings.controlUrl);
      check(boundary.ok(), 'Owned financial worker boundary failed');
    }
    await page.waitForFunction(() => sessionStorage.getItem('pp.case-document-upload-attempts.v1') === null);
    check(keys.length === 1, 'Copy completion started another financial request');
    if (modal || editor) check(await card.getByRole('textbox', { name: 'Стратегия и план действий', exact: true }).inputValue()
      === 'Unsaved financial strategy', 'Financial publication lost unsaved fields');
    if (editor) {
      await page.getByRole('button', { name: 'Отмена', exact: true }).first().click();
      if (kind === 'invoice') {
        await page.waitForFunction(() => [...document.querySelectorAll('button')]
          .some(button => button.textContent.trim() === 'Создать счет' && button.disabled));
        check(await createButton.isDisabled(), 'Published invoice left its work order action enabled after editing');
      }
      await page.getByRole('button', { name: 'Документы', exact: true }).click();
    }
    const downloadButton = card.getByRole('button', { name: new RegExp((modal ? '^Скачать case-' : '^Скачать документ case-') + settings.caseId + '-' + kind + '-[0-9]+\\.html$') });
    if (!modal) {
      const actionsButton = card.getByRole('button', { name: new RegExp('^Сведения и действия документа case-' + settings.caseId + '-' + kind + '-[0-9]+[.]html$') });
      await actionsButton.click();
      check(await actionsButton.getAttribute('aria-expanded') === 'true', 'The generated document actions must be expanded before downloading');
    }
    await downloadButton.waitFor();
    const downloadEvent = page.waitForEvent('download'); await downloadButton.click();
    const download = await downloadEvent;
    const downloadFailure = await download.failure();
    const downloadFailureKind = downloadFailure === null ? 'none'
      : downloadFailure === 'canceled' ? 'canceled'
      : /^(?:net::)?ERR_[A-Z_]+$/.test(downloadFailure) ? downloadFailure : 'other';
    check(downloadFailure === null, 'Financial document download failed: ' + downloadFailureKind);
    await download.saveAs(settings.downloadPath);
    await reads.drain('browser-close');
    const printProofs = [];
    if (kind === 'invoice' && editor && lost) {
      check(Number.isSafeInteger(invoiceId) && invoiceId > 0, 'Invoice identity is missing');
      // Replacing the case document can abort a periodic inbox read started just after
      // the boundary. Leave the editor running and verify both tabs before closing them.
      const invoiceTab = await page.context().newPage();
      observeTab(invoiceTab);
      invoiceActivity = (${createSessionActivityCheck})(invoiceTab, settings.api);
      initializesTable = (${createInvoiceTableInitializationCheck})(invoiceTab, settings.api);
      const invoiceReads = (${createCaseReadLifecycle})(invoiceTab,
        request => (${isCaseBoundaryRead})(request, settings.api, settings.caseId), 5000, (${describeFinancialRead}));
      checkingInvoiceCard = true;
      openingInvoiceCard = true;
      const viewResponseReady = invoiceTab.waitForResponse(response => {
        const url = new URL(response.url());
        return url.origin === settings.api && url.pathname === '/api/invoices/' + invoiceId + '/viewed'
          && response.request().method() === 'POST';
      });
      const [viewResponse] = await Promise.all([
        viewResponseReady,
        invoiceTab.goto(settings.ui + '/invoices/' + invoiceId, { waitUntil: 'domcontentloaded' }),
      ]);
      openingInvoiceCard = false;
      check(invoiceViewRequests === 1, 'Opening the invoice must issue exactly one view check');
      check(viewResponse.status() === 200 && await viewResponse.json() === false,
        'Viewing an invoice must leave the default counter mode unrecorded');
      await invoiceTab.getByRole('button', { name: /^Печать/ }).waitFor();
      await invoiceTab.evaluate((${observeInvoicePrintPdf}), settings.api + '/api/invoices/' + invoiceId + '/print');
      // Record the exact PDF passed to the popup and forward the real native print call.
      await invoiceTab.evaluate(() => {
        const open = window.open;
        const createObjectURL = URL.createObjectURL.bind(URL);
        globalThis.__ppInvoicePrint = { pdf: null, urls: [], calls: 0 };
        URL.createObjectURL = blob => {
          const href = createObjectURL(blob);
          if (blob.type === 'application/pdf') globalThis.__ppInvoicePrint.pdf = { blob, href };
          return href;
        };
        window.open = function (...args) {
          const popup = open.apply(window, args);
          if (!popup) return popup;
          // document.open() clears listeners while the loading message is written.
          const close = popup.document.close.bind(popup.document);
          popup.document.close = () => {
            close();
            popup.document.addEventListener('load', event => {
              const frame = event.target;
              if (frame.tagName !== 'IFRAME' || !frame.src.startsWith('blob:')) return;
              const viewer = frame.contentWindow;
              const print = viewer.print.bind(viewer);
              viewer.print = () => {
                globalThis.__ppInvoicePrint.calls++;
                globalThis.__ppInvoicePrint.urls.push(frame.src);
                return print();
              };
            }, true);
          };
          return popup;
        };
      });
      const confirmImages = async (signed, label) => {
        const dialog = invoiceTab.getByRole('dialog', { name: 'Изображения в документе', exact: true });
        await dialog.waitFor();
        check(await dialog.getByRole('checkbox', { name: 'Логотип', exact: true }).isChecked(), 'Logo choice was lost');
        check(await dialog.getByRole('checkbox', { name: 'Печать', exact: true }).isChecked() === signed, 'Seal choice was lost');
        check(await dialog.getByRole('checkbox', { name: 'Подпись', exact: true }).isChecked() === signed, 'Signature choice was lost');
        await dialog.getByRole('button', { name: label, exact: true }).click();
        await dialog.waitFor({ state: 'hidden' });
      };
      printingInvoice = true;
      for (const signed of [false, true]) {
        await invoiceTab.getByRole('button', { name: /^Печать/ }).click();
        const responseReady = invoiceTab.waitForResponse(response => {
          const url = new URL(response.url());
          return url.origin === settings.api && url.pathname === '/api/invoices/' + invoiceId + '/print'
            && response.request().method() === 'POST';
        });
        const popupReady = invoiceTab.waitForEvent('popup');
        await invoiceTab.getByRole('button', { name: signed ? 'С подписью и печатью' : 'Без подписи и печати', exact: true }).first().click();
        await confirmImages(signed, 'Печатать');
        const popup = await popupReady;
        const response = await responseReady;
        check(response.status() === 200, 'Live invoice print failed: HTTP ' + response.status());
        const options = new URL(response.url()).searchParams;
        check(options.get('includeLogo') === 'true' && options.get('includeSeal') === String(signed)
          && options.get('includeSignature') === String(signed), 'Incorrect print variant');
        check(options.get('format') === 'pdf', 'Print did not request PDF');
        check(response.headers()['content-type']?.startsWith('application/pdf'), 'Print did not return a PDF');
        const pdf = await response.body();
        check(pdf.subarray(0, 5).toString() === '%PDF-' && pdf.length > 1000, 'Invoice print produced no PDF');
        await invoiceTab.waitForFunction(expected => globalThis.__ppInvoicePrint.calls === expected, printProofs.length + 1);
        const downloadReady = invoiceTab.waitForEvent('download');
        const printDestinationVerified = await invoiceTab.evaluate(() => {
          const { pdf, urls } = globalThis.__ppInvoicePrint;
          if (!pdf || urls.at(-1) !== pdf.href) return false;
          const anchor = document.createElement('a');
          anchor.href = pdf.href;
          anchor.download = 'invoice-print.pdf';
          anchor.click();
          return true;
        });
        check(printDestinationVerified, 'Native print did not use the prepared PDF');
        const printFile = await downloadReady;
        check(await printFile.failure() === null, 'Could not capture the printed PDF');
        await printFile.saveAs(settings.printRoot + '/invoice-print-' + (signed ? 'signed' : 'plain') + '.pdf');
        const digest = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', pdf));
        const sha256 = [...digest].map(value => value.toString(16).padStart(2, '0')).join('');
        printProofs.push({ signed, nativePrintCalls: 1, sha256 });
        await popup.close();
      }
      printingInvoice = false;
      for (const format of ['PDF', 'Word']) {
        await invoiceTab.getByRole('button', { name: /^Скачать$/ }).click();
        const ready = invoiceTab.waitForEvent('download');
        await invoiceTab.getByRole('button', { name: 'Счет: ' + format + ' без подписи и печати', exact: true }).click();
        await confirmImages(false, 'Скачать ' + format);
        const file = await ready;
        check(await file.failure() === null, 'Invoice ' + format + ' download failed');
        check(file.suggestedFilename().endsWith(format === 'PDF' ? '.pdf' : '.docx'), 'Invoice download format mismatch');
        await file.saveAs(settings.printRoot + '/invoice-download-' + format.toLowerCase() + (format === 'PDF' ? '.pdf' : '.docx'));
      }
      check(invoicePrintWrites === 2, 'Invoice print did not use exactly two explicit preparation requests');
      await invoiceReads.drain('browser-close');
      await invoiceTab.close();
      invoiceReads.dispose();
    }
    await reads.drain('browser-close');
    check(otherWrites === 0, 'Financial generation caused another business write: ' + otherWrites + ' ' + unexpectedWrites.join(', '));
    check(tablePreferenceWrites <= 1, 'Invoice table preferences were written repeatedly');
    check(outside.length === 0, 'Browser called an external host');
    check(errors.length === 0, 'Browser errors: ' + errors.join('; '));
    reads.dispose();
    return 'CASE_RETIREMENT_BROWSER_OK ' + JSON.stringify({ flow: settings.flow, posts: keys.length,
      ...(printProofs.length ? { printProofs } : {}) });
  }`, { mode: 0o600 });
  const result = await cli('run-code', '--filename', scenarioPath);
  assert.ok(result.includes('CASE_RETIREMENT_BROWSER_OK'), result);
  phase('browser-close');
  await closeFinancialBrowser();
  if (flow === 'financial-invoice-editor-lost') {
    const lines = result.split(/\r?\n/);
    const resultIndex = lines.indexOf('### Result');
    assert.ok(resultIndex >= 0, 'The native print scenario has no structured result.');
    const message = JSON.parse(lines[resultIndex + 1]);
    assert.equal(typeof message, 'string');
    const marker = 'CASE_RETIREMENT_BROWSER_OK ';
    assert.ok(message.startsWith(marker));
    const browserProof = JSON.parse(message.slice(marker.length));
    assert.equal(browserProof.printProofs.length, 2);
    assert.deepEqual(browserProof.printProofs.map(proof => proof.signed), [false, true]);
    assert.ok(browserProof.printProofs.every(proof => proof.nativePrintCalls === 1));
    for (const proof of browserProof.printProofs) {
      const name = 'invoice-print-' + (proof.signed ? 'signed' : 'plain') + '.pdf';
      assert.equal(createHash('sha256').update(await readFile(join(root, name))).digest('hex'), proof.sha256);
    }
    const artifactDirectory = process.env.PAYPLANNER_TEST_PRINT_ARTIFACT_ROOT;
    if (artifactDirectory) assert.ok(isAbsolute(artifactDirectory));
    const inspected = await execute(process.env.PAYPLANNER_TEST_PDF_PYTHON ?? (process.platform === 'win32' ? 'python' : 'python3'),
      ['-I', '-X', 'utf8', resolve('scripts/verify-invoice-print-artifacts.py'), '--root', root,
        ...(artifactDirectory ? ['--render-directory', artifactDirectory] : [])],
      { timeout: 30_000, maxBuffer: 1024 * 1024, windowsHide: true });
    const pdfProof = JSON.parse(inspected.stdout);
    assert.equal(pdfProof.qualified, true);
    assert.equal(pdfProof.files.length, 3);
    const proof = JSON.stringify({ schemaVersion: 2, browser: browserProof.printProofs, pdf: pdfProof }, null, 2);
    await writeFile(join(root, 'invoice-print-validation.json'), proof, { flag: 'wx', mode: 0o600 });
    if (artifactDirectory) await writeFile(join(artifactDirectory, 'invoice-print-validation.json'), proof, { flag: 'wx', mode: 0o600 });
    phase('pdf-verified');
  }
  console.log(result);
} catch (error) {
  const safe = value => redactChatBrowserDiagnostic(value,
    [process.env.CASE_RETIREMENT_PASSWORD, process.env.CASE_RETIREMENT_EMAIL]).slice(0, 16000);
  const diagnostic = safe(JSON.stringify({ message: error.message, code: error.code,
    signal: error.signal, killed: error.killed, stdout: error.stdout, stderr: error.stderr }));
  console.error(diagnostic);
  if (openAttempted && daemonPid !== undefined) {
    try {
      console.error(safe(await cli('run-code', 'async page => page.evaluate(() => ({ phase: globalThis.__ppFinancialGatePhase ?? "not-started", visibility: document.visibilityState, focused: document.hasFocus() }))')));
      console.error(safe(await cli('snapshot')));
      console.error(safe(await cli('console', 'error')));
    } catch (inspectionError) {
      console.error(safe('Financial failure inspection: ' + inspectionError.message));
    }
  }
  throw new Error(diagnostic);
} finally {
  phase('browser-close');
  try { if (openAttempted) await closeFinancialBrowser(); }
  finally {
    phase('vite-close');
    try { if (vite) await vite.close(); }
    finally {
      phase('control-close');
      try { if (control) await new Promise((resolve, reject) => control.close(error => error ? reject(error) : resolve())); }
      finally {
        phase('stdin-close');
        if (control) process.stdin.destroy();
        await rm(scenarioPath, { force: true });
      }
    }
  }
}
phase('done');
await new Promise(setImmediate);
const remainingResources = Object.create(null);
for (const resource of process.getActiveResourcesInfo()) remainingResources[resource] = (remainingResources[resource] ?? 0) + 1;
await writeFile(join(root, 'financial-shutdown-resources.json'), JSON.stringify(remainingResources));
