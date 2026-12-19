import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

const gs = ['Web', 'Storage', 'Auth', 'Images', 'Requests', 'Notifications']
  .map((name) =>
    readFileSync(new URL('../backend/apps-script/' + name + '.gs', import.meta.url), 'utf8'),
  )
  .join('\n');
const image = {
  type: 'image/png',
  data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
};
const letter = (extra = {}) => ({
  requestId: randomUUID(),
  name: '  測試者 ',
  contact: 'test@example.com',
  details: '畫一隻小狗',
  consent: true,
  ...extra,
});

function iterator(items) {
  return { hasNext: () => items.length > 0, next: () => items.shift() };
}

// 在隔離環境跑 Web 入口與實際委託程式，僅替換試算表、身分和雲端服務。
function setup(settings = {}) {
  const tables = { Settings: new Map(), Requests: new Map(), History: new Map() };
  const props = new Map(Object.entries(settings));
  const files = new Map();
  const hooks = {};
  const sent = [];
  let locked = false;
  const folder = {
    getId: () => 'requests',
    getFiles: () => iterator([...files.values()].filter((file) => !file.trashed)),
    createFile(blob) {
      assert.equal(locked, false, '上傳時不可持有跨請求鎖');
      const id = randomUUID();
      const file = {
        parent: folder,
        shared: false,
        trashed: false,
        created: new Date(),
        blob,
        getBlob: () => file.blob,
        getId: () => id,
        getName: () => blob.name,
        getSize: () => blob.getBytes().length,
        getMimeType: () => blob.type,
        getParents: () => iterator([file.parent]),
        getDateCreated: () => file.created,
        getSharingAccess: () => (file.shared ? 'ANYONE' : 'PRIVATE'),
        getEditors: () => [],
        getViewers: () => [],
        isTrashed: () => file.trashed,
        setTrashed(value) {
          file.trashed = value;
        },
      };
      files.set(id, file);
      const hook = hooks.upload;
      delete hooks.upload;
      hook?.();
      return file;
    },
  };
  const app = {
    DriveApp: { getFileById: (id) => files.get(id), Access: { PRIVATE: 'PRIVATE' } },
    UrlFetchApp: {
      fetch(url, options) {
        // 發送例外會被收件流程攔下，先記錄發送當刻的狀態，待 API 回覆後才斷言。
        sent.push({ url, options, locked, receipts: [...tables.Requests.keys()] });
        if (hooks.fetch) return hooks.fetch(url, options);
        const payload =
          typeof options.payload === 'string' ? JSON.parse(options.payload) : options.payload;
        const result = {
          message_id: sent.length,
          chat: { id: Number(payload.chat_id), type: 'private' },
          ...(payload.document
            ? { document: { file_id: 'test-file' }, caption: payload.caption }
            : { text: payload.text }),
        };
        return {
          getResponseCode: () => 200,
          getContentText: () => JSON.stringify({ ok: true, result }),
        };
      },
    },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (key) => props.get(key) || null,
        setProperty: (key, value) => props.set(key, value),
      }),
    },
    Utilities: {
      base64Decode: (value) => new Int8Array(Buffer.from(value, 'base64')),
      base64Encode: (bytes) => Buffer.from(bytes).toString('base64'),
      newBlob: (bytes, type, name) => ({ getBytes: () => bytes, type, name }),
    },
  };
  vm.runInNewContext(gs, app);
  Object.assign(app, {
    privateFolder_(kind) {
      assert.equal(kind, 'requests');
      return folder;
    },
    readRow_: (table, key) => structuredClone(tables[table].get(key) ?? null),
    sheetRows_: (table) => [...tables[table]].map(([key, data]) => ({ key, data })),
    writeRow_(table, key, data) {
      assert(locked, '所有寫入均須持鎖');
      hooks.before?.(table);
      tables[table].set(key, JSON.parse(JSON.stringify(data)));
      hooks.after?.(table);
    },
    requireAdmin_(token) {
      app.requireValue_(token === 'valid', '請先登入。', 'AUTH');
      return { id: '100', expiresAt: Date.now() + 60000 };
    },
    digest_: (value) => createHash('sha256').update(value).digest('base64url'),
    randomKey_: () => randomUUID().replaceAll('-', ''),
    lock_(fn) {
      assert(!locked);
      locked = true;
      try {
        return fn();
      } finally {
        locked = false;
      }
    },
  });
  function call(action, payload = {}, token) {
    const result = JSON.parse(app.callApi(JSON.stringify({ action, payload, token })));
    if (!result.ok) throw new Error(result.error.code);
    return result.data;
  }
  const admin = (action, payload) => call('admin.' + action, payload, 'valid');
  const set = (open, revision) => admin('commission.set', { open, revision });
  const submit = (payload) => call('requests.submit', payload);
  return { app, tables, files, hooks, call, admin, set, submit, sent };
}

const botId = '123456789';
const botToken = botId + ':' + 'x'.repeat(35);
const recipient = '765432101';
const site = 'https://gougou.example.invalid/';

function setupTelegram(overrides = {}) {
  return setup({
    ADMIN_TELEGRAM_IDS: recipient,
    TELEGRAM_NOTIFY_USER_IDS: recipient,
    TELEGRAM_CLIENT_ID: botId,
    TELEGRAM_BOT_TOKEN: botToken,
    SITE_URL: site,
    ...overrides,
  });
}

function telegramPayload(attempt, method, receipt) {
  assert.equal(attempt.locked, false);
  assert.deepEqual(attempt.receipts, [receipt]);
  assert.equal(attempt.url, 'https://api.telegram.org/bot' + botToken + '/' + method);
  const { method: verb, payload, followRedirects, muteHttpExceptions } = attempt.options;
  assert.equal(verb.toLowerCase(), 'post');
  assert.equal(followRedirects, false);
  assert.equal(muteHttpExceptions, true);
  const data = method === 'sendMessage' ? JSON.parse(payload) : payload;
  assert.equal(String(data.chat_id), recipient);
  assert.equal(String(data.protect_content), 'true');
  assert.equal(data.parse_mode, undefined);
  return data;
}

function checkTelegramText(text, data, receipt) {
  for (const part of [
    '勾勾',
    receipt,
    data.name.trim(),
    data.contact,
    data.details,
    site + 'admin/',
  ])
    assert(text.includes(part), '通知缺少 ' + part);
  assert(!text.includes(data.requestId));
}

test('預設關閉，未登入不能管理。開關和案件狀態都有版本檢查', () => {
  const { call, set, submit, admin } = setup();
  assert.deepEqual(call('commission.status'), { open: false, revision: 0 });
  assert.throws(() => submit(letter()), /CLOSED/);
  for (const action of ['commission.set', 'requests.list', 'requests.get', 'requests.update'])
    assert.throws(() => call('admin.' + action, { open: true, revision: 0 }), /AUTH/);
  assert.throws(() => set('true', 0), /VALIDATION/);
  assert.deepEqual(set(true, 0), { open: true, revision: 1 });
  assert.throws(() => set(false, 0), /CONFLICT/);
  const { receipt } = submit(letter());
  assert.throws(
    () => admin('requests.update', { receipt, status: '已付款', revision: 1 }),
    /VALIDATION/,
  );
  const change = { receipt, status: '洽談中', revision: 1 };
  const updated = admin('requests.update', change);
  assert.equal(updated.status, change.status);
  assert.equal(updated.revision, 2);
  assert.throws(() => admin('requests.update', change), /CONFLICT/);
});

test('同編號同內容重試取得相同回執。關單後仍可查收先前回執，不會重複入件', () => {
  const { set, submit, tables, admin } = setup();
  set(true, 0);
  const data = letter({ image, details: '=文字\n<img> 測試' });
  const result = submit(data);
  assert.deepEqual(Object.keys(result), ['receipt']);
  assert.match(result.receipt, /^GG-[\w-]{20}$/);
  set(false, 1);
  assert.deepEqual(submit(data), result);
  assert.throws(() => submit({ ...data, details: '改動' }), /CONFLICT/);
  assert.throws(() => submit({ ...data, image: undefined }), /CONFLICT/);
  assert.equal(tables.Requests.size, 1);
  const [summary] = admin('requests.list').requests;
  assert.equal(summary.name, '測試者');
  assert.equal(summary.hasImage, true);
  assert.equal(summary.status, '待查看');
  for (const field of ['contact', 'details', 'image', 'fingerprint'])
    assert(!Object.hasOwn(summary, field));
  const detail = admin('requests.get', result);
  assert.equal(detail.details, data.details);
  assert.deepEqual(detail.image, image);
});

test('拒絕超長、空白、型別錯誤、機器人欄位、缺少同意及偽造圖片', () => {
  const { set, submit, files, tables } = setup();
  set(true, 0);
  for (const bad of [
    { requestId: 'fake' },
    { name: ' ' },
    { contact: [] },
    { details: 42 },
    { name: 'a'.repeat(41) },
    { contact: 'b'.repeat(121) },
    { details: 'c'.repeat(1501) },
    { consent: 'true' },
    { consent: undefined },
    { website: 'spam' },
    { image: null },
    { image: { data: 'test', type: 'image/webp' } },
    { image: { ...image, type: 'image/jpeg' } },
    { image: { ...image, data: image.data + '=' } },
    { image: { ...image, data: 'a'.repeat(4 * Math.ceil((5 * 1024 * 1024 + 4) / 3)) } },
    { image: { ...image, data: Buffer.from('<svg onload="alert(1)"/>').toString('base64') } },
  ])
    assert.throws(() => submit(letter(bad)), /VALIDATION/);
  assert.equal(files.size, 0);
  assert.equal(tables.Requests.size, 0);
});

test('附件上傳途中關單，或關單後重開，不收舊投件並移除暫存', () => {
  for (const reopen of [false, true]) {
    const { hooks, set, submit, tables, files, sent } = setupTelegram();
    set(true, 0);
    hooks.upload = () => {
      set(false, 1);
      if (reopen) set(true, 2);
    };
    assert.throws(() => submit(letter({ image, telegramConsent: true })), /CLOSED/);
    assert.equal(tables.Requests.size, 0);
    assert.equal([...files.values()][0].trashed, true);
    assert.equal(sent.length, 0);
  }
});

test('兩次投件同時上傳只保留一張。變更分享、目錄、內容或刪除後無法讀取', () => {
  const { hooks, set, submit, admin, tables, files, sent } = setupTelegram();
  set(true, 0);
  const data = letter({ image, telegramConsent: true });
  let duplicate;
  hooks.upload = () => {
    duplicate = submit(data);
  };
  const result = submit(data);
  assert.deepEqual(result, duplicate);
  assert.equal(tables.Requests.size, 1);
  const active = [...files.values()].filter((f) => !f.trashed);
  assert.equal(active.length, 1);
  const file = active[0];
  assert.equal(sent.length, 1);
  assert.equal(tables.Requests.get(result.receipt).notification.status, 'sent');
  const payload = telegramPayload(sent[0], 'sendDocument', result.receipt);
  const { caption, document } = payload;
  checkTelegramText(caption, data, result.receipt);
  assert(!caption.includes(file.getId()));
  assert.equal(document.name, result.receipt + '.png');
  assert.equal(String(payload.disable_notification), 'false');
  assert.deepEqual(Buffer.from(document.getBytes()), Buffer.from(image.data, 'base64'));
  for (const bad of [
    { shared: true },
    { trashed: true },
    { parent: { getId: () => 'works' } },
    { blob: { getBytes: () => [1] } },
  ]) {
    const original = { ...file };
    Object.assign(file, bad);
    assert.throws(() => admin('requests.get', result), /CONFIG|VALIDATION/);
    Object.assign(file, original);
  }
});

test('試算表回應中斷後只清理已滿一天且沒有入件紀錄的暫存', () => {
  const { app, files, hooks, set, submit, tables } = setup();
  set(true, 0);
  hooks.before = () => {
    throw new Error('寫入前中斷');
  };
  assert.throws(() => submit(letter({ image })), /SERVER/);
  delete hooks.before;
  const data = letter({ image });
  hooks.after = () => {
    throw new Error('寫入後中斷');
  };
  assert.throws(() => submit(data), /SERVER/);
  delete hooks.after;
  const { receipt } = submit(data);
  assert.equal(tables.Requests.size, 1);
  const saved = files.get(tables.Requests.get(receipt).image.id);
  assert.equal(files.size, 2);
  app.cleanupRequestFiles_();
  for (const file of files.values()) {
    assert.equal(file.trashed, false);
    file.created = new Date(Date.now() - 86401000);
  }
  app.cleanupRequestFiles_();
  for (const file of files.values()) assert.equal(file.trashed, file !== saved);
});

test('防濫用計入聯絡方式和整體流量，回執重查不耗新件額度', () => {
  const { set, submit, tables } = setup();
  set(true, 0);
  const data = letter();
  const receipt = submit(data);
  for (let i = 0; i < 5; i++) assert.deepEqual(submit(data), receipt);
  submit(letter());
  submit(letter());
  assert.throws(() => submit(letter({ contact: data.contact.toUpperCase() })), /RATE_LIMIT/);
  for (let i = 0; i < 17; i++) submit(letter({ contact: i + '@example.com' }));
  assert.throws(() => submit(letter({ contact: 'another@example.com' })), /RATE_LIMIT/);
  assert.equal(tables.Requests.size, 20);
});

test('只有新收件在寫入後通知指定管理員，不採用前台指定的收件人，重試及更新不重送', () => {
  const { submit, set, admin, sent, tables } = setupTelegram({
    ADMIN_TELEGRAM_IDS: recipient + ',765432102',
    TELEGRAM_NOTIFY_USER_IDS: [recipient, '765432103', recipient].join(', '),
  });
  set(true, 0);
  const data = letter({
    telegramConsent: true,
    details: '畫狗狗🐶\n<b>保留原文</b> https://example.invalid/',
    chat_id: '765432104',
  });
  const result = submit(data);
  assert.deepEqual(Object.keys(result), ['receipt']);
  assert.equal(tables.Requests.get(result.receipt).notification.status, 'sent');
  assert.deepEqual(submit(data), result);
  set(false, 1);
  assert.deepEqual(submit(data), result);
  assert.throws(() => submit({ ...data, details: '變更' }), /CONFLICT/);
  admin('requests.update', { ...result, status: '洽談中', revision: 1 });
  assert.equal(sent.length, 1);
  const message = telegramPayload(sent[0], 'sendMessage', result.receipt);
  checkTelegramText(message.text, data, result.receipt);
  assert(message.link_preview_options?.is_disabled || message.disable_web_page_preview);
});

test('附圖的長委託保留完整文字和原始附件，重查同一筆回執不重送任一部分', () => {
  const { submit, set, sent, tables } = setupTelegram();
  set(true, 0);
  const data = letter({ telegramConsent: true, image, details: '長文🐶'.repeat(375) });
  const result = submit(data);
  assert.deepEqual(submit(data), result);
  assert.equal(sent.length, 2);
  assert.equal(tables.Requests.get(result.receipt).notification.status, 'sent');
  const { text } = telegramPayload(sent[0], 'sendMessage', result.receipt);
  checkTelegramText(text, data, result.receipt);
  assert(text.length <= 4096);
  const attachment = telegramPayload(sent[1], 'sendDocument', result.receipt);
  assert((attachment.caption || '').length <= 1024);
  assert(attachment.caption.includes(result.receipt));
  assert.equal(String(attachment.disable_notification), 'true');
  assert.deepEqual(Buffer.from(attachment.document.getBytes()), Buffer.from(image.data, 'base64'));
});

test('舊表單與未設定通知時正常收件，事後補送同編號不得追發私人資料', () => {
  const { submit, set, sent, tables } = setupTelegram();
  set(true, 0);
  const old = letter({ image });
  const result = submit(old);
  assert.deepEqual(submit({ ...old, telegramConsent: true }), result);
  assert.equal(sent.length, 0);
  assert.equal(tables.Requests.get(result.receipt).notification.status, 'skipped');
  for (const settings of [
    { TELEGRAM_NOTIFY_USER_IDS: '' },
    { TELEGRAM_NOTIFY_USER_IDS: '765432102' },
    { TELEGRAM_BOT_TOKEN: '' },
    { TELEGRAM_BOT_TOKEN: 'not-a-token' },
    { TELEGRAM_CLIENT_ID: '999999999' },
  ]) {
    const env = setupTelegram(settings);
    env.set(true, 0);
    const { receipt } = env.submit(letter({ telegramConsent: true }));
    assert.equal(env.tables.Requests.get(receipt).notification.status, 'unconfigured');
    assert.equal(env.sent.length, 0);
  }
});

test('委託寫入失敗不傳送 Telegram 通知', () => {
  const { submit, set, sent, hooks } = setupTelegram();
  set(true, 0);
  hooks.before = () => {
    throw new Error('試算表無法寫入');
  };
  assert.throws(() => submit(letter({ telegramConsent: true })), /SERVER/);
  assert.equal(sent.length, 0);
});

test('Telegram 拒絕或連線中斷仍可收件，不回傳通知內部狀態、名單、密鑰及原始錯誤', () => {
  for (const code of [403, 200, 0]) {
    const { submit, set, admin, sent, hooks, tables } = setupTelegram();
    set(true, 0);
    hooks.fetch = (url) => {
      const description = 'PRIVATE_ERROR ' + url;
      if (!code) throw new Error(description);
      return {
        getResponseCode: () => code,
        getContentText: () => JSON.stringify({ ok: false, description }),
      };
    };
    const data = letter({ telegramConsent: true });
    const result = submit(data);
    assert.deepEqual(Object.keys(result), ['receipt']);
    assert.deepEqual(submit(data), result);
    assert.equal(sent.length, 1);
    assert.equal(
      tables.Requests.get(result.receipt).notification.status,
      code ? 'failed' : 'unknown',
    );
    const list = admin('requests.list');
    const detail = admin('requests.get', result);
    assert.equal(detail.status, '待查看');
    assert.equal(detail.details, data.details);
    const updated = admin('requests.update', { ...result, status: '洽談中', revision: 1 });
    const responses = JSON.stringify([result, list, detail, updated]);
    assert(!responses.includes(recipient));
    assert(!responses.includes('notification'));
    const stored = JSON.stringify([...tables.Requests.values(), ...tables.History.values()]);
    for (const secret of [botToken, 'PRIVATE_ERROR'])
      assert(!(responses + stored).includes(secret));
    assert.equal(sent.length, 1);
  }
});

test('部分通知失敗時保留其他人的成功結果與發送期間管理員更新的案件狀態', () => {
  const ids = recipient + ',765432102';
  const { submit, set, sent, tables, hooks, admin } = setupTelegram({
    ADMIN_TELEGRAM_IDS: ids,
    TELEGRAM_NOTIFY_USER_IDS: ids,
  });
  set(true, 0);
  hooks.fetch = () => {
    delete hooks.fetch;
    const [receipt] = sent[0].receipts;
    admin('requests.update', { receipt, status: '洽談中', revision: 1 });
    return { getResponseCode: () => 403, getContentText: () => '{"ok":false}' };
  };
  const data = letter({ telegramConsent: true });
  const result = submit(data);
  assert.deepEqual(submit(data), result);
  assert.equal(sent.length, 2);
  const item = tables.Requests.get(result.receipt);
  assert.equal(item.notification.status, 'partial');
  assert.equal(item.status, '洽談中');
  assert.equal(item.revision, 2);
});

test('通知結果寫回中斷也不影響回執，訪客重試不會再寄一次', () => {
  const { submit, set, sent, tables, hooks } = setupTelegram();
  set(true, 0);
  hooks.before = (table) => {
    if (table === 'Requests' && sent.length) throw new Error('通知結果寫回中斷');
  };
  const data = letter({ telegramConsent: true, image });
  const result = submit(data);
  assert.deepEqual(Object.keys(result), ['receipt']);
  assert.equal(tables.Requests.get(result.receipt).notification.status, 'pending');
  assert.deepEqual(submit(data), result);
  assert.equal(sent.length, 1);
});

test('未確認長文送到指定私人帳號時，停止傳送後續附件', () => {
  const { submit, set, sent, tables, hooks } = setupTelegram();
  set(true, 0);
  hooks.fetch = (_, options) => ({
    getResponseCode: () => 200,
    getContentText: () =>
      JSON.stringify({
        ok: true,
        result: {
          message_id: 1,
          chat: { type: 'private', id: 765432102 },
          text: JSON.parse(options.payload).text,
        },
      }),
  });
  const data = letter({ telegramConsent: true, image, details: '長'.repeat(1200) });
  const { receipt } = submit(data);
  assert.equal(sent.length, 1);
  telegramPayload(sent[0], 'sendMessage', receipt);
  assert.equal(tables.Requests.get(receipt).notification.status, 'unknown');
});

test('Telegram 缺少附檔或文字不完整時不標記為已確認', () => {
  for (const mismatch of ['file', 'caption']) {
    const { submit, set, tables, hooks } = setupTelegram();
    set(true, 0);
    hooks.fetch = (_, options) => ({
      getResponseCode: () => 200,
      getContentText: () =>
        JSON.stringify({
          ok: true,
          result: {
            message_id: 2,
            chat: { type: 'private', id: Number(recipient) },
            document: mismatch === 'file' ? undefined : { file_id: 'test-file' },
            caption: mismatch === 'caption' ? 'missing' : options.payload.caption,
          },
        }),
    });
    const { receipt } = submit(letter({ telegramConsent: true, image }));
    assert.equal(tables.Requests.get(receipt).notification.status, 'unknown');
  }
});
