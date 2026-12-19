import { api } from '../services/api';

type Draft = { requestId: string; name: string; contact: string; details: string; file?: File };
const find = <T extends HTMLElement = HTMLElement>(selector: string) =>
  document.querySelector<T>(selector)!;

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
    if (submit.disabled) return;
    submit.disabled = edit.disabled = true;
    let closed = false;
    problem.textContent = '';
    try {
      if (review.hidden || !draft) {
        await confirmDetails();
        return;
      }
      find('#submit span').textContent = '送出中…';
      const { file, ...data } = draft;
      const attachment = file ? { type: file.type, data: await encode(file) } : undefined;
      const { receipt } = await api<{ receipt: string }>('requests.submit', {
        ...data,
        consent: consent.checked,
        telegramConsent: consent.checked,
        website: find<HTMLInputElement>('#website').value,
        ...(attachment ? { image: attachment } : {}),
      });
      if (typeof receipt !== 'string' || !receipt.trim()) throw new Error('NO_RECEIPT');
      clearPreview();
      form.reset();
      draft = undefined;
      form.hidden = true;
      find('#receipt').textContent = receipt;
      find('#done').hidden = false;
      find('#done h2').focus();
    } catch (error) {
      const code = error instanceof Error && 'code' in error ? error.code : '';
      if (code === 'CLOSED') {
        // 可能是更新前開啟的分頁。保留內容供複製，避免在同一頁繼續投遞。
        closed = true;
        find('.notice').dataset.open = 'false';
        find('.notice .label').textContent = '暫停接單';
        find('#commission-note').hidden = true;
        find('#blocked').textContent =
          '勾勾已暫停收件，這筆委託尚未送出。內容還留在這個分頁，請先複製保存。';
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
      edit.disabled = false;
      submit.disabled = closed || form.hidden;
      find('#submit span').textContent = review.hidden ? '確認內容' : '送出委託';
    }
  };

  fields.disabled = submit.disabled = false;
}

const form = document.querySelector<HTMLFormElement>('#request');
if (form) enableRequest(form);
