function setting_(name, optional = false) {
  const value = (PropertiesService.getScriptProperties().getProperty(name) || '').trim();
  requireValue_(optional || value, '服務設定尚未完成。', 'CONFIG');
  return value;
}

function digest_(text) {
  const bytes = Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256,
    text,
    Utilities.Charset.UTF_8,
  );
  return Utilities.base64EncodeWebSafe(bytes).replace(/=+$/, '');
}

// UUID 只提供不重複的輸入。不可預測性來自此專案專用的隨機密鑰。
function randomKey_() {
  const secret = setting_('SESSION_SECRET');
  requireValue_(secret.length >= 32, '工作階段密鑰設定不完整。', 'CONFIG');
  const input = Utilities.getUuid() + Utilities.getUuid();
  return Utilities.computeHmacSha256Signature(input, secret, Utilities.Charset.UTF_8)
    .map((byte) => (byte & 255).toString(16).padStart(2, '0'))
    .join('');
}

function equal_(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let difference = 0;
  for (let i = 0; i < a.length; i++) difference |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return difference === 0;
}

function authKey_(value) {
  requireValue_(
    typeof value === 'string' && /^[0-9a-f]{64}$/.test(value),
    '登入資料無效，請重新登入。',
    'AUTH',
  );
  return digest_(value);
}

function siteUrl_() {
  const url = setting_('SITE_URL');
  requireValue_(
    /^https:\/\/[a-z0-9.-]+(?::\d{1,5})?\/(?:[\w.~-]+\/)*$/.test(url),
    '網站網址設定不正確。',
    'CONFIG',
  );
  return url;
}

function callbackUrl_() {
  const url = setting_('WEB_APP_URL');
  requireValue_(
    /^https:\/\/script\.google\.com\/macros\/s\/[a-zA-Z0-9_-]+\/exec$/.test(url),
    '回呼網址設定不正確。',
    'CONFIG',
  );
  return url;
}

function adminIds_() {
  const ids = setting_('ADMIN_TELEGRAM_IDS', true)
    .split(',')
    .map((entry) => entry.trim());
  return ids.every((value) => /^[1-9]\d{0,15}$/.test(value)) ? ids : [];
}

function isAdmin_(id) {
  return adminIds_().includes(id);
}

// LanLan 與勾勾可共用 OIDC 用戶端。只有數字 Client ID 能進入公開授權網址。
function telegramClient_() {
  const id = setting_('TELEGRAM_CLIENT_ID');
  const secret = setting_('TELEGRAM_CLIENT_SECRET');
  requireValue_(/^[1-9]\d*$/.test(id), 'Telegram Client ID 須為數字。', 'CONFIG');
  requireValue_(!/^\d+:/.test(secret), '請使用 Login Widget 的 Client Secret。', 'CONFIG');
  return { id, secret };
}

function loginConfig_() {
  const { id, secret } = telegramClient_();
  const sessionSecret = setting_('SESSION_SECRET');
  requireValue_(
    sessionSecret.length >= 32 && sessionSecret !== secret,
    '請設定勾勾專用的工作階段密鑰。',
    'CONFIG',
  );
  requireValue_(adminIds_().length, '請檢查管理員的 Telegram 數字 ID。', 'CONFIG');
  return { client: id, site: siteUrl_(), callback: callbackUrl_() };
}

// 在勾勾的 Apps Script 編輯器執行，先確認沒有誤填另一站的部署。只列出公開資訊。
function checkTelegramLogin_() {
  const { client, site, callback } = loginConfig_();
  const deployed = ScriptApp.getService().getUrl();
  requireValue_(deployed, '請先部署勾勾的 Web App。', 'CONFIG');
  requireValue_(
    deployed === callback,
    'WEB_APP_URL 與本專案的 Web App 網址不同，請核對部署識別碼。',
    'CONFIG',
  );
  console.log('Telegram Client ID = ' + client);
  console.log('勾勾工作桌 = ' + site + 'admin/');
  console.log('BotFather Allowed URLs 新增項目 = ' + callback);
}

// 快取可能提前失效。即使有快取，仍逐次確認期限及允許名單。
function authRecord_(key) {
  const record = JSON.parse(CacheService.getScriptCache().get(key) || 'null');
  requireValue_(record && record.expiresAt > Date.now(), '登入已逾時，請重新登入。', 'AUTH');
  return record;
}

function requireAdmin_(token) {
  const key = 'session:' + authKey_(token);
  const session = authRecord_(key);
  if (!isAdmin_(session.id)) {
    CacheService.getScriptCache().remove(key);
    requireValue_(false, '這個帳號沒有管理權限。', 'FORBIDDEN');
  }
  return session;
}

function authAction_(action, payload, token) {
  switch (action) {
    case 'auth.start':
      return startLogin_(payload.browserKey);
    case 'auth.poll': {
      const attempt = authRecord_('login:' + authKey_(payload.browserKey));
      requireValue_(
        !attempt.error,
        attempt.error === 'FORBIDDEN'
          ? '這個帳號沒有管理權限。'
          : 'Telegram 登入未完成，請重新登入。',
        attempt.error,
      );
      // 只回報狀態。票證須經過完成登入的瀏覽器，不可僅靠輪詢取得。
      return { pending: !attempt.ticketHash };
    }
    case 'auth.exchange':
      return exchangeTicket_(payload);
    case 'auth.session':
      return { expiresAt: requireAdmin_(token).expiresAt };
    case 'auth.logout':
      CacheService.getScriptCache().remove('session:' + authKey_(token));
      return { loggedOut: true };
    default:
      requireValue_(false, '不支援這個操作。', 'NOT_FOUND');
  }
}

function startLogin_(browserKey) {
  const loginKey = 'login:' + authKey_(browserKey);
  const { client, callback } = loginConfig_();
  const state = randomKey_();
  const verifier = randomKey_();
  const nonce = randomKey_();
  const expiresAt = Date.now() + 600000;
  lock_(() => {
    const cache = CacheService.getScriptCache();
    requireValue_(!cache.get(loginKey), '登入請求已使用，請重新登入。', 'AUTH');
    cache.put(loginKey, JSON.stringify({ expiresAt }), 600);
    cache.put(
      'oauth:' + digest_(state),
      JSON.stringify({ loginKey, verifier, nonce, expiresAt }),
      600,
    );
  });
  const query = {
    client_id: client,
    redirect_uri: callback,
    response_type: 'code',
    scope: 'openid profile',
    state,
    nonce,
    code_challenge: digest_(verifier),
    code_challenge_method: 'S256',
  };
  const params = Object.keys(query).map((key) => key + '=' + encodeURIComponent(query[key]));
  return { url: 'https://oauth.telegram.org/auth?' + params.join('&') };
}

function telegramFetch_(path, options) {
  const response = UrlFetchApp.fetch('https://oauth.telegram.org/' + path, {
    ...options,
    muteHttpExceptions: true,
    followRedirects: false,
    validateHttpsCertificates: true,
  });
  requireValue_(response.getResponseCode() === 200, 'Telegram 驗證失敗。', 'AUTH');
  return JSON.parse(response.getContentText());
}

function telegramKey_(kid) {
  const cache = CacheService.getScriptCache();
  const match = (keys) =>
    keys.find(
      (key) =>
        key.kid === kid &&
        key.kty === 'RSA' &&
        (!key.alg || key.alg === 'RS256') &&
        (!key.use || key.use === 'sig') &&
        (!key.key_ops || key.key_ops.includes('verify')),
    );
  let key = match(JSON.parse(cache.get('telegram:jwks') || '[]'));
  if (!key) {
    const keys = telegramFetch_('.well-known/jwks.json', {}).keys;
    key = match(keys);
    cache.put('telegram:jwks', JSON.stringify(keys), 3600);
  }
  requireValue_(
    key && typeof key.n === 'string' && key.n.length >= 342 && key.n.length <= 700,
    'Telegram 金鑰無效。',
    'AUTH',
  );
  return key;
}

function verifyTelegramToken_(token, nonce) {
  const valid = (condition) => requireValue_(condition, 'Telegram 登入憑證無效。', 'AUTH');
  valid(typeof token === 'string' && token.length < 16000);
  const parts = token.split('.');
  valid(parts.length === 3 && parts.every((part) => /^[A-Za-z0-9_-]+$/.test(part)));
  const bytes = (value) => Utilities.base64DecodeWebSafe(value);
  const json = (value) => JSON.parse(Utilities.newBlob(bytes(value)).getDataAsString('UTF-8'));
  const binary = (value) =>
    bytes(value)
      .map((byte) => String.fromCharCode(byte & 255))
      .join('');
  const header = json(parts[0]);
  valid(header.alg === 'RS256' && typeof header.kid === 'string' && !header.crit);
  const jwk = telegramKey_(header.kid);
  const integer = (value) => new Forge_.jsbn.BigInteger(Forge_.util.bytesToHex(binary(value)), 16);
  const publicKey = Forge_.pki.setRsaPublicKey(integer(jwk.n), integer(jwk.e));
  const hash = Forge_.md.sha256.create();
  hash.update(parts[0] + '.' + parts[1], 'utf8');
  valid(publicKey.verify(hash.digest().bytes(), binary(parts[2])));

  const claims = json(parts[1]);
  const now = Math.floor(Date.now() / 1000);
  const client = setting_('TELEGRAM_CLIENT_ID');
  const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  valid(
    claims.iss === 'https://oauth.telegram.org' &&
      audiences.includes(client) &&
      (audiences.length === 1 || claims.azp === client) &&
      (claims.azp === undefined || claims.azp === client) &&
      Number.isInteger(claims.exp) &&
      claims.exp > now &&
      Number.isInteger(claims.iat) &&
      claims.iat >= now - 600 &&
      claims.iat <= now + 60 &&
      (claims.nbf === undefined || (Number.isInteger(claims.nbf) && claims.nbf <= now)) &&
      equal_(claims.nonce, nonce) &&
      typeof claims.sub === 'string' &&
      claims.sub.length > 0,
  );
  // 白名單使用 profile 的 Telegram 數字 ID。sub 和 username 不可替代。
  valid(
    (Number.isSafeInteger(claims.id) && claims.id > 0) ||
      (typeof claims.id === 'string' && /^[1-9]\d{0,15}$/.test(claims.id)),
  );
  return String(claims.id);
}

function completeLogin_(params) {
  const cache = CacheService.getScriptCache();
  const key = 'oauth:' + authKey_(params.state);
  const attempt = lock_(() => {
    const record = authRecord_(key);
    cache.remove(key);
    return record;
  });
  try {
    requireValue_(
      !params.error &&
        typeof params.code === 'string' &&
        params.code.length &&
        params.code.length <= 4000,
      'Telegram 登入已取消。',
      'AUTH',
    );
    const { id: client, secret } = telegramClient_();
    const response = telegramFetch_('token', {
      method: 'post',
      headers: {
        Authorization: 'Basic ' + Utilities.base64Encode(client + ':' + secret),
      },
      payload: {
        grant_type: 'authorization_code',
        client_id: client,
        redirect_uri: callbackUrl_(),
        code: params.code,
        code_verifier: attempt.verifier,
      },
    });
    const id = verifyTelegramToken_(response.id_token, attempt.nonce);
    requireValue_(isAdmin_(id), '這個帳號沒有管理權限。', 'FORBIDDEN');
    const ticket = randomKey_();
    const record = { id, ticketHash: digest_(ticket), expiresAt: Date.now() + 120000 };
    cache.put(attempt.loginKey, JSON.stringify(record), 120);
    return ticket;
  } catch (error) {
    cache.put(
      attempt.loginKey,
      JSON.stringify({
        error: error.gougouCode === 'FORBIDDEN' ? 'FORBIDDEN' : 'AUTH',
        expiresAt: Date.now() + 120000,
      }),
      120,
    );
    throw error;
  }
}

function exchangeTicket_(payload) {
  const key = 'login:' + authKey_(payload.browserKey);
  const ticketHash = authKey_(payload.ticket);
  return lock_(() => {
    const login = authRecord_(key);
    requireValue_(equal_(ticketHash, login.ticketHash), '請從原來的分頁登入。', 'AUTH');
    const cache = CacheService.getScriptCache();
    cache.remove(key);
    requireValue_(isAdmin_(login.id), '這個帳號沒有管理權限。', 'FORBIDDEN');
    const token = randomKey_();
    const expiresAt = Date.now() + 3600000;
    cache.put('session:' + digest_(token), JSON.stringify({ id: login.id, expiresAt }), 3600);
    return { token, expiresAt };
  });
}
