import assert from 'node:assert/strict';
import { readFile, readdir, realpath } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';

// Only serve a snapshot of generated static files, never the source tree.
export async function startGalleryServer(directory, base = '/') {
  assert(/^\/(?:[a-zA-Z0-9_-]+\/)*$/.test(base), 'Invalid preview base');
  const root = await realpath(directory);
  const files = new Map();
  const types = {
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css',
    '.js': 'text/javascript',
    '.json': 'application/json',
    '.xml': 'application/xml',
    '.txt': 'text/plain',
    '.png': 'image/png',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
    '.svg': 'image/svg+xml',
    '.woff2': 'font/woff2',
  };
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const filename = path.join(entry.parentPath, entry.name);
    const key = path.relative(root, filename).split(path.sep).join('/');
    if (key.split('/').some((part) => part.startsWith('.')) || !types[path.extname(key)]) continue;
    const resolved = await realpath(filename);
    assert(resolved.startsWith(root + path.sep), 'Preview file escapes output directory');
    files.set(key, { body: await readFile(filename), type: types[path.extname(key)] });
  }
  assert(
    files.has('index.html') && files.has('404.html'),
    'Build must contain index.html and 404.html',
  );
  const requests = [];
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    let relative;
    try {
      relative = decodeURIComponent(url.pathname).slice(base.length);
    } catch {
      relative = '';
    }
    const allowed =
      url.pathname.startsWith(base) && !relative.split(/[\\/]/).some((p) => p.startsWith('.'));
    const key = relative.endsWith('/') || !relative ? relative + 'index.html' : relative;
    const file = allowed && files.get(key);
    const status = !['GET', 'HEAD'].includes(req.method) ? 405 : file ? 200 : 404;
    const output = status === 200 ? file : files.get('404.html');
    requests.push({ method: req.method, pathname: url.pathname, status });
    res.writeHead(status, { 'Content-Type': output.type, 'Cache-Control': 'no-store' });
    res.end(req.method === 'HEAD' ? undefined : output.body);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    origin: `http://127.0.0.1:${server.address().port}`,
    requests,
    close: () =>
      new Promise((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      ),
  };
}
