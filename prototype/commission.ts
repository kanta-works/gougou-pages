import { connectVisitor, type Submission } from './channel';
import { validImage } from './model';

const find = <T extends HTMLElement = HTMLElement>(selector: string) =>
  document.querySelector<T>(selector)!;
const form = find<HTMLFormElement>('#request');
const fields = find<HTMLFieldSetElement>('#fields');
const name = find<HTMLInputElement>('#nickname');
const contact = find<HTMLInputElement>('#contact');
const details = find<HTMLTextAreaElement>('#details');
const image = find<HTMLInputElement>('#image');
const review = find('#review');
const preview = find<HTMLImageElement>('#preview');
const edit = find<HTMLButtonElement>('#edit');
const submit = find<HTMLButtonElement>('#submit');
const problem = find('#problem');
const status = find('#status');
const notice = find('#notice');

let open: boolean | null = null;
let pending = false;
let draft: Submission | undefined;
let completed = false;

function update(next: boolean | null) {
  if (completed || (next === open && notice.textContent)) return;
  open = next;
  if (open) {
    form.hidden = false;
    find('#letter').classList.add('writing');
  }
  status.classList.toggle('open', open === true);
  status.textContent = open ? '開放委託' : open === false ? '暫停接單' : '無法確認收件狀態';
  find('#admin').hidden = open !== null;
  if (open === null) {
    notice.textContent = form.hidden
      ? '請從本機管理頁開啟試填頁，並保留管理分頁。'
      : '管理頁已斷線，內容還留在這個分頁。請先確認管理頁是否開啟。';
  } else if (!open) {
    notice.textContent = form.hidden
      ? '勾勾目前暫停收件。從管理頁開放後，就能在這裡試填。'
      : '勾勾暫停收件了。內容還留在這個分頁，重新開放後即可送出。';
  } else {
    notice.textContent = '請用範例試填，並保持管理頁開啟。';
  }
  submit.disabled = pending || !open;
}

const client = connectVisitor(update);
// 從書籤或網址列直接進入時，沒有對應的管理分頁可回應。
if (!location.hash) update(null);
else
  window.setTimeout(() => {
    if (open === null) update(null);
  }, 1500);

for (const input of [name, contact, details]) {
  input.addEventListener('input', () => input.setCustomValidity(''));
}
find('#sample').onclick = () => {
  name.value = '小麥';
  contact.value = 'wheat@example.com';
  details.value = '想畫一張頭像，讓戴著紅領巾的小狗抱著一片披薩。背景想用晴天的藍色！';
  for (const input of [name, contact, details]) input.setCustomValidity('');
  name.focus();
};

function checkImage() {
  const file = image.files?.[0];
  find('#remove').hidden = !file;
  image.setCustomValidity(
    file && !validImage(file) ? '請選擇一張有效的 JPG、PNG 或 WebP，大小不超過 5 MiB。' : '',
  );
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
    image: image.files?.[0],
  };
  if (data.image) {
    const src = URL.createObjectURL(data.image);
    const candidate = new Image();
    candidate.src = src;
    submit.disabled = true;
    try {
      await candidate.decode();
    } catch {
      image.setCustomValidity('圖片無法開啟，請換一張或移除。');
      image.reportValidity();
      return;
    } finally {
      URL.revokeObjectURL(src);
      submit.disabled = !open;
    }
    if (
      !open ||
      image.files?.[0] !== data.image ||
      name.value.trim() !== data.name ||
      contact.value.trim() !== data.contact ||
      details.value.trim() !== data.details
    )
      return;
  }
  // 逾時或返回查看後，只有實際變更內容才產生新的投遞識別碼。
  if (
    !draft ||
    draft.name !== data.name ||
    draft.contact !== data.contact ||
    draft.details !== data.details ||
    draft.image !== data.image
  ) {
    draft = { requestId: crypto.randomUUID(), ...data };
  }
  find('#review-name').textContent = data.name;
  find('#review-contact').textContent = data.contact;
  find('#review-details').textContent = data.details;
  find('#filename').textContent = data.image?.name ?? '未附圖';
  if (data.image) {
    preview.src = URL.createObjectURL(data.image);
    preview.hidden = false;
  }
  fields.disabled = fields.hidden = find('#sample').hidden = true;
  review.hidden = edit.hidden = false;
  find('#submit span').textContent = '送出委託';
  find('#review h2').focus();
}

edit.onclick = () => {
  clearPreview();
  review.hidden = edit.hidden = true;
  fields.disabled = fields.hidden = find('#sample').hidden = false;
  problem.textContent = '';
  find('#submit span').textContent = '確認內容';
  name.focus();
};

form.onsubmit = async (event) => {
  event.preventDefault();
  if (pending || !open || completed) return;
  if (review.hidden || !draft) return confirmDetails();
  pending = submit.disabled = edit.disabled = true;
  find('#submit span').textContent = '送出中…';
  problem.textContent = '';
  try {
    const { receipt } = await client.submit(draft);
    completed = true;
    clearPreview();
    form.reset();
    draft = undefined;
    form.hidden = find('#intro').hidden = status.hidden = true;
    find('#letter').classList.remove('writing');
    find('#receipt').textContent = receipt;
    find('#done').hidden = false;
    find('#done h2').focus();
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'OFFLINE';
    if (reason === 'CLOSED') update(false);
    if (reason === 'OFFLINE') update(null);
    problem.textContent =
      reason === 'CLOSED'
        ? '收件已暫停，這次沒有送出。'
        : reason === 'INVALID'
          ? '請返回檢查欄位及參考圖。'
          : reason === 'CONFLICT'
            ? '這個編號已收到其他內容，請先查看管理頁的收件匣。'
            : '尚未收到回覆。連線恢復後，請以相同內容重試。';
  } finally {
    pending = edit.disabled = false;
    submit.disabled = !open;
    find('#submit span').textContent = '送出委託';
  }
};
