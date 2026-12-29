// Adapted from service.test.mjs and auth.test.mjs: real packaged business logic; only platform services are synthetic.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import {
  createHash,
  createHmac,
  randomBytes,
  randomUUID,
  generateKeyPairSync,
  sign,
} from 'node:crypto';
import vm from 'node:vm';

export const tinyPng = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);
// A real PNG with a correctly checksummed ancillary chunk, not a forged MIME header.
export function pngAtSize(size) {
  const chunk = Buffer.alloc(size - tinyPng.length);
  chunk.writeUInt32BE(chunk.length - 12);
  chunk.write('npAD', 4);
  let crc = 0xffffffff;
  for (const byte of chunk.subarray(4, -4)) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  chunk.writeUInt32BE((crc ^ 0xffffffff) >>> 0, chunk.length - 4);
  return Buffer.concat([tinyPng.subarray(0, -12), chunk, tinyPng.subarray(-12)]);
}
export const image = (bytes = tinyPng) => ({
  type: 'image/png',
  data: bytes.toString('base64'),
});
export const letter = (extra = {}) => ({
  requestId: randomUUID(),
  name: 'Synthetic visitor',
  contact: randomUUID() + '@example.invalid',
  details: 'Synthetic private commission',
  consent: true,
  telegramConsent: true,
  ...extra,
});
export const rows = (env) =>
  Array.from(env.context.sheetRows_('Requests'), (row) => JSON.parse(JSON.stringify(row.data)));
export const attachments = (env) =>
  [...env.items.values()].filter((file) => file.parent?.getId() === env.props.REQUESTS_FOLDER_ID);
export function openService() {
  const env = service();
  const first = env.login('111'),
    second = env.login('222');
  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  const admin = (action, payload = {}, token = first.data.token) =>
    env.call('admin.' + action, payload, token);
  assert.equal(admin('commission.set', { open: true, revision: 0 }).ok, true);
  return { ...env, admin, tokens: [first.data.token, second.data.token] };
}

const dir = new URL('../../build/apps-script/', import.meta.url);
const source = readdirSync(dir)
  .filter((file) => file.endsWith('.gs'))
  .map((file) => readFileSync(new URL(file, dir), 'utf8'))
  .join('\n');
const program = new vm.Script(source);
const { privateKey, publicKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
});
const jwk = {
  ...publicKey.export({ format: 'jwk' }),
  kid: 'isolated',
  alg: 'RS256',
  use: 'sig',
};
const key = () => randomBytes(32).toString('hex');
const iterator = (items) => ({
  hasNext: () => !!items.length,
  next: () => items.shift(),
});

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
export function service({ initialize = true } = {}) {
  const hooks = {},
    sent = [],
    outbound = [];
  let identity, authUrl;
  const items = new Map(),
    tables = new Map(),
    triggers = [],
    cache = new Map();
  const props = {
    ADMIN_TELEGRAM_IDS: '111,222',
    TELEGRAM_NOTIFY_USER_IDS: '111',
    TELEGRAM_CLIENT_ID: '123456789',
    TELEGRAM_CLIENT_SECRET: key(),
    TELEGRAM_BOT_TOKEN: '123456789:' + 'x'.repeat(35),
    SITE_URL: 'https://example.invalid/',
    WEB_APP_URL: 'https://script.google.com/macros/s/isolated/exec',
    SESSION_SECRET: key(),
    GITHUB_REPOSITORY: 'example/test-repo',
    GITHUB_APP_ID: '100',
    GITHUB_INSTALLATION_ID: '200',
    GITHUB_PRIVATE_KEY: 'mock-key',
    RELEASE_SECRET: key(),
  };
  const options = {
    getProperty: (k) => props[k] ?? null,
    setProperty: (k, v) => (props[k] = v),
  };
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
      createFile(file) {
        const created = make(file.name, item, file);
        const hook = hooks.upload;
        delete hooks.upload;
        hook?.();
        return created;
      },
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
      getScriptCache: () => ({
        get: (k) => cache.get(k),
        remove: (k) => cache.delete(k),
        put: (k, v) => cache.set(k, v),
      }),
    },
    ScriptApp: {
      getScriptId: () => script.getId(),
      getService: () => ({ getUrl: () => props.WEB_APP_URL }),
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
    LockService: {
      getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {} }),
    },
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
      base64DecodeWebSafe: (data) => Array.from(Buffer.from(data, 'base64url')),
      newBlob: (bytes, type, name) => ({
        name,
        getBytes: () => bytes,
        getContentType: () => type,
        getDataAsString: () => Buffer.from(bytes).toString('utf8'),
      }),
    },
  };
  program.runInNewContext(context);
  const call = (action, payload = {}, token) =>
    JSON.parse(context.callApi(JSON.stringify({ action, payload, token })));
  function start(id, browserKey) {
    identity = id;
    const result = call('auth.start', { browserKey });
    assert.equal(result.ok, true);
    authUrl = new URL(result.data.url);
    return result;
  }
  function login(id = '111') {
    const browserKey = key();
    start(id, browserKey);
    try {
      const ticket = context.completeLogin_({
        state: authUrl.searchParams.get('state'),
        code: 'synthetic',
      });
      return call('auth.exchange', { browserKey, ticket });
    } catch {
      return call('auth.poll', { browserKey });
    }
  }
  const ok = (value) => ({
    getResponseCode: () => 200,
    getContentText: () => JSON.stringify(value),
  });
  context.UrlFetchApp = {
    fetch(url, options) {
      outbound.push(url);
      if (url === 'https://oauth.telegram.org/.well-known/jwks.json') return ok({ keys: [jwk] });
      if (url === 'https://oauth.telegram.org/token') {
        assert.equal(options.payload.code, 'synthetic');
        const now = Math.floor(Date.now() / 1000);
        const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
        const input =
          encode({ alg: 'RS256', kid: 'isolated' }) +
          '.' +
          encode({
            iss: 'https://oauth.telegram.org',
            aud: props.TELEGRAM_CLIENT_ID,
            sub: 'synthetic-' + identity,
            id: Number(identity),
            iat: now,
            exp: now + 3600,
            nonce: authUrl.searchParams.get('nonce'),
          });
        return ok({
          id_token:
            input + '.' + sign('RSA-SHA256', Buffer.from(input), privateKey).toString('base64url'),
        });
      }
      assert(
        ['sendMessage', 'sendDocument'].some(
          (method) =>
            url === 'https://api.telegram.org/bot' + props.TELEGRAM_BOT_TOKEN + '/' + method,
        ),
        'Unexpected outbound service',
      );
      const payload =
        typeof options.payload === 'string' ? JSON.parse(options.payload) : options.payload;
      sent.push({
        payload,
        method: url.split('/').at(-1),
        receipts: context.sheetRows_('Requests').map((row) => row.key),
      });
      if (hooks.notify) return hooks.notify();
      return ok({
        ok: true,
        result: {
          message_id: sent.length,
          chat: { type: 'private', id: Number(payload.chat_id) },
          ...(payload.document
            ? {
                document: { file_id: 'synthetic-file' },
                caption: payload.caption,
              }
            : { text: payload.text }),
        },
      });
    },
  };
  let jobs = [];
  context.dispatchRelease_ = (id) => jobs.push(id);
  context.dispatchCommission_ = () => {};
  if (initialize) context.setupGougou_();
  return {
    context,
    hooks,
    sent,
    outbound,
    login,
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
