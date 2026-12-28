import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import vm from 'node:vm';

const dir = new URL('../../build/apps-script/', import.meta.url);
const source = readdirSync(dir)
  .filter((file) => file.endsWith('.gs'))
  .map((file) => readFileSync(new URL(file, dir), 'utf8'))
  .join('\n');
const program = new vm.Script(source);
const key = () => randomBytes(32).toString('hex');
const iterator = (items) => ({ hasNext: () => !!items.length, next: () => items.shift() });

// 用實際打包產物和記憶體內的 Google 服務驗證初始化及各層權限。沒有對外連線。
function sheet() {
  const rows = [];
  return {
    getLastRow: () => rows.length,
    deleteRow(r) {
      assert(Number.isInteger(r) && r > 1 && r <= rows.length);
      rows.splice(r - 1, 1);
    },
    getMaxRows: () => 1000,
    setFrozenRows: () => {},
    getRange(r, c, n = 1, m = 1) {
      return {
        getValues: () => rows.slice(r - 1, r - 1 + n).map((row) => row.slice(c - 1, c - 1 + m)),
        getValue: () => rows[r - 1][c - 1],
        setValues(values) {
          assert.equal(c, 1);
          values.forEach((row, i) => {
            rows[r - 1 + i] = row;
          });
        },
        createTextFinder(value) {
          const finder = {
            matchEntireCell: () => finder,
            matchCase: () => finder,
            useRegularExpression: () => finder,
            findNext() {
              const i = rows.findIndex((row) => row[0] === value);
              return i === -1 ? null : { getRow: () => i + 1 };
            },
          };
          return finder;
        },
      };
    },
  };
}
export function createReleaseService({ initialize = true } = {}) {
  const items = new Map(),
    tables = new Map(),
    triggers = [],
    cache = new Map();
  const props = {
    ADMIN_TELEGRAM_IDS: '111,222',
    SESSION_SECRET: key(),
    GITHUB_REPOSITORY: 'example/test-repo',
    GITHUB_APP_ID: '100',
    GITHUB_INSTALLATION_ID: '200',
    GITHUB_PRIVATE_KEY: 'mock-key',
    RELEASE_SECRET: key(),
  };
  const options = { getProperty: (k) => props[k] ?? null, setProperty: (k, v) => (props[k] = v) };
  function make(name, parent, blob) {
    const id = randomUUID();
    const item = {
      getId: () => id,
      getName: () => name,
      getMimeType: () => item.mimeType ?? blob?.getContentType(),
      moveTo: (to) => {
        item.parent = to;
      },
      parent,
      trashed: false,
      shared: false,
      isTrashed: () => !!item.trashed,
      setTrashed: (value) => (item.trashed = value),
      getSharingAccess: () => (item.shared ? 'ANYONE' : 'PRIVATE'),
      getEditors: () => [],
      getViewers: () => [],
      getParents: () => iterator(item.parent ? [item.parent] : []),
      getDateCreated: () => new Date(Date.now() - 172800000),
      getFiles: () => iterator([...items.values()].filter((f) => f.parent === item && !f.trashed)),
      createFile: (file) => make(file.name, item, file),
      getBlob: () => blob,
      getSize: () => blob.getBytes().length,
      createFolder: (n) => make(n, item),
      getSheetByName: (n) => tables.get(n),
      insertSheet: (n) => {
        const s = sheet();
        tables.set(n, s);
        return s;
      },
    };
    items.set(id, item);
    return item;
  }
  const driveRoot = make('我的雲端硬碟');
  const project = make('測試專案', driveRoot);
  const script = make('測試專用 Apps Script', project);
  props.PROJECT_FOLDER_ID = project.getId();
  const fallback = [];
  const context = {
    PropertiesService: { getScriptProperties: () => options },
    CacheService: {
      getScriptCache: () => ({ get: (k) => cache.get(k), remove: (k) => cache.delete(k) }),
    },
    ScriptApp: {
      getScriptId: () => script.getId(),
      getProjectTriggers: () => triggers,
      newTrigger: (name) => {
        const trigger = {
          getHandlerFunction: () => name,
          timeBased: () => trigger,
          everyDays: () => trigger,
          create: () => triggers.push(trigger),
        };
        return trigger;
      },
    },
    SpreadsheetApp: {
      create: (name) => {
        fallback.push('SpreadsheetApp.create');
        return make(name, driveRoot);
      },
      openById: (id) => items.get(id),
      flush: () => {},
    },
    Drive: {
      Files: {
        create({ name, mimeType, parents }) {
          assert.deepEqual(Array.from(parents), [props.ROOT_FOLDER_ID]);
          assert.equal(mimeType, 'application/vnd.google-apps.spreadsheet');
          const book = make(name, items.get(parents[0]));
          book.mimeType = mimeType;
          return { id: book.getId() };
        },
      },
    },
    DriveApp: {
      getRootFolder: () => driveRoot,
      Access: { PRIVATE: 'PRIVATE' },
      getFolderById: (id) => items.get(id),
      getFileById: (id) => items.get(id),
      createFolder: (name) => {
        fallback.push('DriveApp.createFolder');
        return make(name, driveRoot);
      },
    },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {} }) },
    Utilities: {
      getUuid: randomUUID,
      Charset: { UTF_8: 'utf8' },
      DigestAlgorithm: { SHA_256: 'sha256' },
      computeDigest: (algo, data) =>
        Array.from(
          createHash(algo)
            .update(typeof data === 'string' ? data : Buffer.from(data))
            .digest(),
        ),
      computeHmacSha256Signature: (value, secret) =>
        Array.from(createHmac('sha256', secret).update(value).digest()),
      base64EncodeWebSafe: (bytes) => Buffer.from(bytes).toString('base64url'),
      base64Encode: (bytes) => Buffer.from(bytes).toString('base64'),
      base64Decode: (data) => Array.from(Buffer.from(data, 'base64')),
      newBlob: (bytes, type, name) => ({ name, getBytes: () => bytes, getContentType: () => type }),
    },
  };
  program.runInNewContext(context);
  const token = key();
  cache.set(
    'session:' + context.digest_(token),
    JSON.stringify({ id: '111', expiresAt: Date.now() + 3600000 }),
  );
  const call = (action, payload = {}, credential = token) =>
    JSON.parse(context.callApi(JSON.stringify({ action, payload, token: credential })));
  let jobs = [];

  if (initialize) context.setupGougou_();
  return {
    context,
    items,
    tables,
    props,
    triggers,
    jobs,
    call,
    driveRoot,
    project,
    script,
    fallback,
  };
}
