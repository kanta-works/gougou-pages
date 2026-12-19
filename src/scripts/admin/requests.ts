import { api } from '../../services/api';
import { get, button, explain, notice, source, type ImageData } from './ui';

type Summary = {
  receipt: string;
  name: string;
  status: string;
  createdAt: string;
  revision: number;
  hasImage: boolean;
};
type Detail = Summary & { contact: string; details: string; image?: ImageData };
type Deleted = { deleted: true; attachmentTrashed: boolean };
const dialog = get<HTMLDialogElement>('request-detail');
const content = get('detail');
const confirmation = get('delete-confirmation');
const image = get<HTMLImageElement>('attachment');
const status = get<HTMLSelectElement>('progress');
const error = get('detail-message');
let current: Detail | undefined;
let load = 0;
let busy = false;

function forget() {
  current = undefined;
  content.hidden = true;
  confirmation.hidden = true;
  get('request-title').textContent = '委託內容';
  image.removeAttribute('src');
  image.hidden = true;
  get('details').textContent = get('contact').textContent = error.textContent = '';
}
dialog.onclose = () => {
  if (dialog.open) return;
  load++;
  forget();
};
function confirmDeletion(show: boolean) {
  if (!current || busy) return;
  error.textContent = '';
  get('delete-attachment').hidden = !current.hasImage;
  content.hidden = show;
  confirmation.hidden = !show;
  button(show ? 'cancel-delete' : 'delete-request').focus();
}
button('delete-request').onclick = () => confirmDeletion(true);
button('cancel-delete').onclick = () => confirmDeletion(false);
dialog.oncancel = (event) => {
  if (busy || !confirmation.hidden) event.preventDefault();
  if (!confirmation.hidden) confirmDeletion(false);
};

async function read(receipt: string) {
  const key = ++load;
  forget();
  error.textContent = '正在讀取委託…';
  dialog.showModal();
  try {
    const item = await api<Detail>('admin.requests.get', { receipt });
    if (key !== load || !dialog.open) return;
    current = item;
    const receiptLabel = document.createElement('small');
    receiptLabel.textContent = item.receipt;
    get('request-title').replaceChildren(item.name, receiptLabel);
    get('contact').textContent = item.contact;
    get('details').textContent = item.details;
    if (item.image) {
      image.src = source(item.image);
      image.hidden = false;
    }
    status.value = item.status;
    error.textContent = '';
    content.hidden = false;
  } catch (e) {
    if (key === load) error.textContent = explain(e);
  }
}
function setBusy(value: boolean) {
  busy = status.disabled = value;
  for (const control of dialog.querySelectorAll('button')) control.disabled = value;
}

async function change(action: 'update' | 'delete') {
  const deleting = action === 'delete';
  const view = deleting ? confirmation : content;
  if (!current || busy || !dialog.open || view.hidden) return;
  const key = load;
  const { receipt, revision } = current;
  setBusy(true);
  error.textContent = deleting ? '正在刪除委託…' : '正在儲存狀態…';
  let message = '已儲存處理狀態。請另外聯繫委託人。';
  try {
    if (deleting) {
      const result = await api<Deleted>('admin.requests.delete', { receipt, revision });
      if (result?.deleted !== true) throw new Error('無法確認刪除結果，請重新整理信箱。');
      message = result.attachmentTrashed
        ? '已刪除委託，參考圖已移到 Google Drive 垃圾桶。'
        : '已刪除委託。';
    } else {
      await api<Detail>('admin.requests.update', { receipt, revision, status: status.value });
    }
  } catch (e) {
    if (key === load && dialog.open) error.textContent = explain(e);
    return;
  } finally {
    setBusy(false);
  }
  if (key !== load || !dialog.open) return;
  dialog.close();
  if (deleting) {
    // 先移除已確認刪除的信件，即使重新讀取信箱失敗也不留下舊資料。
    const list = get('inbox');
    for (const row of list.querySelectorAll('button')) {
      if (row.dataset.receipt === receipt) row.remove();
    }
    get('count').textContent = String(list.childElementCount);
    if (!list.childElementCount) list.textContent = '目前還沒有來信。';
    button('mail').focus({ preventScroll: true });
  }
  notice(message);
  await refreshRequests().catch(() => notice(message + '信箱更新失敗，請重新整理。'));
}
button('update').onclick = () => change('update');
button('confirm-delete').onclick = () => change('delete');

let sequence = 0;
export async function refreshRequests() {
  const key = ++sequence;
  const { requests } = await api<{ requests: Summary[] }>('admin.requests.list');
  if (key !== sequence) return;
  const list = get('inbox');
  get('count').textContent = String(requests.length);
  list.textContent = requests.length ? '' : '目前還沒有來信。';
  for (const item of requests) {
    const entry = document.createElement('button');
    entry.className = 'letter-row';
    entry.dataset.receipt = item.receipt;
    const date = document.createElement('small');
    date.textContent =
      new Date(item.createdAt).toLocaleString('zh-TW', {
        timeZone: 'Asia/Taipei',
        month: 'numeric',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      }) +
      ' ｜ ' +
      item.receipt;
    const title = document.createElement('strong');
    title.textContent = item.name + (item.hasImage ? ' ・ 附參考圖' : '');
    const label = document.createElement('span');
    label.textContent = item.status;
    entry.append(title, date, label);
    entry.onclick = () => read(item.receipt);
    list.append(entry);
  }
}
