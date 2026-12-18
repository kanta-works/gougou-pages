import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

const gs = ['Web', 'Storage', 'Images', 'Requests']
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
function setup() {
  const tables = { Settings: new Map(), Requests: new Map(), History: new Map() };
  const props = new Map();
  const files = new Map();
  const hooks = {};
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
    readRow_: (table, key) => tables[table].get(key) ?? null,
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
  return { app, tables, files, hooks, call, admin, set, submit };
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
    const { hooks, set, submit, tables, files } = setup();
    set(true, 0);
    hooks.upload = () => {
      set(false, 1);
      if (reopen) set(true, 2);
    };
    assert.throws(() => submit(letter({ image })), /CLOSED/);
    assert.equal(tables.Requests.size, 0);
    assert.equal([...files.values()][0].trashed, true);
  }
});

test('兩次投件同時上傳只保留一張。變更分享、目錄、內容或刪除後無法讀取', () => {
  const { hooks, set, submit, admin, tables, files } = setup();
  set(true, 0);
  const data = letter({ image });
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
