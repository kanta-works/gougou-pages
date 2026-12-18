export type Artwork = { id: string; title: string; imageAlt: string; order: number; src: string };
export type Item = { published?: Artwork; draft?: Artwork };

export function worksFor(items: Map<string, Item>, publicOnly = false) {
  const works: Artwork[] = [];
  for (const { draft, published } of items.values()) {
    const work = publicOnly ? published : (draft ?? published);
    if (work) works.push(work);
  }
  return works.sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
}

export function saveWork(items: Map<string, Item>, work: Artwork, publish: boolean) {
  if (
    !work.title.trim() ||
    !work.imageAlt.trim() ||
    !work.src ||
    !Number.isSafeInteger(work.order) ||
    work.order < 1
  )
    throw new Error('請確認圖片、作品名稱、圖片描述和順序。');
  const previous = items.get(work.id)?.published;
  items.set(work.id, publish ? { published: work } : { published: previous, draft: work });
}

export function unpublish(items: Map<string, Item>, id: string) {
  const item = items.get(id);
  if (!item?.published || worksFor(items, true).length <= 1)
    throw new Error('作品集至少需要保留一件公開作品。');
  items.set(id, { draft: item.draft ?? item.published });
}

export type Submission = {
  requestId: string;
  name: string;
  contact: string;
  details: string;
  image?: File;
};
export type Letter = Submission & {
  receipt: string;
  status: '待查看' | '洽談中' | '已婉拒' | '已接案';
  fingerprint: string;
};

export function validImage(file: File) {
  return (
    file instanceof File &&
    ['image/png', 'image/jpeg', 'image/webp'].includes(file.type) &&
    file.size > 0 &&
    file.size <= 5 * 1024 * 1024
  );
}

// 模擬同一位作者的收件匣。確認附件後才判斷開關，最後一次檢查與寫入之間不可等待。
export function createInbox() {
  const letters = new Map<string, Letter>();
  let open = false;
  return {
    letters,
    get open() {
      return open;
    },
    setOpen(value: boolean) {
      open = value === true;
    },
    async submit(input: Submission) {
      const { requestId, name, contact, details, image } = input;
      const text = (s: string, limit: number) =>
        typeof s === 'string' && s.trim() && s.length <= limit;
      if (
        !text(requestId, 80) ||
        !text(name, 40) ||
        !text(contact, 120) ||
        !text(details, 1500) ||
        (image !== undefined && !validImage(image))
      )
        throw new Error('INVALID');
      const hash = image && (await crypto.subtle.digest('SHA-256', await image.arrayBuffer()));
      const fingerprint = JSON.stringify([
        name,
        contact,
        details,
        image?.name,
        image?.type,
        hash && [...new Uint8Array(hash)],
      ]);
      const found = letters.get(requestId);
      if (found) {
        if (found.fingerprint !== fingerprint) throw new Error('CONFLICT');
        return { receipt: found.receipt };
      }
      if (!open) throw new Error('CLOSED');
      const receipt = 'DEMO-' + String(letters.size + 1).padStart(3, '0');
      letters.set(requestId, {
        requestId,
        name,
        contact,
        details,
        image,
        receipt,
        fingerprint,
        status: '待查看',
      });
      return { receipt };
    },
  };
}
