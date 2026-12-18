import test from 'node:test';
import assert from 'node:assert/strict';
import { createInbox, worksFor, saveWork, unpublish } from './model.ts';

const entry = { id: 'test', title: '第一版', imageAlt: '一隻小狗', order: 1, src: 'one.webp' };
test('公開預覽保留上一版，發布沿用網址，整件下架後仍能編輯', () => {
  const items = new Map();
  saveWork(items, entry, true);
  saveWork(items, { ...entry, id: 'another' }, true);
  const second = { ...entry, title: '第二版', src: 'two.webp' };
  saveWork(items, second, false);
  assert.deepEqual(
    worksFor(items, true).map((w) => w.id),
    ['another', 'test'],
  );
  assert.equal(worksFor(items, true)[1].src, 'one.webp');
  assert.equal(worksFor(items)[1].src, 'two.webp');
  saveWork(items, second, true);
  assert.deepEqual(worksFor(items, true)[1], second);
  unpublish(items, 'test');
  assert.deepEqual(
    worksFor(items, true).map((w) => w.id),
    ['another'],
  );
  assert.equal(worksFor(items).length, 2);
  assert.throws(() => unpublish(items, 'another'));
});

test('新作只在發布後出現，不接受空白描述、無圖或無效順序', () => {
  const items = new Map();
  saveWork(items, entry, false);
  assert.deepEqual(worksFor(items, true), []);
  for (const bad of [{ imageAlt: '  ' }, { title: '' }, { src: '' }, { order: 0 }, { order: 1.5 }])
    assert.throws(() => saveWork(items, { ...entry, ...bad }, true));
  assert.deepEqual(worksFor(items, true), []);
});

const data = { requestId: 'req-1', name: '測試', contact: 'demo@example.org', details: '頭像一張' };
const photo = (value) => new File([value], 'ref.png', { type: 'image/png' });
test('預設及無法確認時不收件，也不接受以字串代替開關', async () => {
  const inbox = createInbox();
  assert.equal(inbox.open, false);
  inbox.setOpen('true');
  await assert.rejects(inbox.submit(data), /CLOSED/);
  assert.equal(inbox.letters.size, 0);
});

test('同時重試和關閉後重試都只收到一件，改文字或換檔需重新確認', async () => {
  const inbox = createInbox();
  const request = { ...data, image: photo('abc') };
  inbox.setOpen(true);
  const [first, retry] = await Promise.all([inbox.submit(request), inbox.submit(request)]);
  assert.deepEqual(first, retry);
  inbox.setOpen(false);
  assert.deepEqual(await inbox.submit(request), first);
  await assert.rejects(inbox.submit({ ...request, name: '新名字' }), /CONFLICT/);
  await assert.rejects(inbox.submit({ ...request, image: photo('cba') }), /CONFLICT/);
  await assert.rejects(inbox.submit({ ...request, requestId: 'req-2' }), /CLOSED/);
  assert.equal(inbox.letters.size, 1);
});

test('驗證附件期間暫停收件，不能從已開啟的表單送進信箱', async () => {
  const inbox = createInbox();
  inbox.setOpen(true);
  const writing = inbox.submit({ ...data, image: photo('abc') });
  inbox.setOpen(false);
  await assert.rejects(writing, /CLOSED/);
  assert.equal(inbox.letters.size, 0);
});

test('拒收空白欄位、超長需求和不符試用限制的檔案', async () => {
  const inbox = createInbox();
  inbox.setOpen(true);
  for (const bad of [
    { contact: ' ' },
    { details: 'a'.repeat(1501) },
    { image: new File(['aaa'], 'a.txt') },
    { image: photo('') },
    { image: photo(new Uint8Array(5 * 1024 * 1024 + 1)) },
  ])
    await assert.rejects(inbox.submit({ ...data, ...bad }), /INVALID/);
  assert.equal(inbox.letters.size, 0);
});
