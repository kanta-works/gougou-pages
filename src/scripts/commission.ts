import { api } from '../services/api';

type Status = { open: boolean; revision: number };
type Draft = { requestId: string; name: string; contact: string; details: string; file?: File };
const find = <T extends HTMLElement = HTMLElement>(selector: string) =>
  document.querySelector<T>(selector)!;

const notice = find('.notice[data-remote]');
const note = find('#commission-note');
const header = document.querySelector('#commission-link');
const link = document.querySelector<HTMLAnchorElement>('[data-request-link]');
const retry = find<HTMLButtonElement>('#recheck');
const form = document.querySelector<HTMLFormElement>('#request');
let open = false;
let busy = false;
let done = false;
let version = 0;
let checking = false;
let timer = 0;

function render(value: boolean | null) {
  if (done) return;
  open = value === true;
  notice.dataset.open = String(open);
  if (header) {
    header.classList.toggle('open', open);
    header.textContent = open ? '開放委託' : '委託資訊';
  }
  find('.notice .label').textContent = open ? '開放委託' : value === null ? '尚未確認' : '暫停接單';
  note.textContent = open
    ? note.dataset.opened!
    : value === null
      ? '暫時無法確認收件狀態，請稍後重試。'
      : note.dataset.closed!;
  retry.hidden = value !== null;
  find('#commission-social').hidden = open;
  if (link) link.hidden = !open;
  if (form) {
    // 已填過的資料只留在這個分頁，關單或網路異常時仍可查看。
    form.hidden = !open && !form.dataset.dirty;
    find<HTMLButtonElement>('#submit').disabled = !open || busy;
    find('#blocked').textContent = open
      ? ''
      : value === null
        ? '暫時無法確認收件狀態。內容還留在這個分頁，請稍後重試。'
        : '勾勾暫停收件了。內容還留在這個分頁，重新開放後即可送出。';
  }
}

async function refresh() {
  if (checking || done || document.hidden) return;
  window.clearTimeout(timer);
  const active = ++version;
  checking = retry.disabled = true;
  try {
    const result = await api<Status>('commission.status');
    if (active !== version) return;
    if (
      typeof result?.open !== 'boolean' ||
      !Number.isSafeInteger(result.revision) ||
      result.revision < 0
    )
      throw new Error('INVALID');
    render(result.open);
  } catch {
    if (active === version) render(null);
  } finally {
    checking = retry.disabled = false;
    if (!done) timer = window.setTimeout(refresh, 60_000);
  }
}

function encode(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1]);
    reader.onerror = () => reject(new Error('IMAGE'));
    reader.readAsDataURL(file);
  });
}

function enableRequest(form: HTMLFormElement) {
  const fields = find<HTMLFieldSetElement>('#fields');
  const name = find<HTMLInputElement>('#nickname');
  const contact = find<HTMLInputElement>('#contact');
  const details = find<HTMLTextAreaElement>('#details');
  const consent = find<HTMLInputElement>('#consent');
  const image = find<HTMLInputElement>('#image');
  const preview = find<HTMLImageElement>('#preview');
  const review = find('#review');
  const problem = find('#problem');
  const submit = find<HTMLButtonElement>('#submit');
  const edit = find<HTMLButtonElement>('#edit');
  let draft: Draft | undefined;

  form.oninput = () => {
    form.dataset.dirty = 'true';
  };
  for (const input of [name, contact, details]) {
    input.addEventListener('input', () => input.setCustomValidity(''));
  }
  function checkImage() {
    const file = image.files?.[0];
    find('#remove').hidden = !file;
    const invalid =
      file &&
      (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) ||
        file.size === 0 ||
        file.size > 5 * 1024 * 1024);
    image.setCustomValidity(invalid ? '請選擇一張有效的 JPG、PNG 或 WebP，大小不超過 5 MiB。' : '');
    image.reportValidity();
  }
  image.onchange = checkImage;
  find('#remove').onclick = () => {
    image.value = '';
    checkImage();
    image.focus();
  };
  function clearPreview() {
    if (preview.src) URL.revokeObjectURL(preview.src);
    preview.removeAttribute('src');
    preview.hidden = true;
  }

  async function confirmDetails() {
    for (const input of [name, contact, details]) {
      input.setCustomValidity(input.value.trim() ? '' : '請填寫內容，不能只輸入空格。');
    }
    if (!form.reportValidity()) return;
    const data = {
      name: name.value.trim(),
      contact: contact.value.trim(),
      details: details.value.trim(),
      file: image.files?.[0],
    };
    if (data.file) {
      preview.src = URL.createObjectURL(data.file);
      try {
        await preview.decode();
      } catch {
        clearPreview();
        image.setCustomValidity('圖片無法開啟，請換一張或移除。');
        image.reportValidity();
        return;
      }
      if (
        !open ||
        data.file !== image.files?.[0] ||
        data.name !== name.value.trim() ||
        data.contact !== contact.value.trim() ||
        data.details !== details.value.trim() ||
        !consent.checked
      ) {
        clearPreview();
        return;
      }
      preview.hidden = false;
    }
    // 網路逾時後也能原樣重試。只有變更內容才建立新編號。
    if (
      !draft ||
      draft.name !== data.name ||
      draft.contact !== data.contact ||
      draft.details !== data.details ||
      draft.file !== data.file
    ) {
      draft = { requestId: crypto.randomUUID(), ...data };
    }
    find('#review-name').textContent = data.name;
    find('#review-contact').textContent = data.contact;
    find('#review-details').textContent = data.details;
    find('#filename').textContent = data.file?.name ?? '未附圖';
    fields.hidden = fields.disabled = true;
    review.hidden = edit.hidden = false;
    find('#review h2').focus();
  }

  edit.onclick = () => {
    clearPreview();
    review.hidden = edit.hidden = true;
    fields.hidden = fields.disabled = false;
    problem.textContent = '';
    find('#submit span').textContent = '確認內容';
    name.focus();
  };

  form.onsubmit = async (event) => {
    event.preventDefault();
    if (busy || !open || done) return;
    busy = submit.disabled = edit.disabled = true;
    problem.textContent = '';
    try {
      if (review.hidden || !draft) {
        await confirmDetails();
        return;
      }
      find('#submit span').textContent = '送出中…';
      const { file, ...data } = draft;
      const attachment = file ? { type: file.type, data: await encode(file) } : undefined;
      if (!open) return;
      const { receipt } = await api<{ receipt: string }>('requests.submit', {
        ...data,
        consent: consent.checked,
        telegramConsent: consent.checked,
        website: find<HTMLInputElement>('#website').value,
        ...(attachment ? { image: attachment } : {}),
      });
      if (typeof receipt !== 'string' || !receipt.trim()) throw new Error('NO_RECEIPT');
      done = true;
      window.clearTimeout(timer);
      clearPreview();
      form.reset();
      draft = undefined;
      form.hidden = retry.hidden = find('#commission-social').hidden = true;
      find('#receipt').textContent = receipt;
      find('#done').hidden = false;
      find('#done h2').focus();
    } catch (error) {
      const code = error instanceof Error && 'code' in error ? error.code : '';
      if (code === 'CLOSED') {
        version++;
        render(false);
      } else if (code === 'RATE_LIMIT') {
        problem.textContent = '短時間內收到太多委託，請稍後再試。';
      } else if (code === 'VALIDATION') {
        problem.textContent = '請返回檢查文字、參考圖和資料用途同意欄。';
      } else if (code === 'CONFLICT') {
        problem.textContent = '此編號已收到其他內容。請聯絡勾勾確認，避免重複投遞。';
      } else {
        problem.textContent = '尚未收到回覆，請用相同內容再試一次。';
      }
    } finally {
      busy = edit.disabled = false;
      submit.disabled = !open;
      find('#submit span').textContent = review.hidden ? '確認內容' : '送出委託';
    }
  };
}

if (form) enableRequest(form);
retry.onclick = refresh;
document.querySelector('#commission')?.addEventListener('toggle', () => {
  if (find<HTMLDialogElement>('#commission').open) void refresh();
});
window.addEventListener('online', refresh);
window.addEventListener('offline', () => {
  version++;
  render(null);
});
window.addEventListener('pageshow', (event) => {
  if (event.persisted) void refresh();
});
document.addEventListener('visibilitychange', refresh);
note.textContent = '正在確認收件狀態…';
void refresh();
