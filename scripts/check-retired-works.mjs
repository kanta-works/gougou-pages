import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { startGalleryServer } from '../tests/helpers/gallery-static-server.mjs';

const root = path.resolve(process.argv[2] ?? 'dist');
const index = await readFile(path.join(root, 'index.html'), 'utf8');
const canonical = index.match(/<link rel="canonical" href="([^"]+)"/)?.[1];
assert(canonical, 'Build with SITE_URL=https://example.org/ (or a project subpath)');
const base = new URL(canonical);
const sitemap = await readFile(path.join(root, 'sitemap-0.xml'), 'utf8');
const errorPage = await readFile(path.join(root, '404.html'), 'utf8');
const files = (await readdir(root, { recursive: true })).map((file) =>
  file.split(path.sep).join('/'),
);
assert(!files.includes('404/index.html'), 'GitHub Pages needs a single root 404.html');
assert(errorPage.includes('name="robots" content="noindex, follow"'));
assert(!errorPage.includes('rel="canonical"') && !errorPage.includes('property="og:url"'));
assert(!/<meta[^>]+http-equiv="refresh"|location\.(?:replace|assign)/i.test(errorPage));
assert(!sitemap.includes('/404') && !sitemap.includes('/admin/'));
const cards = [...index.matchAll(/<a id="work-([^"]+)" href="([^"]+)" data-full="([^"]+)"/g)];
assert.equal(
  cards.length,
  7,
  'Use the complete nine-work source: cover, portrait and seven gallery works',
);
const managed = JSON.parse(await readFile(path.join(root, 'admin/artwork-images.json'), 'utf8'));
assert.equal(Object.keys(managed).length, 9);
assert(managed.wave && managed.rest, 'Cover and portrait must remain in the source');
assert.equal(files.filter((file) => file.endsWith('.html')).length, 12);
const server = await startGalleryServer(root, base.pathname);
try {
  for (const id of ['wave', 'rest']) {
    assert(!files.some((file) => file === `works/${id}.html` || file.startsWith(`works/${id}/`)));
    assert(!sitemap.includes(`/works/${id}`));
    assert(!cards.some((card) => card[1] === id));
    for (const slash of ['', '/']) {
      const route = base.pathname + `works/${id}${slash}`;
      const response = await fetch(server.origin + route, { redirect: 'manual' });
      assert.equal(response.status, 404, route);
      assert.equal(response.headers.get('location'), null);
      const html = await response.text();
      assert.equal(html, errorPage);
      const back = html.match(/<a href="([^"]+)"[^>]*>\s*回去看作品/)?.[1];
      assert(back, 'Keep one existing return-to-gallery link');
      const destination = new URL(back, server.origin + route);
      assert.equal(destination.pathname, base.pathname);
      assert.equal((await fetch(destination)).status, 200);
      for (const [, ref] of html.matchAll(/\s(?:href|src)="([^"]+)"/g)) {
        if (ref.startsWith('#')) continue;
        const resource = new URL(ref, server.origin + route);
        assert.equal(resource.origin, server.origin);
        assert(resource.pathname.startsWith(base.pathname));
        assert.equal((await fetch(resource)).status, 200, `${route}: ${ref}`);
      }
      console.log(`PASS ${route}: 404, no redirect, noindex, return link and local assets`);
    }
  }
  for (const [, id, href, image] of cards) {
    const response = await fetch(server.origin + href, { redirect: 'manual' });
    assert.equal(response.status, 200, href);
    const html = await response.text();
    const expected = new URL(href, base).href;
    assert(html.includes(`rel="canonical" href="${expected}"`));
    assert(!html.includes('content="noindex'));
    assert(sitemap.includes(`<loc>${expected}</loc>`));
    assert(html.includes(`id="full" src="${image}"`));
    assert.equal((await fetch(server.origin + image)).status, 200, id);
  }
  console.log(
    'PASS 12 HTML pages; nine source works; seven canonical, indexed direct artwork pages.',
  );
} finally {
  await server.close();
}
