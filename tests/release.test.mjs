import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { createHash, createHmac, generateKeyPairSync, sign, verify } from 'node:crypto';
import {
  mkdtemp,
  mkdir,
  readFile,
  writeFile,
  rm,
  symlink,
  link,
  rename,
  lstat,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { parse } from 'yaml';
import forge from 'node-forge';
import sharp from 'sharp';
import { commitArtwork, prepareArtwork } from '../scripts/release-artwork.mjs';
import { runRelease, releaseRequest, verifyWebsite } from '../scripts/release.mjs';

const env = {
  GITHUB_REPOSITORY: 'example/test-repo',
  GITHUB_APP_ID: '100',
  GITHUB_INSTALLATION_ID: '200',
  RELEASE_SECRET: 'x'.repeat(64),
  RELEASE_JOB: 'a'.repeat(64),
  PUBLIC_GAS_URL: 'https://script.google.com/macros/s/test/exec',
};
const gas = await readFile(new URL('../backend/apps-script/Release.gs', import.meta.url), 'utf8');
const fakeSha = 'b'.repeat(40);
const job = {
  id: 'new-one',
  title: '來自 "測試" \\ # : /',
  imageAlt: '一隻狗 \u2028 ---',
  order: 1,
  exists: false,
  operation: 'publish',
};
const sample = await sharp({ create: { width: 1600, height: 800, channels: 3, background: 'red' } })
  .withMetadata()
  .png()
  .toBuffer();
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const image = { data: sample.toString('base64'), sha256: digest(sample) };

function service(overrides = {}) {
  const props = new Map();
  const context = {
    setting_: (name) => env[name],
    requireValue_: (valid, message, code) => {
      if (!valid) throw Error(code || message);
    },
    equal_: (a, b) => a === b,
    lock_: (fn) => fn(),
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (key) => props.get(key),
        setProperty: (key, value) => props.set(key, value),
      }),
    },
    Forge_: forge,
    Utilities: {
      Charset: { UTF_8: 'utf8' },
      DigestAlgorithm: { SHA_256: 'sha256' },
      computeHmacSha256Signature: (text, secret) => [
        ...createHmac('sha256', secret).update(text).digest(),
      ],
      computeDigest: (alg, bytes) => [...createHash(alg).update(bytes).digest()],
      base64Encode: (bytes) => Buffer.from(bytes).toString('base64'),
      base64EncodeWebSafe: (bytes) => Buffer.from(bytes).toString('base64url'),
      computeRsaSha256Signature: (content, pem) => sign('RSA-SHA256', Buffer.from(content), pem),
    },
    claimRelease_: (id) => {
      assert.equal(id, env.RELEASE_JOB);
      return { ...job, fileId: 'approved', sha256: image.sha256 };
    },
    safeFile_: (kind, id) => {
      assert.equal(kind, 'works');
      assert.equal(id, 'approved');
      return { getSize: () => sample.length, getBlob: () => ({ getBytes: () => sample }) };
    },
    ...overrides,
  };
  runInNewContext(gas, context);
  return context;
}

test('GitHub App 只取得指定倉庫的短效授權，派送工作不攜帶私人內容', () => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const calls = [];
  const s = service({
    setting_: (key) =>
      key === 'GITHUB_PRIVATE_KEY'
        ? privateKey.export({ format: 'pem', type: 'pkcs1' }).toString()
        : env[key],
    UrlFetchApp: {
      fetch: (url, options) => {
        calls.push({ url, options });
        const answer = [
          { token: 'test', expires_at: new Date(Date.now() + 600000).toISOString() },
          { object: { sha: fakeSha } },
          {},
        ];
        return {
          getResponseCode: () => 200,
          getContentText: () => JSON.stringify(answer[calls.length - 1]),
        };
      },
    },
  });
  s.dispatchRelease_(env.RELEASE_JOB);
  assert.equal(calls.length, 3);
  assert.deepEqual(JSON.parse(calls[0].options.payload), {
    repositories: ['test-repo'],
    permissions: { actions: 'write', contents: 'read' },
  });
  const [header, payload, sig] = calls[0].options.headers.Authorization.slice(7).split('.');
  assert(
    verify(
      'RSA-SHA256',
      Buffer.from(header + '.' + payload),
      publicKey,
      Buffer.from(sig, 'base64url'),
    ),
  );
  assert.equal(calls[1].url, 'https://api.github.com/repos/example/test-repo/git/ref/heads/main');
  assert.equal(
    calls[2].url,
    'https://api.github.com/repos/example/test-repo/actions/workflows/pages.yml/dispatches',
  );
  assert.deepEqual(JSON.parse(calls[2].options.payload), {
    ref: 'main',
    inputs: { release_job: env.RELEASE_JOB, expected_sha: fakeSha },
  });
  calls.length = 0;
  s.dispatchCommission_();
  assert.equal(calls.length, 2);
  assert.equal(
    calls[1].url,
    'https://api.github.com/repos/example/test-repo/actions/workflows/pages.yml/dispatches',
  );
  assert.deepEqual(JSON.parse(calls[1].options.payload), { ref: 'main' });
});

test('一般更新、開關和作品發布在建置前取得開關，無效回應不能寫入環境或部署', async (t) => {
  const workflow = parse(
    await readFile(new URL('../.github/workflows/pages.yml', import.meta.url), 'utf8'),
  );
  for (const job of [workflow.jobs.build, workflow.jobs.release]) {
    const step = job.steps.findIndex((s) => s.run === 'node scripts/release.mjs commission');
    assert(step >= 0 && step < job.steps.findIndex((s) => s.run === 'npm run build'));
    assert(!JSON.stringify(job.steps[step]).includes('secrets.'));
  }
  const dir = await mkdtemp(join(tmpdir(), 'commission-test-'));
  t.after(() => rm(dir, { force: true, recursive: true }));
  const settings = {
    GITHUB_ENV: join(dir, 'env'),
    GITHUB_REF: 'refs/heads/main',
    GITHUB_SHA: fakeSha,
    GITHUB_EVENT_NAME: 'push',
    PUBLIC_GAS_URL: env.PUBLIC_GAS_URL,
  };
  let data;
  const mock = t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url, env.PUBLIC_GAS_URL);
    assert.deepEqual(JSON.parse(init.body), { action: 'commission.status' });
    return Response.json({ ok: true, data });
  });
  await assert.rejects(
    runRelease('commission', { ...settings, GITHUB_EVENT_NAME: 'pull_request' }),
  );
  assert.equal(mock.mock.callCount(), 0);
  for (const invalid of [
    null,
    { open: 'true', revision: 4 },
    { open: true, revision: -1 },
    { open: true, revision: '1\nOTHER=value' },
    { open: false, revision: 1.5 },
  ]) {
    data = invalid;
    await assert.rejects(runRelease('commission', settings));
  }
  data = { open: true, revision: 3, extra: 'ignored' };
  await runRelease('commission', settings);
  data = { open: false, revision: 4 };
  await runRelease('commission', { ...settings, GITHUB_EVENT_NAME: 'workflow_dispatch' });
  assert.equal(
    await readFile(settings.GITHUB_ENV, 'utf8'),
    'COMMISSION_OPEN=true\nCOMMISSION_REVISION=3\nCOMMISSION_OPEN=false\nCOMMISSION_REVISION=4\n',
  );
});

test('runner 與 Apps Script 同一簽章格式，拒絕竄改、過期、跨倉庫、重放及任意 Drive ID', async () => {
  const s = service();
  let envelope;
  const receive = async (_url, init) => {
    envelope = JSON.parse(init.body);
    const data = s.releaseAction_(envelope.action, envelope.payload);
    return Response.json({ ok: true, data });
  };
  const result = await releaseRequest(env, 'release.claim', { fileId: 'foreign' }, receive);
  assert.deepEqual(result, { ...job, image });
  const validation = await releaseRequest(env, 'release.check', {}, async (_url, init) => {
    const { action, payload } = JSON.parse(init.body);
    return Response.json({ ok: true, data: s.releaseAction_(action, payload) });
  });
  assert.deepEqual(validation, { id: job.id });
  const { action, payload } = envelope;
  assert.throws(() => s.releaseAction_(action, payload), /FORBIDDEN/);
  for (const bad of [{ timestamp: 0 }, { signature: 'x' }, { body: '{}' }])
    assert.throws(() => service().releaseAction_(action, { ...payload, ...bad }), /FORBIDDEN/);
  assert.throws(() => service().releaseAction_('release.result', payload), /FORBIDDEN/);
  const another = service({
    setting_: (name) => (name === 'GITHUB_REPOSITORY' ? 'other/repo' : env[name]),
  });
  assert.throws(() => another.releaseAction_(action, payload), /FORBIDDEN/);
  const changed = service({
    claimRelease_: () => ({ ...job, fileId: 'approved', sha256: 'invalid' }),
  });
  assert.throws(() => changed.releaseAction_(action, payload), /CONFLICT/);
});

test('回報只傳允許欄位與正確版本，ContentService 僅跟隨受信任的一次性網址', async () => {
  let saved, redirected;
  const s = service({
    finishRelease_: (id, result) => {
      saved = { id, ...result };
    },
  });
  const response = await releaseRequest(
    env,
    'release.result',
    { status: 'deployed', sha: fakeSha, private: 'omit' },
    async (url, init) => {
      if (init.method === 'GET') {
        assert.equal(String(url), 'https://script.googleusercontent.com/result');
        assert(!init.body);
        return Response.json({ ok: true, data: redirected });
      }
      const { action, payload } = JSON.parse(init.body);
      redirected = s.releaseAction_(action, payload);
      return Response.redirect('https://script.googleusercontent.com/result', 302);
    },
  );
  assert.deepEqual(saved, { id: env.RELEASE_JOB, status: 'deployed', sha: fakeSha });
  assert.equal(response.received, true);
  await assert.rejects(
    releaseRequest(env, 'release.claim', {}, async () =>
      Response.redirect('https://example.org/wrong', 302),
    ),
  );
});

async function repo(t) {
  const cwd = await mkdtemp(join(tmpdir(), 'gougou-release-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  git('init', '--quiet', '-b', 'main');
  git('config', 'user.name', '測試');
  git('config', 'user.email', 'test@example.org');
  git('config', 'commit.gpgsign', 'false');
  git('config', 'core.hooksPath', '/dev/null');
  const md = 'src/content/works/',
    webp = 'src/assets/works/';
  for (const dir of [md, webp]) await mkdir(join(cwd, dir), { recursive: true });
  await writeFile(
    join(cwd, md + 'wave.md'),
    '---\ntitle: 測試\nimage: ../../assets/works/wave.webp\nimageAlt: 角色\norder: 1\n---\n',
  );
  await writeFile(join(cwd, webp + 'wave.webp'), await sharp(sample).webp().toBuffer());
  git('add', '--', 'src/');
  git('commit', '-qm', '初始作品');
  return {
    cwd,
    git,
    head: git('rev-parse', 'HEAD'),
    md: md + job.id + '.md',
    webp: webp + job.id + '.webp',
  };
}

test('新增展示圖保留比例並移除 metadata，更新與下架只提交對應作品兩檔', async (t) => {
  const { cwd, git, head, md, webp } = await repo(t);
  const untouched = await readFile(join(cwd, 'src/assets/works/wave.webp'));
  const pending = await prepareArtwork({ ...job, image, extra: 'secret' }, head, cwd);
  const added = await commitArtwork(pending, head, cwd);
  assert.deepEqual(git('diff', '--name-only', head, added).split('\n').sort(), [md, webp].sort());
  const text = await readFile(join(cwd, md), 'utf8');
  assert.deepEqual(parse(text.split('\n').slice(1, -2).join('\n')), {
    title: job.title,
    imageAlt: job.imageAlt,
    image: '../../assets/works/new-one.webp',
    order: 1,
  });
  // 先關閉讀檔控制代碼，再交給 Sharp。檔案輸入的快取可能在 Windows 阻擋下架。
  const metadata = await sharp(await readFile(join(cwd, webp))).metadata();
  assert.equal(metadata.width, 1440);
  assert.equal(metadata.height, 720);
  assert.equal(metadata.format, 'webp');
  assert.equal(metadata.exif, undefined);
  const edit = { ...job, exists: true, title: '新的名稱' };
  const second = await commitArtwork(await prepareArtwork(edit, added, cwd), added, cwd);
  assert.equal(git('diff', '--name-only', added, second), md);
  const retry = await prepareArtwork({ ...edit, savedSha: second }, second, cwd);
  assert.equal(await commitArtwork(retry, second, cwd), second);
  await assert.rejects(prepareArtwork({ ...edit, savedSha: added }, second, cwd));
  const del = { ...edit, operation: 'unpublish' };
  const third = await commitArtwork(await prepareArtwork(del, second, cwd), second, cwd);
  assert.deepEqual(git('diff', '--name-only', second, third).split('\n').sort(), [md, webp].sort());
  assert.equal(git('ls-files', md, webp), '');
  await assert.rejects(lstat(join(cwd, md)), { code: 'ENOENT' });
  await assert.rejects(lstat(join(cwd, webp)), { code: 'ENOENT' });
  assert.deepEqual(await readFile(join(cwd, 'src/assets/works/wave.webp')), untouched);
  assert.equal(git('diff', head, third, '--', 'src/content/works/wave.md'), '');
  assert.equal((await prepareArtwork({ ...del, savedSha: third }, third, cwd)).savedSha, third);
});

test('拒絕路徑穿越、錯誤版本、變更封面圖片、失效圖片及未經核准的額外提交', async (t) => {
  const { cwd, git, head } = await repo(t);
  for (const change of [
    { id: '../secret' },
    { id: 'bad/id' },
    { id: 'bad\\id' },
    { title: 'a\n---\nother: b' },
    { order: 0 },
    { exists: true },
    { id: 'wave', exists: true },
    { id: 'wave', exists: true, operation: 'unpublish', image: undefined },
    { image: { ...image, sha256: '0'.repeat(64) } },
    { image: undefined },
  ])
    await assert.rejects(prepareArtwork({ ...job, image, ...change }, head, cwd));
  await assert.rejects(prepareArtwork({ ...job, image }, fakeSha, cwd));
  const update = await prepareArtwork(
    { ...job, id: 'wave', exists: true },
    git('rev-parse', 'HEAD'),
    cwd,
  );
  await writeFile(join(cwd, 'not-art.txt'), '額外異動');
  git('add', '--', 'not-art.txt');
  await assert.rejects(commitArtwork(update, git('rev-parse', 'HEAD'), cwd));
});

test('替換圖片後立即下架，僅移除核准作品並保留其他資產', async (t) => {
  const { cwd, git, head, md, webp } = await repo(t);
  const added = await commitArtwork(await prepareArtwork({ ...job, image }, head, cwd), head, cwd);
  const bytes = await sharp({ create: { width: 32, height: 48, channels: 3, background: 'blue' } })
    .png()
    .toBuffer();
  const replacement = { data: bytes.toString('base64'), sha256: digest(bytes) };
  const edited = await commitArtwork(
    await prepareArtwork({ ...job, exists: true, image: replacement }, added, cwd),
    added,
    cwd,
  );
  assert.equal(git('diff', '--name-only', added, edited), webp);
  const metadata = await sharp(await readFile(join(cwd, webp))).metadata();
  assert.equal(metadata.width, 32);
  assert.equal(metadata.height, 48);
  const removed = await commitArtwork(
    await prepareArtwork({ ...job, exists: true, operation: 'unpublish' }, edited, cwd),
    edited,
    cwd,
  );
  assert.deepEqual(
    git('diff', '--name-only', edited, removed).split('\n').sort(),
    [md, webp].sort(),
  );
  assert.equal(git('diff', head, removed), '');
  await assert.rejects(lstat(join(cwd, webp)), { code: 'ENOENT' });
});

test('原生檔案 symlink 必須由正式檢查拒絕', async (t) => {
  const { cwd, git, md } = await repo(t);
  try {
    await symlink('wave.md', join(cwd, md), 'file');
  } catch (error) {
    if (process.platform !== 'win32' || error.code !== 'EPERM') throw error;
    t.skip(
      'Windows 一般權限無法建立檔案 symlink（EPERM）；另測 junction 與硬連結，原生 symlink 仍須由 Ubuntu CI 驗證。',
    );
    return;
  }
  assert((await lstat(join(cwd, md))).isSymbolicLink());
  git('add', '--', md);
  git('commit', '-qm', '測試符號連結');
  const before = await readFile(join(cwd, 'src/content/works/wave.md'));
  await assert.rejects(prepareArtwork({ ...job, image }, git('rev-parse', 'HEAD'), cwd), {
    message: 'Expected a regular single-link file: ' + md,
  });
  assert.deepEqual(await readFile(join(cwd, 'src/content/works/wave.md')), before);
  assert.equal(git('status', '--porcelain'), '');
});

test('目錄連結（Windows junction）不可繞過正式路徑檢查', async (t) => {
  const { cwd, git } = await repo(t);
  const outside = await mkdtemp(join(tmpdir(), 'gougou-link-target-'));
  t.after(() => rm(outside, { recursive: true, force: true }));
  const target = join(outside, 'works');
  const linked = join(cwd, 'src/content/works');
  await rename(linked, target);
  await symlink(target, linked, process.platform === 'win32' ? 'junction' : 'dir');
  assert((await lstat(linked)).isSymbolicLink());
  git('add', '-A');
  if (git('status', '--porcelain')) git('commit', '-qm', '測試目錄連結');
  const before = await readFile(join(target, 'wave.md'));
  await assert.rejects(
    prepareArtwork({ ...job, id: 'wave', exists: true }, git('rev-parse', 'HEAD'), cwd),
    { message: 'Expected a regular directory: src/content/works' },
  );
  assert.deepEqual(await readFile(join(target, 'wave.md')), before);
  assert.equal(git('status', '--porcelain'), '');
});

test('硬連結不可用來發布或下架，原始資產保持不變', async (t) => {
  const { cwd, git, md, webp } = await repo(t);
  const target = join(cwd, 'src/assets/works/wave.webp');
  const before = await readFile(target);
  await writeFile(
    join(cwd, md),
    '---\ntitle: 測試\nimage: ../../assets/works/new-one.webp\nimageAlt: 角色\norder: 1\n---\n',
  );
  await link(target, join(cwd, webp));
  assert.equal((await lstat(target)).nlink, 2);
  git('add', '--', md, webp);
  git('commit', '-qm', '測試硬連結');
  for (const operation of ['publish', 'unpublish']) {
    await assert.rejects(
      prepareArtwork({ ...job, exists: true, operation }, git('rev-parse', 'HEAD'), cwd),
      { message: 'Expected a regular single-link file: ' + webp },
    );
  }
  assert.deepEqual(await readFile(target), before);
  assert.deepEqual(await readFile(join(cwd, webp)), before);
  assert.equal(git('status', '--porcelain'), '');
});

test('部署必須核對正式子目錄和版本，PR 無法操作發布', async () => {
  const workflow = parse(
    await readFile(new URL('../.github/workflows/pages.yml', import.meta.url), 'utf8'),
  );
  assert.equal(workflow.permissions.contents, 'read');
  assert.equal(workflow.jobs.release.permissions.contents, 'write');
  assert.match(workflow.jobs.release.if, /workflow_dispatch/);
  assert(!JSON.stringify(workflow.jobs.build).includes('secrets.'));
  await verifyWebsite('https://example.org/gougou-pages', fakeSha, async (url) => {
    assert.equal(url.pathname, '/gougou-pages/release.json');
    return Response.json({ commitSha: fakeSha });
  });
  await assert.rejects(verifyWebsite('http://example.org/', fakeSha));
  await assert.rejects(
    runRelease('prepare', {
      ...env,
      GITHUB_REF: 'refs/heads/main',
      GITHUB_SHA: fakeSha,
      GITHUB_EVENT_NAME: 'pull_request',
    }),
  );
});

test('僅在 Pages 與遠端 main 同時吻合才回報部署成功，失敗仍保留保存版本', async (t) => {
  const results = [];
  const s = service({ finishRelease_: (_id, result) => results.push({ ...result }) });
  const success = {
    ...env,
    GITHUB_REF: 'refs/heads/main',
    GITHUB_TOKEN: 'test-token',
    GITHUB_EVENT_NAME: 'workflow_dispatch',
    GITHUB_SHA: fakeSha,
    RELEASE_RESULT: 'success',
    PAGES_RESULT: 'success',
    SITE_URL: 'https://example.org/subpath/',
    RELEASE_SHA: fakeSha,
    SAVED_SHA: 'c'.repeat(40),
  };
  let remote = fakeSha;
  const mock = t.mock.method(globalThis, 'fetch', async (url, opts) => {
    if (String(url).startsWith('https://example.org/subpath/release.json?check=')) {
      assert(!opts.headers);
      return Response.json({ commitSha: fakeSha });
    }
    if (url === 'https://api.github.com/repos/example/test-repo/git/ref/heads/main') {
      return Response.json({ object: { sha: remote } });
    }
    assert.equal(url, env.PUBLIC_GAS_URL);
    const { action, payload } = JSON.parse(opts.body);
    return Response.json({ ok: true, data: s.releaseAction_(action, payload) });
  });
  await runRelease('finish', success);
  assert.deepEqual(results.shift(), { status: 'deployed', sha: success.SAVED_SHA });
  remote = 'd'.repeat(40);
  await assert.rejects(runRelease('finish', success));
  assert.equal(results.shift().status, 'failed');
  mock.mock.resetCalls();
  await runRelease('finish', { ...success, PAGES_RESULT: 'failure' });
  assert.equal(mock.mock.callCount(), 1);
  const failed = results.shift();
  assert.equal(failed.status, 'failed');
  assert.equal(failed.sha, success.SAVED_SHA);
});
