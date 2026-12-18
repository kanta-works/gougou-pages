import assert from 'node:assert/strict';
import {
  createHash,
  createHmac,
  generateKeyPairSync,
  randomBytes,
  randomUUID,
  sign,
} from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createContext, runInContext, Script } from 'node:vm';
import ts from 'typescript';

const read = (file) => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const program = new Script(read('build/telegram-login/Code.gs'));
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const kid = 'test';
const jwk = { ...publicKey.export({ format: 'jwk' }), kid, alg: 'RS256', use: 'sig' };
const telegram = 'https://oauth.telegram.org';
const site = 'https://example.invalid';
const endpoint = 'https://script.google.com/macros/s/test/exec';
const bytes = (buffer) => Array.from(new Int8Array(buffer));
const encode = (data) => Buffer.from(JSON.stringify(data)).toString('base64url');

// 測試時由 Node 產生 RSA 金鑰及 JWT，驗章使用打包給 Apps Script 的同一份 Forge。
function service(properties = {}) {
  let now = Date.now();
  const settings = {
    SITE_URL: site + '/gougou/',
    WEB_APP_URL: endpoint,
    SESSION_SECRET: randomBytes(32).toString('hex'),
    TELEGRAM_CLIENT_ID: '123456789',
    TELEGRAM_CLIENT_SECRET: randomBytes(32).toString('hex'),
    ADMIN_TELEGRAM_IDS: '111, 222',
    ...properties,
  };
  const deployed = settings.WEB_APP_URL;
  const cache = new Map();
  const browserKey = randomBytes(32).toString('hex');
  const ok = (data) => ({ getResponseCode: () => 200, getContentText: () => JSON.stringify(data) });
  let url;
  let overrides = {};
  function jwt() {
    const time = Math.floor(now / 1000);
    const body = {
      iss: telegram,
      aud: settings.TELEGRAM_CLIENT_ID,
      sub: '123',
      id: 222,
      iat: time,
      exp: time + 3600,
      nonce: url.searchParams.get('nonce'),
      ...overrides.claims,
    };
    const input = encode({ alg: 'RS256', kid, ...overrides.header }) + '.' + encode(body);
    const signature = sign('RSA-SHA256', Buffer.from(input), privateKey);
    if (overrides.corrupt) signature[0] ^= 1;
    return input + '.' + signature.toString('base64url');
  }
  const gas = createContext({
    Date: class extends Date {
      static now() {
        return now;
      }
    },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (key) => settings[key] }) },
    ScriptApp: { getService: () => ({ getUrl: () => deployed }) },
    CacheService: {
      getScriptCache: () => ({
        put: (key, value) => cache.set(key, value),
        get: (key) => cache.get(key),
        remove: (key) => cache.delete(key),
      }),
    },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
    Utilities: {
      getUuid: randomUUID,
      DigestAlgorithm: { SHA_256: 'sha256' },
      Charset: { UTF_8: 'utf8' },
      computeDigest: (type, data) => bytes(createHash(type).update(data).digest()),
      computeHmacSha256Signature: (data, key) =>
        bytes(createHmac('sha256', key).update(data).digest()),
      base64EncodeWebSafe: (input) => Buffer.from(input).toString('base64url'),
      base64Encode: (input) => Buffer.from(input).toString('base64'),
      base64DecodeWebSafe: (input) => bytes(Buffer.from(input, 'base64url')),
      newBlob: (input) => ({ getDataAsString: () => Buffer.from(input).toString() }),
    },
    UrlFetchApp: {
      fetch(path, options) {
        assert.equal(options.followRedirects, false);
        if (path === telegram + '/.well-known/jwks.json') return ok({ keys: [jwk] });
        assert.equal(path, telegram + '/token');
        assert.equal(options.method, 'post');
        assert.equal(options.payload.redirect_uri, deployed);
        assert.equal(options.payload.client_id, settings.TELEGRAM_CLIENT_ID);
        assert.equal(
          options.headers.Authorization,
          'Basic ' +
            Buffer.from(
              settings.TELEGRAM_CLIENT_ID + ':' + settings.TELEGRAM_CLIENT_SECRET,
            ).toString('base64'),
        );
        assert.equal(options.payload.grant_type, 'authorization_code');
        assert.equal(options.payload.code, 'mock');
        assert.equal(
          createHash('sha256').update(options.payload.code_verifier).digest('base64url'),
          url.searchParams.get('code_challenge'),
        );
        return ok({ id_token: jwt() });
      },
    },
    HtmlService: {
      XFrameOptionsMode: { ALLOWALL: 'allow' },
      createHtmlOutput: (html) => ({
        html,
        setXFrameOptionsMode(mode) {
          this.mode = mode;
          return this;
        },
        addMetaTag() {
          return this;
        },
      }),
    },
  });
  program.runInContext(gas);
  const request = (action, payload = {}, token) =>
    JSON.parse(gas.callApi(JSON.stringify({ action, payload, token })));
  const start = () => {
    const result = request('auth.start', { browserKey });
    assert.equal(result.ok, true);
    url = new URL(result.data.url);
    return url;
  };
  const finish = (options = {}) => {
    overrides = options;
    return gas.doGet({ parameter: { state: url.searchParams.get('state'), code: 'mock' } });
  };
  const login = () => {
    start();
    const ticket = finish().html.match(/\.([a-f0-9]{64})"/)?.[1];
    return request('auth.exchange', { browserKey, ticket }).data.token;
  };
  return { gas, browserKey, start, finish, login, request, settings, advance: (ms) => (now += ms) };
}

test('僅部署 Telegram 時不授權私人資料，未設定時忽略回呼參數並停用其他功能', () => {
  const manifest = JSON.parse(read('build/telegram-login/appsscript.json'));
  assert.deepEqual(manifest.oauthScopes, [
    'https://www.googleapis.com/auth/script.external_request',
  ]);
  assert.equal(manifest.webapp.access, 'ANYONE_ANONYMOUS');
  const { gas, request, browserKey } = service({ SITE_URL: '' });
  const html = gas.doGet({ parameter: { state: 'foreign-state', code: 'private-code' } }).html;
  assert.match(html, /登入尚未開放/);
  assert.doesNotMatch(html, /foreign-state|private-code|gougou-ticket/);
  assert.equal(request('auth.start', { browserKey }).error.code, 'CONFIG');
  assert.equal(request('requests.submit').error.code, 'CONFIG');
  assert.equal(request('commission.status').error.code, 'CONFIG');
  assert.equal(request('release.claim').error.code, 'CONFIG');
  const configured = service();
  assert.equal(configured.request('admin.works.list', {}, configured.login()).error.code, 'CONFIG');
});

test('編輯器檢查只輸出公開設定，拒絕誤用另一站的回呼、Bot Token 或共用密鑰', () => {
  const { gas, settings, request, browserKey } = service();
  const logs = [];
  gas.console = { log: (...args) => logs.push(args.join(' ')) };
  gas.checkTelegramLogin_();
  assert.deepEqual(logs, [
    'Telegram Client ID = ' + settings.TELEGRAM_CLIENT_ID,
    '勾勾工作桌 = ' + settings.SITE_URL + 'admin/',
    'BotFather Allowed URLs 新增項目 = ' + endpoint,
  ]);
  assert.equal(request('auth.checkTelegramLogin_').error.code, 'NOT_FOUND');
  settings.WEB_APP_URL = 'https://script.google.com/macros/s/another-site/exec';
  assert.throws(() => gas.checkTelegramLogin_(), { gougouCode: 'CONFIG' });
  settings.WEB_APP_URL = endpoint;
  for (const [key, value] of [
    ['TELEGRAM_CLIENT_ID', '123456:fake-bot-token'],
    ['TELEGRAM_CLIENT_SECRET', '123456:fake-bot-token'],
    ['SESSION_SECRET', settings.TELEGRAM_CLIENT_SECRET],
    ['ADMIN_TELEGRAM_IDS', '111, @not_an_id'],
    ['ADMIN_TELEGRAM_IDS', ''],
  ]) {
    const original = settings[key];
    settings[key] = value;
    assert.throws(() => gas.checkTelegramLogin_(), { gougouCode: 'CONFIG' });
    const result = request('auth.start', { browserKey });
    assert.equal(result.error.code, 'CONFIG');
    if (value) assert.equal(JSON.stringify(result).includes(value), false);
    settings[key] = original;
  }
  assert.equal(logs.length, 3);
});

// 同一隻測試 Bot、兩個獨立的 Apps Script 執行環境。沒有讀取另一個專案的程式或設定。
function sharedBotSites() {
  const gougou = service();
  const other = service({
    SITE_URL: 'https://other.invalid/',
    WEB_APP_URL: 'https://script.google.com/macros/s/other/exec',
    TELEGRAM_CLIENT_ID: gougou.settings.TELEGRAM_CLIENT_ID,
    TELEGRAM_CLIENT_SECRET: gougou.settings.TELEGRAM_CLIENT_SECRET,
    ADMIN_TELEGRAM_IDS: '222,333',
  });
  return { gougou, other };
}

test('共用 Bot 時，即使同一人有兩站權限，登入請求、票證、工作階段和撤權仍各自獨立', () => {
  const { gougou, other } = sharedBotSites();
  const a = gougou.start();
  const b = other.start();
  assert.equal(a.searchParams.get('client_id'), b.searchParams.get('client_id'));
  assert.equal(a.searchParams.get('redirect_uri'), endpoint);
  assert.equal(b.searchParams.get('redirect_uri'), other.settings.WEB_APP_URL);
  for (const key of ['state', 'nonce', 'code_challenge']) {
    assert.notEqual(a.searchParams.get(key), b.searchParams.get(key));
  }
  for (const url of [a, b])
    assert.equal(url.href.includes(gougou.settings.TELEGRAM_CLIENT_SECRET), false);
  const wrong = gougou.gas.doGet({
    parameter: { state: b.searchParams.get('state'), code: 'mock' },
  });
  assert.match(wrong.html, /無法登入/);
  const ticketA = gougou.finish().html.match(/\.([a-f0-9]{64})"/)[1];
  const ticketB = other.finish().html.match(/\.([a-f0-9]{64})"/)[1];
  const exchange = (app, ticket, browserKey = app.browserKey) =>
    app.request('auth.exchange', { browserKey, ticket });
  assert.equal(exchange(gougou, ticketB, other.browserKey).error.code, 'AUTH');
  assert.equal(exchange(gougou, ticketB).error.code, 'AUTH');
  const tokenA = exchange(gougou, ticketA).data.token;
  const tokenB = exchange(other, ticketB).data.token;
  assert.equal(gougou.request('auth.session', {}, tokenB).error.code, 'AUTH');
  assert.equal(other.request('auth.session', {}, tokenA).error.code, 'AUTH');
  gougou.settings.ADMIN_TELEGRAM_IDS = '111';
  assert.equal(gougou.request('auth.session', {}, tokenA).error.code, 'FORBIDDEN');
  assert.equal(other.request('auth.session', {}, tokenB).ok, true);
});

test('共用 Bot 的有效簽章仍須符合本站 nonce 與本站管理員名單', () => {
  for (const wrongNonce of [true, false]) {
    const { gougou, other } = sharedBotSites();
    const b = other.start();
    gougou.start();
    const claims = wrongNonce ? { nonce: b.searchParams.get('nonce') } : { id: 333 };
    assert.match(gougou.finish({ claims }).html, /無法登入/);
    assert.equal(
      gougou.request('auth.poll', { browserKey: gougou.browserKey }).error.code,
      wrongNonce ? 'AUTH' : 'FORBIDDEN',
    );
    assert.match(other.finish({ claims: { id: 333 } }).html, /Telegram 驗證完成/);
  }
});

test('Telegram 登入需經原分頁與回呼視窗，state 和票證只能使用一次', () => {
  const { start, finish, request, browserKey, gas } = service();
  const url = start();
  assert.equal(url.origin, telegram);
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(url.searchParams.get('scope'), 'openid profile');
  assert.equal(url.href.includes(browserKey), false);
  assert.deepEqual(request('auth.poll', { browserKey }).data, { pending: true });
  const callback = finish();
  assert.equal(callback.mode, undefined);
  assert.match(callback.html, /驗證完成/);
  assert.match(callback.html, /example\.invalid\/gougou\/admin\/#gougou-ticket=/);
  const ticket = callback.html.match(/\.([a-f0-9]{64})"/)[1];
  assert.deepEqual(request('auth.poll', { browserKey }).data, { pending: false });
  assert.match(finish().html, /無法登入/);
  assert.equal(request('auth.exchange', { browserKey: 'a'.repeat(64), ticket }).error.code, 'AUTH');
  assert.equal(request('auth.exchange', { browserKey, ticket: 'b'.repeat(64) }).error.code, 'AUTH');
  const { token } = request('auth.exchange', { browserKey, ticket }).data;
  assert.equal(gas.requireAdmin_(token).id, '222');
  assert.equal(request('auth.exchange', { browserKey, ticket }).error.code, 'AUTH');
  assert.equal(request('auth.session', {}, token).ok, true);
  assert.equal(request('auth.logout', {}, token).ok, true);
  assert.equal(request('admin.requests.list', {}, token).error.code, 'AUTH');
});

test('篡改簽章、錯誤受眾、過期、重放與非允許名單的 Telegram 帳號均遭拒', () => {
  for (const options of [
    { corrupt: true },
    { header: { alg: 'none' } },
    { header: { kid: 'missing' } },
    ...[
      { iss: 'https://example.invalid' },
      { aud: '999' },
      { aud: ['123456789', '999'] },
      { exp: 1 },
      { iat: 1 },
      { nbf: 9999999999 },
      { nonce: 'old' },
      { id: null, sub: '222' },
      { id: 333, preferred_username: '222' },
    ].map((claims) => ({ claims })),
  ]) {
    const { start, finish, request, browserKey } = service();
    start();
    assert.match(finish(options).html, /無法登入/);
    assert.equal(
      request('auth.poll', { browserKey }).error.code,
      options.claims?.id === 333 ? 'FORBIDDEN' : 'AUTH',
    );
  }
});

test('登入票證與工作階段有到期時間，每個請求會重新核對數字 ID 名單', () => {
  const s = service();
  s.start();
  const ticket = s.finish().html.match(/\.([a-f0-9]{64})"/)[1];
  s.advance(120000);
  assert.equal(s.request('auth.exchange', { browserKey: s.browserKey, ticket }).error.code, 'AUTH');
  const a = service();
  const token = a.login();
  a.advance(3600000);
  assert.equal(a.request('auth.session', {}, token).error.code, 'AUTH');
  for (const ids of ['111', '', '222, nonnumeric']) {
    const b = service();
    const token = b.login();
    b.settings.ADMIN_TELEGRAM_IDS = ids;
    assert.equal(b.request('admin.works.list', {}, token).error.code, 'FORBIDDEN');
    b.settings.ADMIN_TELEGRAM_IDS = '222';
    assert.equal(b.request('auth.session', {}, token).error.code, 'AUTH');
  }
});

test('GAS 通訊頁只接受設定來源、上層視窗與當前通道', () => {
  const { gas } = service();
  const channel = 'a'.repeat(64);
  assert.throws(() => gas.doGet({ parameter: { bridge: '<script>' } }));
  const page = gas.doGet({ parameter: { bridge: channel } });
  assert.equal(page.mode, 'allow');
  const messages = [];
  const top = { postMessage: (data, target) => messages.push({ data, target }) };
  let receive;
  const run = {
    withSuccessHandler(callback) {
      this.reply = callback;
      return this;
    },
    withFailureHandler() {
      return this;
    },
    callApi(text) {
      this.reply(text);
    },
  };
  runInContext(
    page.html.match(/<script>([\s\S]+)<\/script>/)[1],
    createContext({
      window: { top, addEventListener: (_, listener) => (receive = listener) },
      google: { script: { run } },
    }),
  );
  const data = { type: 'gougou:request', channel, id: randomUUID(), text: '{}' };
  receive({ origin: site, source: {}, data });
  receive({ origin: site + '.invalid', source: top, data });
  receive({ origin: site, source: top, data: { ...data, channel: '' } });
  assert.equal(messages.length, 1);
  receive({ origin: site, source: top, data });
  assert.equal(messages.length, 2);
  assert.equal(messages[1].data.id, data.id);
  assert.equal(messages[1].target, site);
});

function clientCode(env) {
  const source = read('src/services/api.ts').replaceAll('import.meta.env', JSON.stringify(env));
  return ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
}

test('只有合法且一致的 Apps Script 網址可啟用登入，完整版沿用同一個部署', async () => {
  for (const env of [
    {},
    { PUBLIC_LOGIN_GAS_URL: ' ' },
    { PUBLIC_LOGIN_GAS_URL: endpoint.replace('/exec', '/dev') },
    { PUBLIC_LOGIN_GAS_URL: endpoint.replace('script.google.com', 'example.invalid') },
    { PUBLIC_LOGIN_GAS_URL: endpoint, PUBLIC_GAS_URL: endpoint.replace('/test/', '/other/') },
  ]) {
    const client = {};
    runInContext(clientCode(env), createContext({ exports: client }));
    assert.equal(client.loginConfigured, false);
    await assert.rejects(client.login(), { code: 'NOT_CONFIGURED' });
  }
  const full = {};
  runInContext(
    clientCode({ PUBLIC_GAS_URL: endpoint, PUBLIC_LOGIN_GAS_URL: endpoint }),
    createContext({ exports: full }),
  );
  assert.equal(full.configured, true);
  assert.equal(full.loginOnly, false);
  assert.equal(full.loginConfigured, true);
});

test('登入專用工作桌只驗證工作階段，登入及回到分頁都不讀私人資料', async () => {
  const controls = {};
  const get = (id) => (controls[id] ??= { focus() {}, replaceChildren() {} });
  const calls = [];
  const modules = {
    '../../services/api': {
      loginConfigured: true,
      configured: false,
      login: async () => calls.push('login'),
      logout: async () => calls.push('logout'),
      api: async (action) => calls.push(action),
    },
    './ui': { get, button: get },
    './requests': { refreshRequests: () => calls.push('requests') },
    './works': { refreshWorks: () => calls.push('works') },
  };
  const { outputText } = ts.transpileModule(read('src/scripts/admin/index.ts'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const document = {
    querySelectorAll: () => [],
    addEventListener(event, handler) {
      this[event] = handler;
    },
  };
  runInContext(
    outputText,
    createContext({
      exports: {},
      require: (name) => modules[name],
      document,
      window: { addEventListener() {} },
      location: { reload() {} },
    }),
  );
  assert.equal(get('login').disabled, false);
  await get('login').onclick();
  assert.equal(get('desk').hidden, false);
  document.visibilitychange();
  await new Promise((resolve) => setImmediate(resolve));
  await get('logout').onclick();
  assert.equal(get('desk').hidden, true);
  assert.deepEqual(calls, ['login', 'auth.session', 'logout']);
});

test('前端通訊忽略跨來源例外、錯誤視窗及假回應，登出和撤權後無法再讀取', async () => {
  const origin = 'https://abc-script.googleusercontent.com';
  const ticket = randomBytes(32).toString('hex');
  const token = randomBytes(32).toString('hex');
  const state = randomBytes(32).toString('hex');
  const listeners = new Set();
  const emit = (source, data, from = origin) => {
    for (const listener of listeners) listener({ origin: from, source, data });
  };
  const outer = {};
  const frame = { contentWindow: outer };
  const invalid = {
    get parent() {
      throw new Error('跨來源限制');
    },
  };
  let revoked = false;
  let expired = false;
  let browserKey;
  let callbackUrl = endpoint;
  const actions = [];
  function handle({ action, payload, token: actual }) {
    actions.push(action);
    if (action === 'auth.start') {
      browserKey = payload.browserKey;
      return {
        url: telegram + '/auth?state=' + state + '&redirect_uri=' + encodeURIComponent(callbackUrl),
      };
    }
    if (action === 'auth.exchange') {
      assert.equal(payload.browserKey, browserKey);
      assert.equal(payload.ticket, ticket);
      return { token, expiresAt: Date.now() + 3600000 };
    }
    if (action === 'commission.status') {
      assert.equal(actual, undefined, '公開請求不可附帶管理憑證');
      return { open: true };
    }
    assert.equal(actual, token);
    return { authenticated: true };
  }
  const peer = new Proxy(
    {
      parent: { parent: outer },
      postMessage(data, target) {
        assert.equal(target, origin);
        const request = JSON.parse(data.text);
        const reply = { type: 'gougou:response', channel: data.channel, id: data.id };
        const forged = { ...reply, result: JSON.stringify({ ok: true, data: 'invalid' }) };
        emit(invalid, forged);
        emit(peer, forged, 'https://def-script.googleusercontent.com');
        emit({ parent: outer }, forged);
        const result = revoked
          ? { ok: false, error: { code: 'FORBIDDEN', message: '權限已撤銷。' } }
          : { ok: true, data: handle(request) };
        emit(peer, { ...reply, result: JSON.stringify(result) });
      },
    },
    {
      has() {
        throw new Error('不可使用 in 探測跨來源視窗');
      },
    },
  );
  const subscribers = new Set();
  class BroadcastChannel {
    constructor(name) {
      this.name = name;
      subscribers.add(this);
    }
    postMessage(data) {
      for (const peer of subscribers)
        if (peer !== this && peer.name === this.name) peer.onmessage?.({ data });
    }
    close() {
      subscribers.delete(this);
    }
  }
  let useRelay = false;
  let relayed = false;
  const popup = {
    location: {
      replace() {
        if (useRelay) {
          const hash = '#gougou-ticket=' + state + '.' + ticket;
          const callback = {
            ...window,
            location: { pathname: '/gougou/admin/', search: '', hash },
            close() {
              relayed = true;
            },
          };
          const history = {
            replaceState(_, __, url) {
              assert.equal(url, '/gougou/admin/');
            },
          };
          runInContext(
            outputText,
            createContext({ exports: {}, window: callback, BroadcastChannel, history }),
          );
          return;
        }
        const message = { type: 'gougou:ticket', ticket };
        emit({ parent: popup }, message);
        emit({ parent: popup }, { ...message, ticket: token }, site);
        emit({ parent: outer }, { ...message, ticket: token });
      },
    },
    close() {},
  };
  const window = {
    open: () => popup,
    location: { pathname: '/gougou/admin/', hash: '' },
    addEventListener: (_, listener) => listeners.add(listener),
    removeEventListener: (_, listener) => listeners.delete(listener),
    dispatchEvent: (event) => (expired = event.type === 'gougou:auth-expired'),
    setTimeout: (fn, timeout) => setTimeout(fn, timeout).unref(),
    clearTimeout,
  };
  const document = {
    createElement: () => frame,
    body: {
      append() {
        const channel = new URL(frame.src).searchParams.get('bridge');
        const ready = { type: 'gougou:ready', channel };
        emit(invalid, ready);
        emit({ parent: outer }, ready, site);
        emit({ parent: outer }, { ...ready, channel: 'wrong' });
        emit(peer, ready);
      },
    },
  };
  const outputText = clientCode({ PUBLIC_GAS_URL: endpoint });
  const environment = { window, document, BroadcastChannel, crypto: globalThis.crypto, Event, URL };
  const client = {};
  runInContext(outputText, createContext({ exports: client, ...environment }));
  await assert.rejects(client.api('admin.works.list'), { code: 'AUTH' });
  await client.login();
  assert.equal((await client.api('commission.status')).open, true);
  assert.equal((await client.api('auth.session')).authenticated, true);
  await client.logout();
  await assert.rejects(client.api('auth.session'), { code: 'AUTH' });
  useRelay = true;
  await client.login();
  assert.equal(relayed, true);
  revoked = true;
  await assert.rejects(client.api('auth.session'), { code: 'FORBIDDEN' });
  assert.equal(expired, true);
  await assert.rejects(client.api('auth.session'), { code: 'AUTH' });
  revoked = useRelay = false;
  actions.length = 0;
  const auth = {};
  runInContext(
    clientCode({ PUBLIC_LOGIN_GAS_URL: endpoint }),
    createContext({ exports: auth, ...environment }),
  );
  assert.equal(auth.configured, false);
  assert.equal(auth.loginOnly, true);
  await auth.login();
  for (const action of [
    'commission.status',
    'requests.submit',
    'admin.works.list',
    'admin.requests.list',
  ]) {
    await assert.rejects(auth.api(action), { code: 'NOT_CONFIGURED' });
  }
  await auth.logout();
  assert.deepEqual(actions, ['auth.start', 'auth.exchange', 'auth.logout']);
  callbackUrl = endpoint.replace('/test/', '/other/');
  await assert.rejects(auth.login(), { code: 'CONFIG' });
  window.open = () => null;
  await assert.rejects(client.login(), { code: 'POPUP_BLOCKED' });
});
