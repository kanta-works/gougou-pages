// Loopback-only transport fixture. Serve real built HTML and transpile unchanged UI sources.
// The production Google iframe/popup transport is covered separately by auth.test.mjs.
import { createServer } from 'node:http';
import { readFileSync, existsSync, realpathSync } from 'node:fs';
import { resolve, extname, sep } from 'node:path';
import ts from 'typescript';
import { openService, rows, attachments, pngAtSize, tinyPng } from './commission-isolation.mjs';

const root = resolve(import.meta.dirname, '../..');
const port = Number(process.env.ISOLATION_PORT || 4389);
const origin = 'http://127.0.0.1:' + port;
const modules = new Set([
  'src/data/site.ts',
  'src/scripts/commission.ts',
  'src/scripts/admin/index.ts',
  'src/scripts/admin/ui.ts',
  'src/scripts/admin/requests.ts',
  'src/scripts/admin/works.ts',
]);
function contained(file, directory) {
  return realpathSync(file).startsWith(realpathSync(directory) + sep);
}
let env = openService(),
  identity = '111',
  mode = '',
  calls = [];
const json = (res, value) => {
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(value));
};
const transport = `
export const configured = true, loginConfigured = true;
export class ApiError extends Error { constructor(code, message) { super(message); this.code = code; } }
let token;
async function send(path, value) {
  const response = await fetch(path, { method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify(value) });
  const result = await response.json();
  if (!result.ok) throw new ApiError(result.error.code, result.error.message);
  return result.data;
}
export async function login() { token = (await send('/__test/login', {})).token; }
export async function logout() { const previous = token; token = undefined; return send('/__test/api', { action:'auth.logout', token:previous }); }
export function api(action, payload={}) { return send('/__test/api', {action, payload, token}); }
`;
const server = createServer(async (req, res) => {
  // No external subresources, sockets, frames or form navigation are permitted.
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self'; connect-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; font-src 'self'; frame-src 'none'; form-action 'none'; base-uri 'self'",
  );
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (
    req.headers.host !== '127.0.0.1:' + port ||
    (req.headers.origin && req.headers.origin !== origin) ||
    req.headers['sec-fetch-site'] === 'cross-site'
  ) {
    res.writeHead(403);
    return res.end();
  }
  if (!['GET', 'POST'].includes(req.method)) {
    res.writeHead(405);
    return res.end();
  }
  try {
    const url = new URL(req.url, origin);
    if (req.method === 'POST') {
      if (req.headers.origin && req.headers.origin !== 'http://' + req.headers.host) {
        res.writeHead(403);
        res.end();
        return;
      }
      let text = '';
      for await (const chunk of req) {
        text += chunk;
        if (text.length > 7200000) throw new Error('Body too large');
      }
      const data = JSON.parse(text || '{}');
      if (url.pathname === '/__test/control') {
        if (data.reset) {
          env = openService();
          calls = [];
          mode = '';
          identity = '111';
        }
        if (data.identity) identity = data.identity;
        if (data.mode !== undefined) {
          mode = data.mode;
          delete env.hooks.notify;
        }
        if (data.close)
          env.admin('commission.set', {
            open: false,
            revision: env.context.commissionStatus_().revision,
          });
        return json(res, { ok: true });
      }
      if (url.pathname === '/__test/login') return json(res, env.login(identity));
      if (url.pathname === '/__test/api') {
        if (data.action === 'requests.submit' && mode === 'close-upload')
          env.hooks.upload = () =>
            env.admin('commission.set', {
              open: false,
              revision: env.context.commissionStatus_().revision,
            });
        if (mode === 'notification-failed')
          env.hooks.notify = () => ({
            getResponseCode: () => 403,
            getContentText: () => '{"ok":false}',
          });
        const result = env.call(data.action, data.payload, data.token);
        calls.push({
          action: data.action,
          requestId: data.payload?.requestId,
          result,
        });
        if (data.action === 'requests.submit' && mode === 'lost-response' && result.ok) {
          mode = '';
          return json(res, {
            ok: false,
            error: {
              code: 'NETWORK',
              message: 'Synthetic lost response after persistence',
            },
          });
        }
        return json(res, result);
      }
      res.writeHead(404);
      return res.end();
    }
    if (url.pathname === '/__test/state')
      return json(res, {
        calls,
        rows: rows(env),
        files: attachments(env).map((file) => ({
          name: file.getName(),
          size: file.getSize(),
          private: file.getSharingAccess() === 'PRIVATE',
          owner: 'requests',
          trashed: file.trashed,
        })),
        notifications: env.sent.map((attempt) => ({
          method: attempt.method,
          recipient: String(attempt.payload.chat_id),
          receipts: attempt.receipts,
        })),
      });
    if (url.pathname === '/__test/transport.js') {
      res.setHeader('Content-Type', 'text/javascript');
      return res.end(transport);
    }
    if (url.pathname.startsWith('/__test/module/')) {
      const relative = url.pathname.slice('/__test/module/'.length).replace(/\.js$/, '.ts');
      const file = resolve(root, relative);
      if (!modules.has(relative) || !contained(file, resolve(root, 'src'))) {
        res.writeHead(404);
        return res.end();
      }
      let source = ts.transpileModule(
        readFileSync(file, 'utf8').replaceAll('import.meta.env.BASE_URL', JSON.stringify('/')),
        {
          compilerOptions: {
            target: ts.ScriptTarget.ES2022,
            module: ts.ModuleKind.ESNext,
          },
        },
      ).outputText;
      source = source.replace(/from ['"]([^'"]+)['"]/g, (_, target) => {
        if (target.endsWith('/services/api')) return "from '/__test/transport.js'";
        return "from '" + target + (extname(target) ? '' : '.js') + "'";
      });
      res.setHeader('Content-Type', 'text/javascript');
      return res.end(source);
    }
    if (url.pathname.startsWith('/__test/image/')) {
      if (!['tiny', '5242880', '5242881'].includes(url.pathname.split('/').at(-1))) {
        res.writeHead(404);
        return res.end();
      }
      res.setHeader('Content-Type', 'image/png');
      return res.end(
        url.pathname.endsWith('/tiny')
          ? tinyPng
          : pngAtSize(Number(url.pathname.split('/').at(-1))),
      );
    }
    const relative =
      decodeURIComponent(url.pathname).replace(/^\//, '') +
      (url.pathname.endsWith('/') ? 'index.html' : '');
    const file = resolve(root, 'dist', relative);
    if (
      !file.startsWith(resolve(root, 'dist') + sep) ||
      !existsSync(file) ||
      !contained(file, resolve(root, 'dist'))
    ) {
      res.writeHead(404);
      return res.end();
    }
    const types = {
      '.html': 'text/html; charset=utf-8',
      '.js': 'text/javascript',
      '.css': 'text/css',
      '.svg': 'image/svg+xml',
      '.png': 'image/png',
      '.webp': 'image/webp',
      '.woff2': 'font/woff2',
      '.json': 'application/json',
    };
    res.setHeader('Content-Type', types[extname(file)] || 'application/octet-stream');
    let content = readFileSync(file);
    if (extname(file) === '.html') {
      content = content.toString().replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
      const entry =
        url.pathname === '/admin/'
          ? 'admin/index'
          : url.pathname === '/commission/'
            ? 'commission'
            : undefined;
      if (entry)
        content = content.replace(
          '</body>',
          `<script type="module" src="/__test/module/src/scripts/${entry}.js"></script></body>`,
        );
    }
    res.end(content);
  } catch {
    res.statusCode = 500;
    json(res, { error: 'Invalid isolation fixture request' });
  }
});
server.listen(port, '127.0.0.1', () =>
  console.log('Commission isolation: http://127.0.0.1:' + server.address().port),
);
