import { api, ApiError, configured, login, loginConfigured, logout } from '../../services/api';
import { get, button, notice, explain } from './ui';
import { refreshRequests } from './requests';
import { refreshWorks } from './works';

const loginButton = button('login');
const desk = get('desk');
const welcome = get('welcome');
const toggle = button('toggle');
type Status = { open: boolean; revision: number };
let state: Status | undefined;
let changing = false;
let serial = 0;

function renderState(next?: Status) {
  state = next;
  toggle.disabled = changing || !next;
  get('status').textContent = next ? (next.open ? '開放委託' : '暫停接單') : '無法確認';
  get('hint').textContent = next
    ? next.open
      ? '收到委託後，再決定是否接案。'
      : '已收到的委託會留在信箱。'
    : '請重新整理收件狀態。';
  toggle.textContent = changing ? '儲存中…' : next?.open ? '暫停接單' : '開放委託';
}
async function refreshState() {
  if (changing) return;
  const id = ++serial;
  try {
    const result = await api<Status>('commission.status');
    if (id === serial) renderState(result);
  } catch (error) {
    if (id === serial) renderState();
    throw error;
  }
}
toggle.onclick = async () => {
  if (!state || changing) return;
  const payload = { open: !state.open, revision: state.revision };
  changing = true;
  serial++;
  renderState(state);
  try {
    const result = await api<Status>('admin.commission.set', payload);
    changing = false;
    renderState(result);
    notice(result.open ? '委託已開放' : '已暫停收件');
  } catch (error) {
    changing = false;
    renderState();
    notice(explain(error));
    await refreshState().catch(() => {});
  }
};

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
