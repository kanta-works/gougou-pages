import { randomBytes } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
const dir = new URL('../.local/', import.meta.url);
await mkdir(dir, { recursive: true, mode: 0o700 });
const file = new URL('gougou.keys.json', dir);
try {
  const key = () => randomBytes(48).toString('base64url');
  await writeFile(
    file,
    JSON.stringify({ SESSION_SECRET: key(), RELEASE_SECRET: key() }, null, 2) + '\n',
    { flag: 'wx', mode: 0o600 },
  );
  console.log('已在 .local/gougou.keys.json 建立兩把獨立的本機密鑰。請勿提交或貼進對話。');
} catch (error) {
  if (error.code !== 'EEXIST') throw error;
  console.log('本機密鑰已存在，保留原設定。');
}
