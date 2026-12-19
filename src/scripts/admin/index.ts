import { api, ApiError, configured, login, loginConfigured, logout } from '../../services/api';
import { home } from '../../data/site';
import { get, button, notice, explain } from './ui';
import { refreshRequests } from './requests';
import { refreshWorks } from './works';

const loginButton = button('login');
const desk = get('desk');
const welcome = get('welcome');
const toggle = button('toggle');
const redeploy = button('redeploy');
type Status = { open: boolean; revision: number };
type Deployment = 'queued' | 'failed' | 'current' | 'pending' | 'unknown';
const hints: Record<Deployment, string> = {
  current: '公開網站已同步。',
  queued: '已排入部署，請稍後按「重新整理」確認網站是否已更新。',
  failed: '收件設定已儲存，但未確認部署成功。請重試。',
  pending: '公開網站尚未同步。若部署失敗，可重新部署。',
  unknown: '暫時無法核對公開網站，請稍後重新整理。',
};
let state: Status | undefined;
let changing = false;
let serial = 0;

function renderState(next?: Status, deployment: Deployment = 'unknown') {
  state = next;
  toggle.disabled = changing || !next;
  get('status').textContent = next ? (next.open ? '開放委託' : '暫停接單') : '無法確認';
  get('hint').textContent = changing
    ? '正在更新收件設定並要求部署…'
    : next
      ? hints[deployment]
      : '請重新整理收件狀態。';
  redeploy.hidden = changing || !next || !['failed', 'pending'].includes(deployment);
  toggle.textContent = changing ? '儲存中…' : next?.open ? '暫停接單' : '開放委託';
}

// 只有工作桌核對 Pages 已發布的版本。訪客直接讀取建置好的 HTML。
async function publishedState(): Promise<Status | undefined> {
  try {
    const response = await fetch(home + 'commission-state.json?check=' + Date.now(), {
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) return;
    const value = await response.json();
    if (typeof value?.open === 'boolean' && Number.isSafeInteger(value.revision)) return value;
  } catch {
    // Pages 暫時無法連線時仍允許管理員關單。
  }
}

async function refreshState() {
  if (changing) return;
  const id = ++serial;
  try {
    const [result, published] = await Promise.all([
      api<Status>('commission.status'),
      publishedState(),
    ]);
    if (id !== serial) return;
    const synced = published?.revision === result.revision && published.open === result.open;
    renderState(result, !published ? 'unknown' : synced ? 'current' : 'pending');
  } catch (error) {
    if (id === serial) renderState();
    throw error;
  }
}
async function updateCommission(retry: boolean) {
  if (!state || changing) return;
  const payload = { open: retry ? state.open : !state.open, revision: state.revision };
  changing = true;
  serial++;
  renderState(state);
  try {
    const result = await api<Status & { deployment: 'queued' | 'failed' }>(
      'admin.commission.set',
      payload,
    );
    changing = false;
    renderState(result, result.deployment === 'queued' ? 'queued' : 'failed');
  } catch (error) {
    changing = false;
    renderState();
    notice(explain(error));
    await refreshState().catch(() => {});
  }
}
toggle.onclick = () => updateCommission(false);
redeploy.onclick = () => updateCommission(true);

async function refresh() {
  const reload = button('reload');
  if (!configured || reload.disabled || desk.hidden) return;
  reload.disabled = true;
  const results = await Promise.allSettled([refreshState(), refreshWorks(), refreshRequests()]);
  const failed = results.find((r) => r.status === 'rejected');
  if (failed) notice(explain(failed.reason));
  reload.disabled = false;
}
button('reload').onclick = refresh;
for (const id of ['works', 'mail']) {
  button(id).onclick = () => {
    const works = id === 'works';
    button('works').setAttribute('aria-pressed', String(works));
    button('mail').setAttribute('aria-pressed', String(!works));
    get('portfolio').hidden = !works;
    get('inbox').hidden = works;
    (works ? refreshWorks() : refreshRequests()).catch((error) => notice(explain(error)));
  };
}
for (const close of document.querySelectorAll<HTMLButtonElement>('[data-close]'))
  close.onclick = () => close.closest('dialog')!.close();

const prompt = get('login-message');
loginButton.disabled = !loginConfigured;
loginButton.onclick = async () => {
  loginButton.disabled = true;
  prompt.textContent = '請在 Telegram 視窗中完成登入，再回到這裡。';
  try {
    await login();
    welcome.hidden = true;
    desk.hidden = false;
    get('status').focus();
    if (configured) await refresh();
  } catch (e) {
    if (e instanceof ApiError && e.code === 'CONFIG')
      prompt.textContent = 'Telegram 登入尚未設定完成，請稍後再試。';
    else if (e instanceof ApiError && e.code === 'NETWORK')
      prompt.textContent = '暫時無法連上登入服務，請稍後再試。';
    else prompt.textContent = explain(e);
  } finally {
    loginButton.disabled = !loginConfigured;
  }
};

function hidePrivate() {
  document.querySelectorAll('dialog[open]').forEach((d) => (d as HTMLDialogElement).close());
  desk.hidden = true;
  get('inbox').replaceChildren();
  get('gallery').replaceChildren();
  welcome.hidden = false;
  loginButton.disabled = true;
}
button('logout').onclick = async () => {
  hidePrivate();
  prompt.textContent = '正在登出…';
  try {
    await logout();
  } finally {
    location.reload();
  }
};
window.addEventListener('gougou:auth-expired', () => {
  hidePrivate();
  location.reload();
});
window.addEventListener('pagehide', hidePrivate);
window.addEventListener('pageshow', (e) => {
  if (e.persisted) location.reload();
});
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && !desk.hidden)
    api('auth.session')
      .then(refresh)
      .catch((error) => notice(explain(error)));
});
