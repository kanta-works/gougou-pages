// Run against commission-browser-server.mjs, with an Orca page dedicated to this fixture.
// Usage: node tests/helpers/commission-browser-check.mjs PAGE_ID EVIDENCE_DIRECTORY
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, copyFileSync } from 'node:fs';
import { resolve } from 'node:path';
const [page, destination] = process.argv.slice(2);
assert(page && destination, 'Provide a dedicated Orca page ID and external evidence directory');
const output = resolve(destination);
mkdirSync(output, { recursive: true });
const cli = process.env.ORCA_CLI_COMMAND || 'orca';
const base = 'http://127.0.0.1:4389';
const evidence = [];
function browser(command, ...args) {
  for (let attempt = 0; attempt < 3; attempt++) {
    let raw;
    try {
      raw = execFileSync(cli, ['browser', command, '--page', page, ...args, '--json'], {
        encoding: 'utf8',
        maxBuffer: 16000000,
      });
    } catch (error) {
      if (!error.stdout) throw error;
      raw = error.stdout;
    }
    const response = JSON.parse(raw);
    // Orca explicitly confirms no input was sent for this focus refusal.
    // Retry only the documented single-input commands, never an uncertain mutation.
    if (
      attempt < 2 &&
      ['click', 'fill'].includes(command) &&
      response.error?.code === 'browser_focus_guard_unavailable' &&
      response.error.message.includes('input was not sent')
    )
      continue;
    assert.equal(response.ok, true, JSON.stringify(response));
    return response.result;
  }
}
async function control(data) {
  const response = await fetch(base + '/__test/control', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Connection: 'close' },
    body: JSON.stringify(data),
  });
  assert(response.ok);
}
const readState = async () =>
  (await fetch(base + '/__test/state', { headers: { Connection: 'close' } })).json();
const click = (selector) => browser('click', '--selector', selector);
const evaluate = (expression) => browser('eval', '--expression', expression);
function screen(name) {
  const result = browser('screenshot');
  writeFileSync(resolve(output, name + '-screenshot.json'), JSON.stringify(result, null, 2));
  // Orca returns its screenshot path; retain the original metadata for versions with a different shape.
  const path = result.path || result.screenshotPath;
  if (path) copyFileSync(path, resolve(output, name + '.png'));
}
async function fill({ image, consent = true } = {}) {
  const pageState = browser('goto', '--url', base + '/commission/');
  assert.equal(pageState.title, '插畫委託｜勾勾 gougou');
  const snapshot = browser('snapshot');
  assert(snapshot.snapshot.includes('確認內容'));
  for (const [selector, value] of [
    ['#nickname', 'Synthetic visitor'],
    ['#contact', 'visitor@example.invalid'],
    ['#details', 'Synthetic private commission'],
  ])
    browser('fill', '--selector', selector, '--value', value);
  if (consent) click('#consent');
  if (image) {
    const bytes = Buffer.from(
      await (
        await fetch(base + '/__test/image/' + image, { headers: { Connection: 'close' } })
      ).arrayBuffer(),
    );
    const path = resolve(output, 'fixture-' + image + '.png');
    writeFileSync(path, bytes);
    browser('upload', '--selector', '#image', '--files', path);
  }
}
async function record(name, expected) {
  const state = await readState();
  assert.equal(state.rows.length, expected.rows, name);
  assert.equal(state.files.filter((file) => !file.trashed).length, expected.files, name);
  assert.equal(state.notifications.length, expected.notifications, name);
  assert(state.files.every((file) => file.private && file.owner === 'requests'));
  assert(state.notifications.every((note) => note.recipient === '111'));
  if (expected.status) assert.equal(state.rows[0].notification.status, expected.status);
  const snapshot = browser('snapshot');
  if (expected.text) assert(snapshot.snapshot.includes(expected.text), snapshot.snapshot);
  const ui = evaluate(
    "({receipt:document.querySelector('#receipt')?.textContent,problem:document.querySelector('#problem')?.textContent,blocked:document.querySelector('#blocked')?.textContent,validation:document.querySelector('#image')?.validationMessage,consentMissing:document.querySelector('#consent')?.validity.valueMissing,deskHidden:document.querySelector('#desk')?.hidden})",
  );
  const values = JSON.parse(ui.result);
  if (name === 'over-limit') assert(values.validation.includes('5 MiB'));
  if (name === 'no-consent') assert.equal(values.consentMissing, true);
  if (name === 'non-admin') assert.equal(values.deskHidden, true);
  if (name.startsWith('admin-')) assert.equal(values.deskHidden, false);
  assert(!/vite-error-overlay|Internal Server Error/.test(snapshot.snapshot));
  const consoleLog = browser('console', '--limit', '100');
  assert.equal(consoleLog.entries.length, 0, JSON.stringify(consoleLog));
  if (expected.reject)
    assert.equal(
      state.calls.filter((call) => call.action === 'requests.submit').at(-1)?.result.error.code,
      expected.reject,
    );
  if (state.rows.length && expected.text === '已收到')
    assert(snapshot.snapshot.includes(state.rows[0].receipt));
  const item = { name, expected, state, ui, snapshot, consoleLog };
  evidence.push(item);
  writeFileSync(resolve(output, 'browser-matrix.json'), JSON.stringify(evidence, null, 2));
  screen(name);
  console.log('PASS', name);
}
browser('viewport', '--width', '1280', '--height', '900');
await control({ reset: true });
await fill();
click('#submit');
click('#submit');
await record('no-image', {
  rows: 1,
  files: 0,
  notifications: 1,
  status: 'sent',
  text: '已收到',
});
await control({ reset: true, mode: 'lost-response' });
await fill({ image: 'tiny' });
click('#submit');
click('#submit');
await record('retry-before', {
  rows: 1,
  files: 1,
  notifications: 1,
  status: 'sent',
  text: '尚未收到回覆',
});
click('#submit');
await record('retry-after', {
  rows: 1,
  files: 1,
  notifications: 1,
  status: 'sent',
  text: '已收到',
});
const retry = (await readState()).calls.filter((call) => call.action === 'requests.submit');
assert.equal(retry.length, 2);
assert.equal(retry[0].requestId, retry[1].requestId);
assert.deepEqual(retry[0].result, retry[1].result);
for (const size of ['5242880', '5242881']) {
  await control({ reset: true });
  await fill({ image: size });
  click('#submit');
  if (size === '5242880') {
    click('#submit');
    await record('exact-limit', {
      rows: 1,
      files: 1,
      notifications: 1,
      status: 'sent',
      text: '已收到',
    });
  } else {
    await record('over-limit', { rows: 0, files: 0, notifications: 0 });
    assert.equal((await readState()).calls.length, 0);
  }
}
await control({ reset: true });
await fill({ consent: false });
click('#submit');
await record('no-consent', { rows: 0, files: 0, notifications: 0 });
assert.equal((await readState()).calls.length, 0);
await control({ reset: true });
await fill({ image: 'tiny' });
await control({ close: true });
click('#submit');
click('#submit');
await record('closed-while-filling', {
  rows: 0,
  files: 0,
  notifications: 0,
  reject: 'CLOSED',
  text: '這筆委託尚未送出',
});
await control({ reset: true, mode: 'close-upload' });
await fill({ image: 'tiny' });
click('#submit');
click('#submit');
await record('closed-during-upload', {
  rows: 0,
  files: 0,
  notifications: 0,
  reject: 'CLOSED',
  text: '這筆委託尚未送出',
});
assert.equal((await readState()).files.filter((file) => file.trashed).length, 1);
await control({ reset: true, mode: 'notification-failed' });
await fill({ image: 'tiny' });
click('#submit');
click('#submit');
await record('notification-failed', {
  rows: 1,
  files: 1,
  notifications: 1,
  status: 'failed',
  text: '已收到',
});
await control({ mode: '' });
for (const [id, status] of [
  ['111', '洽談中'],
  ['222', '已接案'],
]) {
  await control({ identity: id });
  browser('goto', '--url', base + '/admin/');
  browser('snapshot');
  click('#login');
  browser('wait', '--selector', '#desk:not([hidden])');
  click('#mail');
  click('#inbox button');
  browser('wait', '--selector', '#detail:not([hidden])');
  browser('select', '--selector', '#progress', '--value', status);
  click('#update');
  await record('admin-' + id, {
    rows: 1,
    files: 1,
    notifications: 1,
    status: 'failed',
    text: status,
  });
  click('#logout');
}
await control({ identity: '333' });
browser('goto', '--url', base + '/admin/');
browser('snapshot');
click('#login');
await record('non-admin', {
  rows: 1,
  files: 1,
  notifications: 1,
  status: 'failed',
  text: '沒有管理權限',
});
const last = browser('snapshot');
assert(!last.snapshot.includes('Synthetic private commission'));
// Keep the earlier case while adding and deleting another from the actual admin dialog.
const retained = (await readState()).rows[0].receipt;
await fill({ image: 'tiny' });
click('#submit');
click('#submit');
const added = (await readState()).rows.find((row) => row.receipt !== retained).receipt;
await control({ identity: '222' });
browser('goto', '--url', base + '/admin/');
browser('snapshot');
click('#login');
browser('wait', '--selector', '#desk:not([hidden])');
click('#mail');
click('#inbox button[data-receipt="' + added + '"]');
browser('wait', '--selector', '#detail:not([hidden])');
click('#delete-request');
click('#confirm-delete');
await record('safe-cleanup', { rows: 1, files: 1, notifications: 2, text: '已刪除委託' });
assert.equal((await readState()).rows[0].receipt, retained);
assert.equal((await readState()).files.filter((file) => file.trashed).length, 1);
click('#logout');
browser('viewport', '--width', '390', '--height', '844', '--mobile');
await control({ reset: true });
await fill();
click('#submit');
click('#submit');
await record('mobile-receipt', {
  rows: 1,
  files: 0,
  notifications: 1,
  status: 'sent',
  text: '已收到',
});
assert.equal(
  JSON.parse(evaluate('document.documentElement.scrollWidth <= innerWidth').result),
  true,
);
const network = browser('network', '--limit', '200');
assert(
  network.entries.every((entry) => !/^https?:/.test(entry.url) || entry.url.startsWith(base + '/')),
  'Unexpected external network request',
);
writeFileSync(
  resolve(output, 'console.json'),
  JSON.stringify(browser('console', '--limit', '100'), null, 2),
);
writeFileSync(resolve(output, 'network.json'), JSON.stringify(network, null, 2));
console.log('Browser matrix complete:', evidence.length);
