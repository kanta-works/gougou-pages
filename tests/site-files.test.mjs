import assert from 'node:assert/strict';
import test from 'node:test';
import path from 'node:path';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { requirePages, siteFiles } from '../scripts/site-files.mjs';
import { checkRetiredWorks } from '../scripts/check-retired-works.mjs';

for (const [count, base, indexed] of [
  [1, '/', true],
  [8, '/gallery/', true],
  [1, '/', false],
  [0, '/', true],
]) {
  test(`退役網址檢查接受動態作品數 ${count}、基底 ${base}、索引 ${indexed}`, async (t) => {
    const root = await mkdtemp(path.join(tmpdir(), 'retired-works-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const canonical = (href) => `<link rel="canonical" href="https://example.org${href}">`;
    let cards = '',
      sitemap = '';
    for (let i = 0; i < count; i++) {
      const href = `${base}works/synthetic-${i}/`,
        image = `${base}image.svg`;
      cards += `<a id="work-synthetic-${i}" href="${href}" data-full="${image}">作品</a>`;
      sitemap += `<loc>https://example.org${href}</loc>`;
      await mkdir(path.join(root, `works/synthetic-${i}`), { recursive: true });
      await writeFile(
        path.join(root, `works/synthetic-${i}/index.html`),
        (indexed ? canonical(href) : '<meta name="robots" content="noindex, follow">') +
          `<img id="full" src="${image}">`,
      );
    }
    await writeFile(path.join(root, 'index.html'), (indexed ? canonical(base) : '') + cards);
    await writeFile(
      path.join(root, '404.html'),
      `<meta name="robots" content="noindex, follow"><a href="${base}">回去看作品</a>`,
    );
    await writeFile(path.join(root, 'image.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
    if (indexed) await writeFile(path.join(root, 'sitemap-0.xml'), sitemap);
    if (count) await checkRetiredWorks(root);
    else await assert.rejects(checkRetiredWorks(root), /Gallery must contain at least one work/);
  });
}

for (const native of [path.win32, path.posix]) {
  test(`網站檔案鍵統一為斜線，保留 ${JSON.stringify(native.sep)} 原生讀檔路徑`, () => {
    const parts = [
      ['about', 'index.html'],
      ['works', 'one-work', 'index.html'],
      ['_astro', '作品 name.hash.webp'],
    ];
    const names = parts.map((parts) => native.join(...parts));
    const files = siteFiles(names, native.sep);
    assert.deepEqual(
      [...files.keys()],
      parts.map((parts) => parts.join('/')),
    );
    assert.deepEqual([...files.values()], names);
    for (const [key, value] of files)
      assert.equal(native.join('dist', value), native.join('dist', key));
    requirePages(files, ['about/index.html', 'works/one-work/index.html']);
    assert.throws(() => requirePages(files, ['commission/index.html']), {
      message: 'Missing a required page: commission/index.html',
    });
  });
}

test('POSIX 檔名的反斜線和編碼網址不會被當成目錄分隔符號', () => {
  const names = ['images/name\\literal.webp', 'images/name/literal.webp', 'images/a%5Cb.webp'];
  const files = siteFiles(names, '/');
  assert.deepEqual([...files.keys()], names);
  assert.equal(files.size, 3);
  const url = new URL('https://example.org/images/name%5Cliteral.webp');
  assert(files.has(decodeURIComponent(url.pathname.slice(1))));
  assert.equal(url.href, 'https://example.org/images/name%5Cliteral.webp');
});

test('原生檔案清單可讀回完整內容，網址與檔名保持原樣', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'site-files-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, 'about'));
  const content = '<a href="https://example.org/a%5Cb/?q=\\value">測試</a>';
  const names = ['about/index.html', 'about/作品 name%5C.txt'];
  if (process.platform !== 'win32') names.push('about/name\\literal.txt');
  for (const file of names) await writeFile(path.join(root, file), content);
  const files = siteFiles(await readdir(root, { recursive: true }));
  for (const file of names) {
    assert(files.has(file));
    assert.equal(await readFile(path.join(root, files.get(file)), 'utf8'), content);
  }
});
