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
const dialog = get<HTMLDialogElement>('request-detail');
const content = get('detail');
const image = get<HTMLImageElement>('attachment');
const status = get<HTMLSelectElement>('progress');
const error = get('detail-message');
let current: Detail | undefined;
let load = 0;

function forget() {
  current = undefined;
  content.hidden = true;
  image.removeAttribute('src');
  image.hidden = true;
  get('details').textContent = get('contact').textContent = error.textContent = '';
}
dialog.onclose = () => {
  load++;
  forget();
};
async function read(receipt: string) {
  const key = ++load;
  forget();
  get('request-title').textContent = '委託內容';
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
button('update').onclick = async () => {
  if (!current) return;
  const key = load;
  button('update').disabled = true;
  const { receipt, revision } = current;
  try {
    const next = await api<Detail>('admin.requests.update', {
      receipt,
      revision,
      status: status.value,
    });
    if (key === load) {
      current = next;
      dialog.close();
    }
    notice('已儲存處理狀態。請另外聯繫委託人。');
    await refreshRequests();
  } catch (e) {
    if (key === load) error.textContent = explain(e);
    else notice(explain(e));
  } finally {
    button('update').disabled = false;
  }
};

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
