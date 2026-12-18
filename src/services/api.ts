const fullEndpoint = import.meta.env.PUBLIC_GAS_URL?.trim() || '';
const loginEndpoint = import.meta.env.PUBLIC_LOGIN_GAS_URL?.trim() || '';
const endpoint = fullEndpoint || loginEndpoint;
export const configured = Boolean(fullEndpoint);
export const loginOnly = !configured && Boolean(loginEndpoint);
// 兩種部署沿用同一個 /exec。不能把登入取得的憑證送到另一個專案。
export const loginConfigured =
  /^https:\/\/script\.google\.com\/macros\/s\/[a-zA-Z0-9_-]+\/exec$/.test(endpoint) &&
  (!loginEndpoint || loginEndpoint === endpoint);

export class ApiError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
  }
}

type Send = (text: string, timeout: number) => Promise<string>;
type Session = { token: string; expiresAt: number };
type Envelope<T> = { ok: true; data: T } | { ok: false; error: { code: string; message: string } };
let bridge: Promise<Send> | undefined;
let session: Session | undefined;
let expiryTimer: number | undefined;

const keyFormat = /^[a-f0-9]{64}$/;
const gasOrigin = /^https:\/\/[a-z0-9-]+-script\.googleusercontent\.com$/;
const randomKey = () =>
  [...crypto.getRandomValues(new Uint8Array(32))]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');

function networkError() {
  return new ApiError('NETWORK', '無法確認操作結果，請保留這一頁並重試。');
}

// Html Service 會在外層框架下建立額外的 sandbox。只信任這個框架內的 Google 來源。
function belongsTo(source: MessageEventSource | null, outer: Window | null): source is Window {
  if (!source || !outer) return false;
  try {
    // WindowProxy 跨來源只讀取允許的 parent，不列舉或探測其他屬性。
    const peer = source as Window;
    return peer === outer || peer.parent === outer || peer.parent?.parent === outer;
  } catch {
    return false;
  }
}

function connect(): Promise<Send> {
  return new Promise((resolve, reject) => {
    const channel = randomKey();
    const frame = document.createElement('iframe');
    frame.hidden = true;
    frame.title = '勾勾網站連線';
    frame.referrerPolicy = 'no-referrer';
    let peer: Window | undefined;
    let origin: string;
    const waiting = new Map<string, { finish: (text?: string) => void }>();
    const startup = window.setTimeout(disconnect, 25000);

    function disconnect() {
      window.clearTimeout(startup);
      window.removeEventListener('message', receive);
      frame.remove();
      bridge = undefined;
      for (const task of waiting.values()) task.finish();
      reject(networkError());
    }

    function receive(event: MessageEvent) {
      const message = event.data;
      if (
        !message ||
        message.channel !== channel ||
        !gasOrigin.test(event.origin) ||
        !belongsTo(event.source, frame.contentWindow)
      )
        return;
      if (!peer && message.type === 'gougou:ready') {
        peer = event.source;
        origin = event.origin;
        window.clearTimeout(startup);
        resolve(send);
      } else if (
        message.type === 'gougou:response' &&
        peer === event.source &&
        origin === event.origin &&
        typeof message.result === 'string'
      ) {
        waiting.get(message.id)?.finish(message.result);
      }
    }

    // 修改可能已經寫入。遇到中斷只報錯，不自動換通道重送。
    const send: Send = (text, timeout) =>
      new Promise((done, fail) => {
        const id = crypto.randomUUID();
        const timer = window.setTimeout(disconnect, timeout);
        waiting.set(id, {
          finish(result) {
            window.clearTimeout(timer);
            waiting.delete(id);
            if (result === undefined) fail(networkError());
            else done(result);
          },
        });
        try {
          peer!.postMessage({ type: 'gougou:request', channel, id, text }, origin);
        } catch {
          disconnect();
        }
      });
    window.addEventListener('message', receive);
    frame.src = endpoint + '?bridge=' + channel;
    document.body.append(frame);
  });
}

async function sendRequest<T>(action: string, payload: object, token?: string): Promise<T> {
  if (!endpoint) throw new ApiError('NOT_CONFIGURED', '服務尚未啟用。');
  if (!loginConfigured) throw new ApiError('CONFIG', '服務網址尚未設定完成。');
  if (loginOnly && !action.startsWith('auth.'))
    throw new ApiError('NOT_CONFIGURED', '作品管理與委託功能尚未開放。');
  const text = JSON.stringify({ action, payload, token });
  const upload = action === 'requests.submit' || action === 'admin.works.save';
  if (text.length > (upload ? 7100000 : 40000)) throw new ApiError('VALIDATION', '送出內容過長。');
  const send = await (bridge ??= connect());
  const result = await send(text, upload || action.startsWith('admin.') ? 120000 : 30000);
  let response: Envelope<T>;
  try {
    response = JSON.parse(result);
  } catch {
    throw networkError();
  }
  if (response?.ok === true) return response.data;
  if (
    response?.ok === false &&
    typeof response.error?.code === 'string' &&
    typeof response.error.message === 'string'
  )
    throw new ApiError(response.error.code, response.error.message);
  throw networkError();
}

function clearSession(expired: boolean) {
  session = undefined;
  window.clearTimeout(expiryTimer);
  if (expired) window.dispatchEvent(new Event('gougou:auth-expired'));
}

export async function api<T>(action: string, payload: object = {}): Promise<T> {
  const requiresLogin = action.startsWith('admin.') || action === 'auth.session';
  const current = requiresLogin ? session : undefined;
  if (requiresLogin && (!current || current.expiresAt <= Date.now())) {
    if (current) clearSession(true);
    throw new ApiError('AUTH', '請重新登入。');
  }
  try {
    const result = await sendRequest<T>(action, payload, current?.token);
    // 登出前發出的請求可能較晚抵達，不可再把私人資料畫在畫面上。
    if (current && (current !== session || current.expiresAt <= Date.now()))
      throw new ApiError('AUTH', '請重新登入。');
    return result;
  } catch (error) {
    if (
      current &&
      current === session &&
      error instanceof ApiError &&
      ['AUTH', 'FORBIDDEN'].includes(error.code)
    )
      clearSession(true);
    throw error;
  }
}

export async function logout(): Promise<void> {
  const current = session;
  clearSession(false);
  if (current) await sendRequest('auth.logout', {}, current.token);
}

// 若瀏覽器隔離 opener，從回呼頁按「返回工作桌」時轉交票證。
// 只有發起登入的分頁知道 browserKey。其他分頁即使拿到票證也不能兌換。
if (typeof window !== 'undefined' && /\/admin\/$/.test(window.location.pathname)) {
  const match = /^#gougou-ticket=([a-f0-9]{64})\.([a-f0-9]{64})$/.exec(window.location.hash);
  if (match) {
    history.replaceState(history.state, '', window.location.pathname + window.location.search);
    if (typeof BroadcastChannel !== 'undefined') {
      const relay = new BroadcastChannel('gougou:login:' + match[1]);
      relay.onmessage = ({ data }) => {
        if (data === 'received') window.close();
      };
      relay.postMessage(match[2]);
      window.setTimeout(() => relay.close(), 15000);
    }
  }
}

export async function login(): Promise<void> {
  if (!loginConfigured) throw new ApiError('NOT_CONFIGURED', 'Telegram 登入尚未開放。');
  const popup = window.open('about:blank', '_blank', 'popup,width=520,height=720');
  if (!popup) throw new ApiError('POPUP_BLOCKED', '請允許本站開啟彈出式視窗，再按一次登入。');
  const browserKey = randomKey();
  let ticket: string | undefined;
  let relay: BroadcastChannel | undefined;
  function receive(event: MessageEvent) {
    if (
      gasOrigin.test(event.origin) &&
      belongsTo(event.source, popup) &&
      event.data?.type === 'gougou:ticket' &&
      keyFormat.test(event.data.ticket)
    )
      ticket = event.data.ticket;
  }
  try {
    const start = await api<{ url: string }>('auth.start', { browserKey });
    const url = new URL(start.url);
    const state = url.searchParams.get('state') || '';
    if (
      url.origin !== 'https://oauth.telegram.org' ||
      url.pathname !== '/auth' ||
      url.username || url.password ||
      url.searchParams.getAll('redirect_uri').length !== 1 ||
      url.searchParams.get('redirect_uri') !== endpoint ||
      !keyFormat.test(state)
    )
      throw new ApiError('CONFIG', '請確認 Telegram 登入設定。');
    window.addEventListener('message', receive);
    if (typeof BroadcastChannel !== 'undefined') {
      relay = new BroadcastChannel('gougou:login:' + state);
      relay.onmessage = ({ data }) => {
        if (typeof data === 'string' && keyFormat.test(data)) {
          ticket = data;
          relay?.postMessage('received');
        }
      };
    }
    popup.location.replace(url.href);
    const deadline = Date.now() + 600000;
    let closedAt = 0;
    let observedOpen = false;
    while (!ticket && Date.now() < deadline) {
      await new Promise((resolve) => window.setTimeout(resolve, 2500));
      if (ticket) break;
      const status = await api<{ pending: boolean }>('auth.poll', { browserKey });
      // 跨來源隔離可能使仍在登入的視窗從一開始就回報 closed。
      if (!popup.closed) observedOpen = true;
      if (observedOpen && popup.closed && status.pending) {
        if (!closedAt) closedAt = Date.now();
        if (Date.now() - closedAt > 5000)
          throw new ApiError('AUTH', '登入視窗已關閉，請重新登入。');
      }
    }
    if (!ticket) throw new ApiError('AUTH', '登入已逾時，請重新登入。');
    const result = await api<Session>('auth.exchange', { browserKey, ticket });
    if (
      !keyFormat.test(result.token) ||
      !Number.isSafeInteger(result.expiresAt) ||
      result.expiresAt <= Date.now()
    )
      throw new ApiError('AUTH', '請重新登入。');
    clearSession(false);
    session = result;
    expiryTimer = window.setTimeout(() => clearSession(true), result.expiresAt - Date.now());
  } finally {
    window.removeEventListener('message', receive);
    relay?.close();
    popup.close();
  }
}
