import { api } from '../../services/api';
import { home, site } from '../../data/site';
import { get, button, notice, explain, source, type ImageData } from './ui';

type Fields = { id: string; title: string; imageAlt: string; order: number; hasImage: boolean };
type Job = {
  status: 'queued' | 'processing' | 'saved' | 'deployed' | 'failed';
  operation: 'publish' | 'unpublish';
  saved: boolean;
};
type Item = { id: string; revision: number; draft?: Fields; published?: Fields; job?: Job };
const label = {
  queued: '待發布',
  processing: '發布中',
  saved: '已保存，部署中',
  deployed: '已上線',
  failed: '發布失敗',
};
const active = (item: Item) =>
  !!item.job && ['queued', 'processing', 'saved'].includes(item.job.status);
const fields = (item: Item) => (item.draft ?? item.published)!;
const gallery = get('gallery');
const editor = get<HTMLDialogElement>('editor');
const form = get<HTMLFormElement>('work');
const title = get<HTMLInputElement>('title');
const alt = get<HTMLTextAreaElement>('alt');
const order = get<HTMLInputElement>('order');
const file = get<HTMLInputElement>('file');
const picture = get<HTMLImageElement>('picture');
const error = get('error');
const images = new Map<string, string>();
let works: Item[] = [];
let selected: Item;
let poll: number;
let version = 0;
let busy = false;
let chosen = '';
let existing = '';

function render() {
  gallery.replaceChildren();
  for (const item of works) {
    const work = fields(item);
    const tile = document.createElement('button');
    tile.className = 'tile';
    tile.setAttribute('aria-label', '編輯' + work.title);
    const image = new Image();
    image.alt = work.imageAlt;
    if (item.id === site.cover || item.id === site.portrait) image.dataset.full = '';
    // 清單只取已公開的縮圖。草稿圖片在點選後單獨驗證及讀取。
    image.src = (item.published && images.get(item.id)) || home + 'favicon.svg';
    const caption = document.createElement('span');
    caption.textContent = work.title;
    tile.append(image, caption);
    if (item.draft || active(item) || item.job?.status === 'failed') {
      const flag = document.createElement('b');
      flag.textContent =
        item.job && item.job.status !== 'deployed'
          ? label[item.job.status]
          : item.published
            ? '有未發布變更'
            : '草稿';
      tile.append(flag);
    }
    tile.onclick = () => openWork(item);
    gallery.append(tile);
  }
}
export async function refreshWorks() {
  const key = ++version;
  clearTimeout(poll);
  const result = await api<{ works: Item[] }>('admin.works.list');
  if (version !== key) return;
  works = result.works.sort(
    (a, b) => fields(a).order - fields(b).order || a.id.localeCompare(b.id),
  );
  const pending = works.some(active);
  get('release-note').textContent = pending
    ? '正在發布作品，完成後這裡會自動更新。'
    : works.some((w) => w.job?.status === 'failed')
      ? '有作品尚未發布成功。點選作品可重試。'
      : '';
  if (!pending) {
    try {
      const response = await fetch(home + 'artwork-images.json', { cache: 'no-store' });
      if (!response.ok) throw new Error();
      const urls: Record<string, string> = await response.json();
      if (version !== key || get('desk').hidden) return;
      images.clear();
      for (const [id, url] of Object.entries(urls))
        if (typeof url === 'string' && url.startsWith(home + '_astro/')) images.set(id, url);
    } catch {
      notice('暫時無法更新公開縮圖。');
    }
  } else
    poll = window.setTimeout(() => refreshWorks().catch((error) => notice(explain(error))), 15000);
  if (key === version && !get('desk').hidden) render();
}

function draw(src: string) {
  if (src) picture.src = src;
  else picture.removeAttribute('src');
  picture.hidden = !src;
  get('empty').hidden = !!src;
}
function releaseImage() {
  if (chosen) URL.revokeObjectURL(chosen);
  chosen = '';
}
function controls(waiting: boolean) {
  busy = waiting;
  const frozen =
    waiting || active(selected) || !!(selected.job?.saved && selected.job.status === 'failed');
  for (const control of [
    file,
    title,
    alt,
    order,
    button('draft'),
    button('publish'),
    button('hide'),
  ])
    control.disabled = frozen;
  button('retry').disabled = waiting;
  button('close-editor').disabled = waiting;
}
editor.oncancel = (event) => {
  if (busy) event.preventDefault();
};
editor.onclose = () => {
  releaseImage();
  existing = '';
  draw('');
  form.reset();
};
async function openWork(item: Item) {
  selected = item;
  const work = fields(item);
  form.reset();
  title.value = work?.title ?? '';
  alt.value = work?.imageAlt ?? '';
  order.valueAsNumber =
    work?.order ?? Math.min(99999, Math.max(0, ...works.map((w) => fields(w).order)) + 1);
  error.textContent = '';
  get('edit-title').textContent = work ? '編輯作品' : '新增作品';
  get('pick').hidden = item.id === site.cover;
  get('image-note').textContent =
    item.id === site.cover ? '封面有專用貼紙輪廓，請保留原圖。' : 'JPG、PNG 或 WebP，最大 5 MiB。';
  button('hide').hidden = !item.published || item.id === site.cover;
  button('retry').hidden = item.job?.status !== 'failed';
  get('work-state').textContent =
    item.job?.status === 'failed'
      ? item.job.saved
        ? '已保存至倉庫，請重試部署。'
        : '發布失敗。請確認設定後重試，或修改草稿。'
      : active(item)
        ? label[item.job!.status]
        : item.draft
          ? '私人草稿，發布前不會顯示於網站。'
          : item.published
            ? '已上線'
            : '';
  existing = item.published ? (images.get(item.id) ?? '') : '';
  draw(existing);
  controls(false);
  editor.showModal();
  if (item.draft?.hasImage) {
    controls(true);
    get('work-state').textContent = '正在讀取草稿圖片…';
    try {
      existing = source(
        await api<ImageData>('admin.works.image', { id: item.id, revision: item.revision }),
      );
      draw(existing);
    } catch (e) {
      error.textContent = explain(e);
      existing = '';
      draw('');
    } finally {
      get('work-state').textContent =
        item.job?.status === 'failed'
          ? '發布未完成，請重試。'
          : active(item)
            ? label[item.job!.status]
            : '私人草稿';
      controls(false);
    }
  }
}
button('add').onclick = () => openWork({ id: 'work-' + crypto.randomUUID(), revision: 0 });
file.onchange = () => {
  releaseImage();
  const input = file.files?.[0];
  error.textContent = '';
  if (input) {
    if (
      !['image/png', 'image/jpeg', 'image/webp'].includes(input.type) ||
      !input.size ||
      input.size > 5 * 1024 * 1024
    )
      error.textContent = '請選擇 5 MiB 以內的 JPG、PNG 或 WebP。';
    else chosen = URL.createObjectURL(input);
  }
  draw(chosen || existing);
};
picture.onerror = () => {
  error.textContent = '圖片無法開啟，請重新選擇。';
};
async function encode(file: File): Promise<ImageData> {
  const data = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('圖片讀取失敗。'));
    reader.onload = () => resolve(String(reader.result).split(',')[1]);
    reader.readAsDataURL(file);
  });
  return { type: file.type, data };
}
async function update(action: 'save' | 'publish' | 'unpublish' | 'retry') {
  if (busy || active(selected)) return;
  const input = file.files?.[0];
  if (action === 'save' || action === 'publish') {
    if (
      (input && !chosen) ||
      (!chosen && !existing && (!selected.published || selected.draft?.hasImage))
    ) {
      error.textContent = '請選擇可預覽的圖片。';
      return;
    }
    if (!title.value.trim() || !alt.value.trim() || /[\r\n]/.test(alt.value.trim())) {
      error.textContent = '請填寫單行的作品名稱與圖片描述。';
      return;
    }
  }
  if (action === 'publish' && !confirm('發布後，展示圖與文字會寫入版本庫並公開。確定要發布嗎？'))
    return;
  if (
    action === 'unpublish' &&
    !confirm(
      (selected.id === site.portrait ? '這張也是作者肖像。' : '') +
        '確定下架目前公開的作品？未儲存的編輯會捨棄，版本庫仍保留紀錄。',
    )
  )
    return;
  if (action === 'retry' && !confirm('重試上次核准的發布工作？不會包含這次尚未儲存的編輯。'))
    return;
  controls(true);
  error.textContent = '';
  const target = () => ({ id: selected.id, revision: selected.revision });
  let saved = false;
  try {
    if (action === 'save' || action === 'publish') {
      get('work-state').textContent = '儲存中…';
      if (chosen) await picture.decode();
      selected = await api<Item>('admin.works.save', {
        ...target(),
        title: title.value.trim(),
        imageAlt: alt.value.trim(),
        order: order.valueAsNumber,
        image: input ? await encode(input) : undefined,
      });
      saved = true;
    }
    if (action !== 'save') {
      get('work-state').textContent = '正在送出發布工作…';
      await api('admin.works.' + action, target());
    }
    editor.close();
    notice(action === 'save' ? '已儲存私人草稿。' : '已送出發布工作，請等待部署結果。');
  } catch (e) {
    if (saved || action === 'retry' || action === 'unpublish') {
      editor.close();
      notice((saved ? '已存成草稿。' : '') + explain(e));
    } else {
      error.textContent = explain(e);
      get('work-state').textContent = '';
    }
  } finally {
    controls(false);
    await refreshWorks().catch((e) => notice(explain(e)));
  }
}
form.onsubmit = (event) => {
  event.preventDefault();
  update(event.submitter === button('publish') ? 'publish' : 'save');
};
button('hide').onclick = () => update('unpublish');
button('retry').onclick = () => update('retry');
