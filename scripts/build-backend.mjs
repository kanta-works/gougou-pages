import { mkdir, readdir, readFile, writeFile, copyFile, rm } from 'node:fs/promises';
import { parse } from 'yaml';
import { Script } from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const target = path.join(root, 'build/apps-script');
const src = path.join(root, 'backend/apps-script');
const works = path.join(root, 'src/content/works');
const initial = [];
for (const name of (await readdir(works)).sort()) {
  if (!name.endsWith('.md')) continue;
  const source = await readFile(path.join(works, name), 'utf8');
  const header = source.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!header) throw new Error('無法讀取作品欄位 ' + name);
  const { draft, title, imageAlt, order } = parse(header[1]);
  if (draft === true) continue;
  const id = name.slice(0, -3);
  if (
    !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id) ||
    id.length > 64 ||
    typeof title !== 'string' ||
    !title.trim() ||
    typeof imageAlt !== 'string' ||
    !imageAlt.trim() ||
    !Number.isSafeInteger(order) ||
    order < 1
  )
    throw new Error('作品欄位有誤 ' + name);
  initial.push({ id, title, imageAlt, order });
}
if (!initial.length) throw new Error('請先確認至少有一件已核准展示的作品。');
await mkdir(target, { recursive: true });
const files = (await readdir(src)).filter((f) => f.endsWith('.gs') || f === 'appsscript.json');
const forge = (
  await readFile(path.join(root, 'node_modules/node-forge/dist/forge.min.js'), 'utf8')
).replace(/^\/\/# sourceMappingURL=.*$/m, '');
const license = await readFile(path.join(root, 'node_modules/node-forge/LICENSE'), 'utf8');
const generated = {
  'Forge.gs':
    '/* ' +
    license.replaceAll('*/', '* /') +
    ' */\nvar Forge_=(function(){var window={}, navigator={appName:"Netscape"};\n' +
    forge +
    '\nreturn window.forge;})();\n',
  'Originals.gs': 'var ORIGINAL_WORKS_ = ' + JSON.stringify(initial) + ';\n',
};
for (const name of await readdir(target)) {
  // 舊版服務入口不能留在要上傳的目錄。
  if (name.endsWith('.gs') && !files.includes(name) && !Object.hasOwn(generated, name))
    await rm(path.join(target, name));
}
for (const f of files) await copyFile(path.join(src, f), path.join(target, f));
for (const [name, text] of Object.entries(generated))
  await writeFile(path.join(target, name), text);
const code = await Promise.all(
  [...files.filter((f) => f.endsWith('.gs')), ...Object.keys(generated)].map((f) =>
    readFile(path.join(target, f), 'utf8'),
  ),
);
new Script(code.join('\n'));

// 初次登記 Telegram 回呼時只部署登入服務。保留完整版本的同一套驗章及通訊程式。
const loginDir = path.join(root, 'build/telegram-login');
const loginFiles = ['Web.gs', 'Auth.gs', 'Bridge.gs', 'Forge.gs'];
const loginCode = (
  await Promise.all(loginFiles.map((name) => readFile(path.join(target, name), 'utf8')))
).join('\n');
new Script(loginCode);
const { timeZone, runtimeVersion, exceptionLogging, webapp } = JSON.parse(
  await readFile(path.join(target, 'appsscript.json'), 'utf8'),
);
const loginManifest = {
  timeZone,
  runtimeVersion,
  exceptionLogging,
  webapp,
  oauthScopes: ['https://www.googleapis.com/auth/script.external_request'],
};
await mkdir(loginDir, { recursive: true });
await writeFile(path.join(loginDir, 'Code.gs'), loginCode);
await writeFile(
  path.join(loginDir, 'appsscript.json'),
  JSON.stringify(loginManifest, null, 2) + '\n',
);
console.log('Apps Script 已建置於 build/apps-script，沒有上傳或建立遠端資源。');
