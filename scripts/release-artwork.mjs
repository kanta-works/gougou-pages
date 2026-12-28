import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { lstat, readFile, unlink, writeFile } from 'node:fs/promises';
import { parse } from 'yaml';
import sharp from 'sharp';

const commit = /^[a-f0-9]{40}$/;
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');

function git(cwd, args, auth = {}) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { PATH: process.env.PATH, HOME: process.env.HOME, GIT_TERMINAL_PROMPT: '0', ...auth },
  }).trimEnd();
}

function filesFor(id) {
  assert(typeof id === 'string' && id.length <= 64 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id));
  return ['src/content/works/' + id + '.md', 'src/assets/works/' + id + '.webp'];
}

async function regularFiles(cwd, paths) {
  const contents = [];
  for (const file of paths) {
    const parts = file.split('/');
    for (let i = 1; i < parts.length; i++) {
      const dir = await lstat(cwd + '/' + parts.slice(0, i).join('/'));
      assert(
        !dir.isSymbolicLink() && dir.isDirectory(),
        'Expected a regular directory: ' + parts.slice(0, i).join('/'),
      );
    }
    const path = cwd + '/' + file;
    const stat = await lstat(path).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (stat)
      assert(
        !stat.isSymbolicLink() && stat.isFile() && stat.nlink === 1,
        'Expected a regular single-link file: ' + file,
      );
    contents.push(stat ? await readFile(path) : null);
  }
  assert(Boolean(contents[0]) === Boolean(contents[1]));
  return contents;
}

function artworkText(job) {
  const valid = (value, limit) =>
    typeof value === 'string' &&
    value.length <= limit &&
    value &&
    value.trim() === value &&
    !/[\x00-\x1f\x7f]/.test(value);
  assert(valid(job.title, 80) && valid(job.imageAlt, 500));
  assert(Number.isInteger(job.order) && job.order > 0 && job.order <= 99999);
  // YAML 雙引號接受 JSON 字串跳脫。另跳脫可能被解析成換行的 Unicode 字元。
  const quote = (value) =>
    JSON.stringify(value).replace(
      /[\u0085\u2028\u2029]/g,
      (character) => '\\u' + character.charCodeAt(0).toString(16).padStart(4, '0'),
    );
  const image = '../../assets/works/' + job.id + '.webp';
  return [
    '---',
    'title: ' + quote(job.title),
    'image: ' + quote(image),
    'imageAlt: ' + quote(job.imageAlt),
    'order: ' + job.order,
    '---',
    '',
  ].join('\n');
}

async function convert(image) {
  const data = image.data;
  assert(
    typeof data === 'string' &&
      data.length > 0 &&
      data.length <= Math.ceil((5 * 1024 * 1024) / 3) * 4,
  );
  const bytes = Buffer.from(data, 'base64');
  assert(
    bytes.length <= 5 * 1024 * 1024 &&
      bytes.toString('base64') === data &&
      hash(bytes) === image.sha256,
  );
  const input = sharp(bytes, { limitInputPixels: 32_000_000, failOn: 'warning' });
  const meta = await input.metadata();
  assert(['png', 'jpeg', 'webp'].includes(meta.format) && (meta.pages ?? 1) === 1);
  return input
    .rotate()
    .resize(1440, 1440, { fit: 'inside', withoutEnlargement: true })
    .webp({ quality: 92 })
    .toBuffer();
}

function checkBase(cwd, head) {
  assert(commit.test(head) && git(cwd, ['rev-parse', 'HEAD']) === head);
}

function fingerprint(contents) {
  return hash(JSON.stringify(contents.map((file) => file && hash(file))));
}

export async function prepareArtwork(job, head, cwd = process.cwd()) {
  checkBase(cwd, head);
  assert(!git(cwd, ['status', '--porcelain']));
  const paths = filesFor(job.id);
  assert(typeof job.exists === 'boolean' && ['publish', 'unpublish'].includes(job.operation));
  const publish = job.operation === 'publish';
  assert(job.id !== 'wave' || (publish && !job.image && job.exists));
  if (!publish) assert(job.exists && !job.image);
  const [md, image] = await regularFiles(cwd, paths);
  const published = Boolean(md);
  let data;
  if (published) {
    const source = md.toString('utf8').match(/^---\r?\n([\s\S]*?)\r?\n---\s*$/);
    assert(source);
    data = parse(source[1], { maxAliasCount: 0 });
    assert(data.image === '../../assets/works/' + job.id + '.webp' && !data.draft);
  }
  if (job.savedSha) {
    // 重試只重新部署，不重新提交，也不得覆蓋後來手動修改的同一件作品。
    assert(commit.test(job.savedSha) && !job.image && publish === published);
    git(cwd, ['merge-base', '--is-ancestor', job.savedSha, head]);
    git(cwd, ['diff', '--exit-code', job.savedSha, head, '--', ...paths]);
    if (publish)
      assert(
        data.title === job.title && data.imageAlt === job.imageAlt && data.order === job.order,
      );
  } else if (publish) {
    assert(published === job.exists && (published || job.image));
    const source = artworkText(job);
    const webp = job.image ? await convert(job.image) : image;
    if (job.image) await writeFile(cwd + '/' + paths[1], webp);
    await writeFile(cwd + '/' + paths[0], source);
  } else {
    assert(published);
    for (const name of paths) await unlink(cwd + '/' + name);
  }
  return {
    id: job.id,
    savedSha: job.savedSha || '',
    fingerprint: fingerprint(await regularFiles(cwd, paths)),
  };
}

// 不使用 git add .。建置後重新計算兩個核准檔案的雜湊，再核對索引。
export async function commitArtwork(prepared, head, cwd = process.cwd()) {
  checkBase(cwd, head);
  const paths = filesFor(prepared.id);
  assert(fingerprint(await regularFiles(cwd, paths)) === prepared.fingerprint);
  assert(!git(cwd, ['diff', '--cached', '--name-only']));
  if (prepared.savedSha) {
    assert(commit.test(prepared.savedSha));
    return head;
  }
  git(cwd, ['add', '-A', '--', ...paths]);
  const staged = git(cwd, ['diff', '--cached', '--name-only']);
  if (!staged) return head;
  assert(staged.split('\n').every((path) => paths.includes(path)));
  git(cwd, [
    '-c',
    'user.name=github-actions[bot]',
    '-c',
    'user.email=41898282+github-actions[bot]@users.noreply.github.com',
    'commit',
    '--quiet',
    '-m',
    'feat(works): 更新核准作品 ' + prepared.id,
  ]);
  return git(cwd, ['rev-parse', 'HEAD']);
}

export function pushArtwork(token, repo, cwd = process.cwd()) {
  assert(token && /^[\w.-]+\/[\w.-]+$/.test(repo));
  const basic = Buffer.from('x-access-token:' + token).toString('base64');
  git(cwd, ['push', 'https://github.com/' + repo + '.git', 'HEAD:refs/heads/main'], {
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader',
    GIT_CONFIG_VALUE_0: 'AUTHORIZATION: basic ' + basic,
  });
}
