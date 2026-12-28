import { requirePages, siteFiles } from './site-files.mjs';
import { checkRetiredWorks } from './check-retired-works.mjs';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';

const root = path.resolve(process.argv[2] ?? 'dist');
const nativeFiles = siteFiles(await readdir(root, { recursive: true }));
const files = new Set(nativeFiles.keys());
const readText = (file) => readFile(path.join(root, nativeFiles.get(file)), 'utf8');
const html = new Map();
for (const file of files) {
  assert(
    !/^(?:\.local|artifacts|concept|backend|prototype|build|tests)\/|\.(?:jpe?g|psd|zip|gs|pem)$/i.test(
      file,
    ),
    'Unexpected artwork source or local file: ' + file,
  );
  if (file.endsWith('.html')) html.set(file, await readText(file));
}
requirePages(html, [
  'index.html',
  'about/index.html',
  '404.html',
  'commission/index.html',
  'admin/index.html',
]);
const index = html.get('index.html');
const commission = html.get('commission/index.html');
const admin = html.get('admin/index.html');
assert(admin?.includes('id="login"') && admin.includes('id="desk" hidden'));
assert(admin.includes('id="delete-request"') && admin.includes('id="confirm-delete"'));
assert(admin.includes('id="cancel-delete"') && /id="delete-confirmation"[^>]*hidden/.test(admin));
assert(admin.includes('Google Drive 垃圾桶') && admin.includes('Telegram 訊息不會撤回'));
assert(!admin.includes('rel="canonical"') && admin.includes('name="robots" content="noindex'));
const published = index.match(/<link rel="canonical" href="([^"]+)"/)?.[1];
const base = new URL(published ?? 'https://local.invalid/');
const loginOnly = admin.includes('data-login-only="true"');
const remote = !loginOnly && admin.includes('限已授權的管理員。');
const fullService = process.env.PUBLIC_GAS_URL?.trim();
const loginService = process.env.PUBLIC_LOGIN_GAS_URL?.trim();
if (fullService || loginService) {
  assert(admin.includes('限已授權的管理員。'), '請檢查本站登入服務的 /exec 網址。');
  assert.equal(remote, Boolean(fullService), '委託模式與服務設定不符。');
  assert.equal(loginOnly, !fullService, '工作桌模式與服務設定不符。');
}
if (loginOnly) {
  assert(!remote && admin.includes('已登入') && admin.includes('作品管理與委託功能尚未開放。'));
  assert(admin.includes('id="logout"') && /id="reload"[^>]* hidden/.test(admin));
  assert(/class="tabs" hidden/.test(admin) && /id="portfolio"[^>]* hidden/.test(admin));
}
const settings = JSON.parse(
  await readFile(new URL('../src/data/commission.json', import.meta.url), 'utf8'),
);
const snapshot = JSON.parse(await readFile(path.join(root, 'commission-state.json'), 'utf8'));
const open =
  remote && process.env.COMMISSION_OPEN !== undefined
    ? process.env.COMMISSION_OPEN === 'true'
    : !loginOnly && settings.open;
const revision = remote ? Number(process.env.COMMISSION_REVISION ?? 0) : 0;
assert.deepEqual(snapshot, { open, revision }, '委託狀態檔與建置設定不符。');
const nav = index.match(/<a id="commission-link"([^>]*)>([^<]+)<\/a>/);
const destination = 'href="' + base.pathname + 'commission/"';
assert(nav?.[1].includes(destination));
assert.equal(nav[1].includes('class="open"'), open);
assert.equal(nav[2].trim(), open ? '開放委託' : '委託資訊');
for (const page of [index, commission]) {
  assert(!/data-remote=|id="recheck"|尚未確認/.test(page));
  assert(page.includes('data-open="' + open + '"'), 'Commission switch mismatch.');
  const label = page.match(/<span class="label"[^>]*>([^<]+)<\/span>/)?.[1].trim();
  assert.equal(label, open ? '開放委託' : '暫停接單');
  assert(/<p id="commission-note"[^>]*>\s*[^<\s]/.test(page));
  assert.equal(page.includes('data-request-link'), open && remote && page === index);
  assert.equal(page.includes('id="request"'), open && remote && page === commission);
  assert.equal(page.includes('data-apply'), open && !remote);
  if (open && !remote) {
    const action = page.match(/<a [^>]*data-apply[^>]+>/)?.[0];
    const href = action?.match(/href="([^"]+)"/)?.[1].replaceAll('&amp;', '&');
    assert.equal(href, settings.requestUrl.trim() || 'https://x.com/Goukogouko');
  }
}
if (open && remote) {
  const link = index.match(/<a [^>]*data-request-link[^>]*>/)?.[0];
  assert(link?.includes(destination) && !link.includes('hidden'));
  const form = commission.match(/<form id="request"[^>]*>/)?.[0];
  assert(form && !form.includes('hidden'));
  assert(/<button [^>]*id="submit"[^>]*disabled/.test(commission));
  const purpose = commission.match(/<p [^>]*id="purpose"[^>]*>([\s\S]*?)<\/p>/)?.[1] ?? '';
  for (const term of ['暱稱', '聯絡方式', '委託需求', '參考圖', 'Telegram', '管理員'])
    assert(purpose.includes(term), '委託資料用途說明缺少「' + term + '」。');
  const consent = commission.match(/<input [^>]*id="consent"[^>]*>/)?.[0] ?? '';
  assert(/\brequired\b/.test(consent) && consent.includes('aria-describedby="purpose"'));
}
// 只有管理頁可以查詢收件狀態。連同延遲載入的訪客端程式一起檢查。
const adminScripts = new Set([...admin.matchAll(/<script [^>]*src="([^"]+)"/g)].map((m) => m[1]));
for (const [file, page] of html) {
  if (file !== 'admin/index.html')
    for (const src of adminScripts) if (page.includes(src)) adminScripts.delete(src);
}
for (const file of files) {
  if (!/\.(?:html|js|json|txt)$/.test(file)) continue;
  const data = await readText(file);
  if (
    file !== 'admin/index.html' &&
    !adminScripts.has(base.pathname + file) &&
    /\.(?:html|js)$/.test(file)
  )
    assert(
      !/commission\.status|commission-state\.json/.test(data),
      '訪客端不應查詢委託狀態。' + file,
    );
  assert(
    !/gougou-preview-|模擬 Telegram 登入|wheat@example\.com|TELEGRAM_CLIENT_SECRET|TELEGRAM_BOT_TOKEN|TELEGRAM_NOTIFY_USER_IDS|\b\d{6,16}:[A-Za-z0-9_-]{30,}|ADMIN_TELEGRAM_IDS|SESSION_SECRET|RELEASE_SECRET|PROJECT_FOLDER_ID|ROOT_FOLDER_ID|REQUESTS_FOLDER_ID|WORKS_FOLDER_ID|DATABASE_ID|BEGIN (?:RSA )?PRIVATE KEY/.test(
      data,
    ),
    'Private or prototype content in ' + file,
  );
}
for (const page of [index, html.get('about/index.html')]) {
  for (const domain of ['www.twitch.tv', 'www.facebook.com', 'x.com']) {
    const link = [...page.matchAll(/<a [^>]+>/g)]
      .map(([tag]) => tag)
      .find((tag) => tag.includes('href="https://' + domain + '/'));
    assert(link?.includes('rel="noopener noreferrer"'), 'Missing social link for ' + domain);
  }
  assert(
    page.includes('data-twitch data-state="unknown"'),
    'A static page cannot assume a live status.',
  );
}
const configured = process.env.SITE_URL?.trim();
if (configured)
  assert.equal(published, configured.replace(/\/?$/, '/'), 'Incorrect deployment URL.');
const robots = await readFile(path.join(root, 'robots.txt'), 'utf8');
if (published) {
  const sitemap = new URL('sitemap-index.xml', base).href;
  assert(robots.includes('Sitemap: ' + sitemap) && files.has('sitemap-index.xml'));
  const xml = await readFile(path.join(root, 'sitemap-0.xml'), 'utf8');
  for (const file of html.keys()) {
    const page = new URL(file.replace(/index\.html$/, ''), base);
    assert.equal(
      xml.includes('<loc>' + page.href + '</loc>'),
      !['404.html', 'admin/index.html'].includes(file),
      'Incorrect sitemap entry: ' + file,
    );
  }
} else {
  assert(robots.includes('Disallow: /'));
}

function verifyReference(value, from) {
  if (/^(data:|mailto:|tel:)/.test(value)) return;
  const url = new URL(value.replaceAll('&amp;', '&'), from);
  if (url.origin !== base.origin) return;
  assert(url.pathname.startsWith(base.pathname), 'Link leaves the deployment base: ' + value);
  const relative = decodeURIComponent(url.pathname.slice(base.pathname.length));
  const file = url.pathname.endsWith('/') ? relative + 'index.html' : relative;
  assert(
    files.has(file),
    'Missing local reference ' + file + ' (' + value + ') from ' + from.pathname,
  );
  if (url.hash && html.has(file)) {
    const id = decodeURIComponent(url.hash.slice(1));
    assert(html.get(file).includes('id="' + id + '"'), 'Missing anchor ' + value);
  }
}

for (const [file, page] of html) {
  const from = new URL(file.replace(/index\.html$/, ''), base);
  assert.equal(page.match(/<h1[ >]/g)?.length, 1, 'Expected a single h1 in ' + file);
  assert(page.includes('lang="zh-Hant-TW"') && /<title>[^<]+<\/title>/.test(page));
  assert(/<meta name="description" content="[^"]+"/.test(page));
  assert(
    !/drive\.google\.com|googleusercontent\.com|file:\/\/|\/Users\//.test(page),
    'Leaked source path or URL: ' + file,
  );
  if (published && !['404.html', 'admin/index.html'].includes(file)) {
    assert(
      page.includes('rel="canonical" href="' + from.href + '"'),
      'Incorrect canonical: ' + file,
    );
    assert(page.includes('property="og:url" content="' + from.href + '"'));
  } else {
    assert(page.includes('name="robots" content="noindex'));
  }
  for (const [, ref] of page.matchAll(
    /\s(?:href|src|data-full|property="og:image" content)="([^"]+)"/g,
  )) {
    verifyReference(ref, from);
  }
  for (const [, srcset] of page.matchAll(/\ssrcset="([^"]+)"/g)) {
    for (const size of srcset.split(',')) verifyReference(size.trim().split(/\s+/)[0], from);
  }
}

const managedImages = JSON.parse(
  await readFile(path.join(root, 'admin/artwork-images.json'), 'utf8'),
);
const { wave: cover, rest: portrait, ...galleryImages } = managedImages;
// Without a canonical URL, only the desk requests the full-size portrait.
const output = [...html.values()].join('\n');
for (const file of files) {
  if (file.startsWith('_astro/') && file.endsWith('.webp')) {
    const url = base.pathname + file;
    assert(output.includes(url) || url === portrait, 'Unreferenced image in build: ' + file);
  }
}

const cards = [...index.matchAll(/<a id="work-([^"]+)" href="([^"]+)" data-full="([^"]+)"/g)];
const details = [...html.keys()].filter((file) => file.startsWith('works/'));
const artworkImages = JSON.parse(await readFile(path.join(root, 'artwork-images.json'), 'utf8'));
assert.deepEqual(artworkImages, Object.fromEntries(cards.map(([, id, , full]) => [id, full])));
assert(cards.length > 0, 'Gallery must contain at least one work.');
requirePages(
  html,
  cards.map(([, id]) => 'works/' + id + '/index.html'),
);
assert.equal(cards.length, details.length, 'Gallery and individual pages should agree.');
assert.equal(new Set(cards.map(([, id]) => id)).size, cards.length);
for (const [i, [, id, href, full]] of cards.entries()) {
  const page = html.get('works/' + id + '/index.html');
  assert.equal(href, base.pathname + 'works/' + id + '/');
  assert(page?.includes('id="full" src="' + full + '"'), 'Mismatched art on ' + href);
  assert(
    page.match(/id="number"[^>]*>([^<]+)</)?.[1] === `${i + 1} / ${cards.length}`,
    'Incorrect gallery position: ' + href,
  );
  if (cards.length > 1) {
    for (const step of [-1, 1]) {
      const expected = cards[(i + step + cards.length) % cards.length][2];
      assert(
        page.includes(`data-step="${step}" href="${expected}"`),
        'Incorrect adjacent work on ' + href,
      );
    }
  }
}

assert(!index.includes('id="random"') && !index.includes('href="#works"'));
assert(!index.includes('class="wink"'), 'The cover should display the original expression.');
const year = new Date().toLocaleDateString('en-US', { timeZone: 'Asia/Taipei', year: 'numeric' });
const footer = index.match(/<footer[^>]*>([\s\S]*?)<\/footer>/)?.[1] ?? '';
const credit = footer.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
assert(
  credit.includes(
    `Artworks © ${year} 勾勾 and respective rights holders. Developed and maintained by 乾太.`,
  ),
  'Incorrect artwork and developer credits.',
);
assert(index.includes('data-mode="grid" aria-pressed="true"'));
assert(index.includes('data-mode="list" aria-pressed="false"'));
assert(index.includes('id="gallery" data-layout="grid"'));
assert(index.includes('id="view-title"'));
const wordmark = index.match(/<h1[^>]*>\s*<img [^>]*>/)?.[0];
assert(wordmark?.includes('src="' + base.pathname + '_astro/gougou.'));
assert(wordmark.includes('srcset=') && wordmark.includes('alt="ケモノ ゴウゴウくん"'));
assert(files.has('fonts/SIL_Open_Font_License_1.1.txt'));
assert(!output.includes('skyline.webp'), 'The city is no longer part of the cover.');

assert.deepEqual(
  galleryImages,
  artworkImages,
  'The cover and portrait are separate from the gallery.',
);
if (cover) {
  const sticker = index.match(/<div id="cover-art" role="img"[^>]*>([\s\S]*?)<\/div>/)?.[1];
  assert(
    sticker?.includes(cover),
    'The cover should display the illustration without a work link.',
  );
}
if (portrait) {
  verifyReference(portrait, base);
  const photo = html
    .get('about/index.html')
    .match(/<div class="print"[^>]*>\s*<img src="([^"]+)"/)?.[1];
  assert(photo && index.includes('src="' + photo + '"'), 'Missing author portrait.');
}
const pup = 'images/gougou-pixel';
assert(footer.includes('href="#top"') && footer.includes('回到頂端'));
for (const ext of ['gif', 'png']) assert(footer.includes(base.pathname + pup + '.' + ext));
const animation = sharp(path.join(root, pup + '.gif'));
const { width, height, pages, loop } = await animation.metadata();
assert(pages > 1 && width * 4 === height * 3, 'Expected an animated 3:4 footer image.');
assert.equal(loop, 0, 'The footer GIF must loop indefinitely.');
const onPaper = (image) => image.flatten({ background: '#fff8e9' }).raw().toBuffer();
const still = await onPaper(sharp(path.join(root, pup + '.png')));
assert(
  still.equals(await onPaper(animation)),
  'The static footer image should match the first frame.',
);
await checkRetiredWorks(root);
console.log(
  `Verified ${html.size} pages, ${cards.length} works, commissions, social links, cover, gallery controls, local links, responsive images, footer animation and indexing settings.`,
);
