import {
  createInbox,
  saveWork,
  unpublish,
  validImage,
  worksFor,
  type Artwork,
  type Item,
  type Letter,
} from './model';
import { hostPreview } from './channel';

const get = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const desk = get('desk');
const originals: Artwork[] = JSON.parse(desk.dataset.originals!);
const items = new Map<string, Item>(originals.map((work) => [work.id, { published: work }]));
const inbox = createInbox();
let host: ReturnType<typeof hostPreview>;
let preview = false;
let dismiss: number;

function message(text: string) {
  get('notice').textContent = text;
  window.clearTimeout(dismiss);
  dismiss = window.setTimeout(() => (get('notice').textContent = ''), 3500);
}

get('login').onclick = () => {
  host = hostPreview(inbox, renderLetters);
  get<HTMLAnchorElement>('visit').href = host.href;
  get('welcome').hidden = true;
  desk.hidden = false;
  renderGallery();
  renderLetters();
  get('status').focus();
};
get('logout').onclick = () => {
  if (confirm('結束後將清除本次試用的作品變更和模擬收件。')) location.reload();
};
window.addEventListener('pagehide', () => host?.stop());
window.addEventListener('pageshow', (event) => {
  if (event.persisted) location.reload();
});

get('toggle').onclick = () => {
  inbox.setOpen(!inbox.open);
  get('status').textContent = inbox.open ? '開放委託' : '暫停接單';
  get('hint').textContent = inbox.open
    ? '委託頁已開放，收到來信後再決定是否接案。'
    : '已收到的委託會留在信箱。';
  get('toggle').textContent = inbox.open ? '暫停接單' : '開放委託';
  host.announce();
  message(inbox.open ? '已開放試填' : '已暫停收件');
};
for (const id of ['works', 'mail'])
  get(id).onclick = () => {
    get('works').setAttribute('aria-pressed', String(id === 'works'));
    get('mail').setAttribute('aria-pressed', String(id === 'mail'));
    get('portfolio').hidden = id !== 'works';
    get('inbox').hidden = id !== 'mail';
  };
for (const button of document.querySelectorAll<HTMLButtonElement>('[data-close]'))
  button.onclick = () => button.closest('dialog')!.close();

const viewer = get<HTMLDialogElement>('lightbox');
function show(title: string, src: string, alt: string) {
  const image = get<HTMLImageElement>('large');
  image.src = src;
  image.alt = alt;
  get('caption').textContent = title;
  viewer.showModal();
}
viewer.onclose = () => {
  const image = get<HTMLImageElement>('large');
  if (image.dataset.reference) {
    URL.revokeObjectURL(image.src);
    delete image.dataset.reference;
  }
  image.removeAttribute('src');
};

get('preview').onclick = () => {
  preview = !preview;
  get('preview').setAttribute('aria-pressed', String(preview));
  get('preview').textContent = preview ? '回到編輯' : '預覽公開作品';
  get('add').hidden = preview;
  renderGallery();
};

function renderGallery() {
  const gallery = get('gallery');
  gallery.replaceChildren();
  for (const work of worksFor(items, preview)) {
    const item = items.get(work.id)!;
    const button = document.createElement('button');
    const image = new Image();
    image.alt = work.imageAlt;
    if (work.id === desk.dataset.cover || work.id === desk.dataset.portrait)
      image.dataset.full = '';
    image.src = work.src;
    const title = document.createElement('span');
    title.textContent = work.title;
    button.append(image, title);
    button.setAttribute('aria-label', (preview ? '檢視' : '編輯') + work.title);
    if (!preview && item.draft) {
      const flag = document.createElement('b');
      flag.textContent = item.published ? '有未發布變更' : '草稿';
      button.append(flag);
    }
    button.onclick = () => (preview ? show(work.title, work.src, work.imageAlt) : edit(work));
    gallery.append(button);
  }
}

const editor = get<HTMLDialogElement>('editor');
const title = get<HTMLInputElement>('title');
const order = get<HTMLInputElement>('order');
const alt = get<HTMLTextAreaElement>('alt');
const file = get<HTMLInputElement>('file');
const picture = get<HTMLImageElement>('picture');
const form = get<HTMLFormElement>('work');
let editing: Artwork | undefined;
let temporary = '';

function refreshPicture() {
  const src = temporary || editing?.src;
  if (src) picture.src = src;
  else picture.removeAttribute('src');
  picture.hidden = !src;
  get('empty').hidden = !!src;
}
const localUrls = new Set<string>();
function clearUnused() {
  const used = new Set(
    [...items.values()].flatMap((item) => [item.published?.src, item.draft?.src]),
  );
  for (const url of localUrls) {
    if (!used.has(url)) {
      URL.revokeObjectURL(url);
      localUrls.delete(url);
    }
  }
  temporary = '';
}
editor.onclose = () => {
  clearUnused();
  form.reset();
};
function edit(work?: Artwork) {
  editing = work;
  get('edit-title').textContent = work ? '編輯作品' : '新增作品';
  title.value = work?.title ?? '';
  alt.value = work?.imageAlt ?? '';
  order.value = String(work?.order ?? Math.max(0, ...worksFor(items).map((w) => w.order)) + 1);
  get('hide').hidden = !work || !items.get(work.id)?.published;
  const isCover = work?.id === desk.dataset.cover;
  get('pick').hidden = isCover;
  get('image-note').textContent = isCover
    ? '封面沿用原圖，換圖需同步調整貼紙輪廓。'
    : 'JPG、PNG 或 WebP，試用上限 5 MiB。';
  get('error').textContent = '';
  refreshPicture();
  editor.showModal();
}
get('add').onclick = () => edit();
file.onchange = () => {
  clearUnused();
  get('error').textContent = '';
  const chosen = file.files?.[0];
  if (chosen) {
    if (validImage(chosen)) {
      temporary = URL.createObjectURL(chosen);
      localUrls.add(temporary);
    } else get('error').textContent = '請重新選擇 5 MiB 以內的 JPG、PNG 或 WebP。';
  }
  refreshPicture();
};
picture.onerror = () => {
  get('error').textContent = '圖片無法開啟，請換一張。';
};

form.onsubmit = (event) => {
  event.preventDefault();
  const publish = (event.submitter as HTMLButtonElement)?.value === 'publish';
  if (!picture.complete || !picture.naturalWidth || (file.files?.length && !temporary)) {
    get('error').textContent = '請選擇可預覽的圖片。';
    return;
  }
  try {
    saveWork(
      items,
      {
        id: editing?.id ?? 'work-' + crypto.randomUUID(),
        title: title.value.trim(),
        imageAlt: alt.value.trim(),
        order: order.valueAsNumber,
        src: temporary || editing?.src || '',
      },
      publish,
    );
    editor.close();
    renderGallery();
    message(publish ? '已更新本機公開預覽' : '已儲存草稿，公開預覽維持原樣');
  } catch (error) {
    get('error').textContent = (error as Error).message;
  }
};
get('hide').onclick = () => {
  if (!editing || !confirm('要將這件作品移回草稿嗎？尚未儲存的變更會捨棄。')) return;
  try {
    unpublish(items, editing.id);
    editor.close();
    renderGallery();
    message('已移回草稿');
  } catch (error) {
    get('error').textContent = (error as Error).message;
  }
};

function renderLetters() {
  const list = get('inbox');
  get('count').textContent = String(inbox.letters.size);
  if (!inbox.letters.size) {
    list.textContent = '目前還沒有來信。開放委託後，可以從「查看委託頁」試投一封。';
    return;
  }
  if (list.childElementCount === inbox.letters.size) return;
  for (const letter of inbox.letters.values()) {
    if (document.getElementById(letter.receipt)) continue;
    const node = get<HTMLTemplateElement>('letter').content.cloneNode(true) as DocumentFragment;
    node.querySelector('article')!.id = letter.receipt;
    node.querySelector('h2')!.textContent = letter.receipt + '　' + letter.name;
    node.querySelector('strong')!.textContent = letter.contact;
    node.querySelector('p')!.textContent = letter.details;
    const status = node.querySelector('select')!;
    status.value = letter.status;
    status.onchange = () => {
      letter.status = status.value as Letter['status'];
      message('已更新狀態，沒有傳送訊息給訪客');
    };
    const image = letter.image;
    if (image) {
      const open = node.querySelector('button')!;
      open.hidden = false;
      open.onclick = () => {
        get('large').dataset.reference = '1';
        show('委託參考圖', URL.createObjectURL(image), '委託參考圖');
      };
    }
    if (!list.childElementCount) list.replaceChildren();
    list.prepend(node);
  }
  if (list.hidden) message('委託信箱收到新來信');
}
