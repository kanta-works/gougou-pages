import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { parse } from 'yaml';
import { runRelease, releaseRequest } from '../scripts/release.mjs';
import { createReleaseService } from './helpers/release-service.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const hash = (value) => createHash('sha256').update(value).digest('hex');
const files = (id) => ['src/assets/works/' + id + '.webp', 'src/content/works/' + id + '.md'];
const plain = (value) => JSON.parse(JSON.stringify(value));
const fullBuild = process.env.RELEASE_DRILL_BUILD === '1';
const privateOutput = process.env.RELEASE_DRILL_REPORT;
const syntheticImage = async (color) => ({
  type: 'image/png',
  data: (
    await sharp({ create: { width: 48, height: 32, channels: 3, background: color } })
      .png()
      .toBuffer()
  ).toString('base64'),
});

// 使用正式 CLI 的相同入口。Git 寫入只會落在本次建立的本機 bare 倉庫。
// 未知 HTTP 直接失敗；Git 在 repo 層禁止 HTTP(S)，也不讀全域設定或憑證。
test('離線發行演練：管理申請、核准、保存、Pages 失敗與復原', async (t) => {
  const temp = await mkdtemp(join(tmpdir(), 'gougou-drill-'));
  const cwd = join(temp, 'checkout');
  const bare = join(temp, 'remote.git');
  const originalCwd = process.cwd();
  const originalEnv = { ...process.env };
  t.after(async () => {
    process.chdir(originalCwd);
    for (const key of Object.keys(process.env)) if (!(key in originalEnv)) delete process.env[key];
    Object.assign(process.env, originalEnv);
    await rm(temp, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  });
  const git = (...args) =>
    execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: join(temp, 'empty-config'),
        GIT_TERMINAL_PROMPT: '0',
      },
    }).trim();
  await mkdir(cwd);
  await writeFile(join(temp, 'empty-config'), '');
  // 僅複製公開來源，從不掃描 .env、.local 或使用者設定。
  for (const name of [
    'src',
    'public',
    'scripts',
    'tests/helpers/gallery-static-server.mjs',
    'astro.config.mjs',
    'package.json',
    'tsconfig.json',
  ])
    await cp(join(root, name), join(cwd, name), { recursive: true });
  await writeFile(join(cwd, '.gitignore'), 'node_modules/\ndist/\n.astro/\n');
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Release Drill');
  git('config', 'user.email', 'drill@example.org');
  git('config', 'commit.gpgsign', 'false');
  git('config', 'core.autocrlf', 'false');
  git('config', 'core.hooksPath', join(temp, 'no-hooks'));
  git('config', 'protocol.allow', 'never');
  git('config', 'protocol.file.allow', 'always');
  git('init', '--bare', '-q', bare);
  git(
    'config',
    'url.' + bare.replaceAll('\\', '/') + '.insteadOf',
    'https://github.com/example/test-repo.git',
  );
  assert.equal(git('remote'), '');
  assert.equal(git('config', 'protocol.allow'), 'never');
  git('add', '.');
  git('commit', '-qm', '合成演練來源');
  git('push', bare, 'HEAD:refs/heads/main');
  const base = git('rev-parse', 'HEAD');
  // 正式 commitArtwork 自行縮限環境；repo 本地設定仍確保外部協定禁止。
  process.env.GIT_CONFIG_NOSYSTEM = '1';
  process.env.GIT_CONFIG_GLOBAL = join(temp, 'empty-config');
  process.env.HOME = temp;
  process.env.USERPROFILE = temp;
  process.chdir(cwd);
  const remoteHead = () => git('--git-dir=' + bare, 'rev-parse', 'refs/heads/main');
  const s = createReleaseService();
  const dispatches = [],
    results = [],
    claims = [],
    timeline = [];
  let pagesHead = base,
    lostAcknowledgment = 0;
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  s.props.GITHUB_PRIVATE_KEY = privateKey.export({ format: 'pem', type: 'pkcs8' }).toString();
  Object.assign(s.context.Utilities, {
    computeRsaSha256Signature: (content, pem) => sign('RSA-SHA256', Buffer.from(content), pem),
  });
  s.context.UrlFetchApp = {
    fetch(url, options) {
      let data;
      if (url === 'https://api.github.com/app/installations/200/access_tokens') {
        assert.deepEqual(JSON.parse(options.payload), {
          repositories: ['test-repo'],
          permissions: { actions: 'write', contents: 'read' },
        });
        data = {
          token: 'synthetic-installation',
          expires_at: new Date(Date.now() + 600000).toISOString(),
        };
      } else if (url === 'https://api.github.com/repos/example/test-repo/git/ref/heads/main') {
        data = { object: { sha: remoteHead() } };
      } else if (
        url ===
        'https://api.github.com/repos/example/test-repo/actions/workflows/pages.yml/dispatches'
      ) {
        const request = JSON.parse(options.payload);
        assert.deepEqual(Object.keys(request.inputs).sort(), ['expected_sha', 'release_job']);
        assert.equal(request.ref, 'main');
        assert.equal(request.inputs.expected_sha, remoteHead());
        dispatches.push(request.inputs);
        data = {};
      } else throw Error('未列入演練白名單的 Apps Script HTTP');
      return { getResponseCode: () => 200, getContentText: () => JSON.stringify(data) };
    },
  };
  const endpoint = 'https://script.google.com/macros/s/synthetic-release-drill/exec';
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (String(url).startsWith('https://example.org/drill/release.json?'))
      return Response.json({ commitSha: pagesHead });
    if (url === 'https://api.github.com/repos/example/test-repo/git/ref/heads/main')
      return Response.json({ object: { sha: remoteHead() } });
    assert.equal(url, endpoint, '演練禁止未列入白名單的 HTTP');
    const request = JSON.parse(options.body);
    const response = JSON.parse(s.context.callApi(options.body));
    if (request.action === 'release.claim' && response.ok) claims.push(response.data);
    if (request.action === 'release.result') {
      const result = JSON.parse(request.payload.body);
      results.push({
        jobId: result.jobId,
        status: result.status,
        sha: result.sha,
        accepted: response.ok,
      });
      if (response.ok && result.status === 'deployed' && lostAcknowledgment > 0) {
        lostAcknowledgment--;
        throw Error('合成回執遺失');
      }
    }
    return Response.json(response);
  });
  const list = () => {
    const response = s.call('admin.works.list');
    assert(response.ok);
    return response.data.works;
  };
  const ref = (id) => ({ id, revision: list().find((work) => work.id === id)?.revision || 0 });
  const admin = (operation, payload) => {
    const response = s.call('admin.works.' + operation, payload);
    assert.equal(response.ok, true, response.error?.message);
    return response.data;
  };
  const initial = list();
  const specialCount = initial.filter((work) => ['wave', 'rest'].includes(work.id)).length;
  const portfolioCount = initial.length - specialCount;
  assert(portfolioCount > 0, '演練來源須保留至少一件一般作品');
  const alpha = { id: 'drill-alpha', title: '合成作品甲', imageAlt: '紅色矩形', order: 20 };
  const beta = { id: 'drill-beta', title: '未核准的合成草稿乙', imageAlt: '綠色矩形', order: 21 };
  admin('save', { ...alpha, revision: 0, image: await syntheticImage('red') });
  admin('save', { ...beta, revision: 0, image: await syntheticImage('green') });
  const betaBefore = plain(s.context.readRow_('Works', beta.id));
  let sequence = 0,
    dependenciesCopied = false;
  async function build(label, expectedCount) {
    const names = (await readdir(join(cwd, 'src/content/works'))).filter((name) =>
      name.endsWith('.md'),
    );
    assert.equal(names.length, expectedCount);
    for (const name of names) {
      const md = await readFile(join(cwd, 'src/content/works', name), 'utf8');
      const fields = parse(md.match(/^---\r?\n([\s\S]*?)\r?\n---/)[1]);
      const bytes = await readFile(resolve(cwd, 'src/content/works', fields.image));
      assert.equal((await sharp(bytes).metadata()).format, 'webp');
    }
    await mkdir(join(cwd, 'dist'), { recursive: true });
    if (fullBuild && ['新增', '下架', '再上架'].includes(label)) {
      // 使用本次工作樹已安裝的依賴，輸出與快取均留在隔離 checkout。
      if (!dependenciesCopied) {
        await cp(join(root, 'node_modules'), join(cwd, 'node_modules'), { recursive: true });
        dependenciesCopied = true;
      }
      const buildEnv = {
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
        TEMP: temp,
        TMP: temp,
        HOME: temp,
        USERPROFILE: temp,
        SITE_URL: 'https://example.org/drill/',
        ASTRO_TELEMETRY_DISABLED: '1',
        SHARP_THREADS: '1',
        VIPS_CONCURRENCY: '1',
      };
      const output = execFileSync(
        process.execPath,
        [join(cwd, 'node_modules/astro/bin/astro.mjs'), 'build'],
        { cwd, env: buildEnv, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 },
      );
      const check = execFileSync(process.execPath, ['scripts/check-site.mjs'], {
        cwd,
        env: buildEnv,
        encoding: 'utf8',
        maxBuffer: 8 * 1024 * 1024,
      });
      assert.match(output, /Complete!/);
      assert(
        check.includes(
          'Verified ' +
            (expectedCount - specialCount + 5) +
            ' pages, ' +
            (expectedCount - specialCount) +
            ' works',
        ),
      );
      return { mode: 'astro-build-and-site-check', works: expectedCount, check: check.trim() };
    }
    // 快速回歸驗證檔頭與所有 WebP 可解碼；不冒稱完整網站建置。
    return { mode: 'markdown-and-webp-validation', works: expectedCount };
  }
  async function release(
    label,
    operation,
    expectedFiles,
    { pages = 'success', loseAck = false, count = initial.length + 1 } = {},
  ) {
    const before = git('rev-parse', 'HEAD');
    const previousJob = plain(s.context.readRow_('Works', alpha.id)).job;
    const approved = plain(s.context.readRow_('Works', alpha.id)).draft;
    const approvedRevision = ref(alpha.id).revision;
    const reportOffset = results.length;
    admin(operation, ref(alpha.id));
    const dispatch = dispatches.at(-1);
    const current = plain(s.context.readRow_('Works', alpha.id));
    assert.equal(current.job.status, 'queued');
    const outputPath = join(temp, 'output-' + ++sequence);
    const env = {
      GITHUB_REPOSITORY: s.props.GITHUB_REPOSITORY,
      GITHUB_TOKEN: 'synthetic-token',
      RELEASE_SECRET: s.props.RELEASE_SECRET,
      RELEASE_JOB: dispatch.release_job,
      PUBLIC_GAS_URL: endpoint,
      SITE_URL: 'https://example.org/drill/',
      GITHUB_REF: 'refs/heads/main',
      GITHUB_EVENT_NAME: 'workflow_dispatch',
      GITHUB_SHA: dispatch.expected_sha,
      EXPECTED_SHA: dispatch.expected_sha,
      GITHUB_OUTPUT: outputPath,
    };
    await runRelease('prepare', env);
    assert.equal(s.context.readRow_('Works', alpha.id).job.status, 'processing');
    const claim = claims.at(-1);
    assert.equal(claim.id, alpha.id);
    assert.equal(claim.operation, current.job.operation);
    if (operation === 'retry') {
      assert.notEqual(current.job.jobId, previousJob.jobId);
      assert.equal(claim.savedSha, previousJob.savedSha);
      assert.equal(claim.image, undefined);
      await assert.rejects(
        releaseRequest({ ...env, RELEASE_JOB: previousJob.jobId }, 'release.check'),
      );
    } else if (claim.operation === 'publish') {
      assert.equal(claim.title, approved.title);
      if (claim.image) assert.equal(claim.image.sha256, approved.sha256);
    } else assert.equal(claim.image, undefined);
    const buildResult = await build(label, count);
    const outputs = async () =>
      Object.fromEntries(
        (await readFile(outputPath, 'utf8'))
          .trim()
          .split('\n')
          .map((line) => line.split('=')),
      );
    const prepared = await outputs();
    await runRelease('save', {
      ...env,
      WORK_ID: prepared.id,
      WORK_FINGERPRINT: prepared.fingerprint,
      PREVIOUS_SHA: prepared.savedSha,
    });
    const saved = await outputs();
    assert.equal(remoteHead(), saved.head);
    assert.equal(s.context.readRow_('Works', alpha.id).job.status, 'saved');
    assert.equal(s.context.readRow_('Works', alpha.id).job.savedSha, saved.saved);
    const changed = git('diff', '--name-only', before, saved.head)
      .split('\n')
      .filter(Boolean)
      .sort();
    assert.deepEqual(changed, [...expectedFiles].sort());
    assert.equal(git('status', '--porcelain'), '');
    assert.equal(
      git('diff', base, saved.head, '--', ...initial.flatMap((work) => files(work.id))),
      '',
    );
    if (operation === 'retry') {
      assert.equal(saved.head, before);
      assert.equal(saved.saved, previousJob.savedSha);
    }
    assert.equal(
      JSON.parse(await readFile(join(cwd, 'dist/release.json'), 'utf8')).commitSha,
      saved.head,
    );
    if (pages === 'success') pagesHead = saved.head;
    lostAcknowledgment = loseAck ? 1 : 0;
    await runRelease('finish', {
      ...env,
      RELEASE_RESULT: 'success',
      PAGES_RESULT: pages,
      RELEASE_SHA: saved.head,
      SAVED_SHA: saved.saved,
    });
    const after = list().find((work) => work.id === alpha.id);
    assert.equal(after.job.status, pages === 'success' ? 'deployed' : 'failed');
    assert.equal(after.job.saved, true);
    const digests = {};
    for (const name of files(alpha.id))
      digests[name] = await readFile(join(cwd, name))
        .then(hash)
        .catch((e) => {
          if (e.code !== 'ENOENT') throw e;
          return null;
        });
    timeline.push({
      label,
      operation,
      jobId: env.RELEASE_JOB,
      retryOf: operation === 'retry' ? previousJob.jobId : null,
      approvedRevision,
      queuedRevision: current.revision,
      states: ['queued', 'processing', 'saved', after.job.status],
      claim: { ...claim, image: claim.image && { sha256: claim.image.sha256 } },
      dispatchSha: env.GITHUB_SHA,
      savedSha: saved.saved,
      releaseSha: saved.head,
      allowedFiles: files(alpha.id),
      changed,
      digests,
      build: buildResult,
      pages: { result: pages, commitSha: pagesHead },
      reports: results.slice(reportOffset),
      readback: after,
    });
    assert.deepEqual(plain(s.context.readRow_('Works', beta.id)), betaBefore);
    assert.equal(git('ls-files', ...files(beta.id)), '');
    return { env, saved };
  }
  await release('新增', 'publish', files(alpha.id));
  admin('save', { ...alpha, ...ref(alpha.id), title: '合成作品甲改名' });
  await release('改名保留網址', 'publish', [files(alpha.id)[1]]);
  assert.equal(git('ls-files', 'src/content/works/drill-alpha.md'), files(alpha.id)[1]);
  admin('save', {
    ...alpha,
    ...ref(alpha.id),
    title: '合成作品甲改名',
    image: await syntheticImage('blue'),
  });
  await release('換圖', 'publish', [files(alpha.id)[0]]);
  admin('save', {
    ...alpha,
    ...ref(alpha.id),
    title: '下架前保留的私人草稿',
    image: await syntheticImage('purple'),
  });
  const preserved = plain(s.context.readRow_('Works', alpha.id)).draft;
  await release('下架', 'unpublish', files(alpha.id), { count: initial.length });
  assert.deepEqual(plain(s.context.readRow_('Works', alpha.id)).draft, preserved);
  assert.equal(list().find((work) => work.id === alpha.id).published, undefined);
  const preview = admin('image', ref(alpha.id));
  assert.equal(hash(Buffer.from(preview.data, 'base64')), preserved.sha256);
  const failed = await release('再上架', 'publish', files(alpha.id), { pages: 'failure' });
  assert.notEqual(pagesHead, failed.saved.head);
  const beforeDenied = plain(s.context.readRow_('Works', alpha.id));
  const denied = s.call('admin.works.save', {
    ...alpha,
    ...ref(alpha.id),
    title: '未核准後編輯',
    image: await syntheticImage('yellow'),
  });
  assert.equal(denied.error.code, 'BUSY');
  assert.deepEqual(plain(s.context.readRow_('Works', alpha.id)), beforeDenied);
  await assert.rejects(
    releaseRequest(failed.env, 'release.result', { status: 'deployed', sha: '0'.repeat(40) }),
  );
  // 模擬另一筆已核准的一般 main 更新；重試須部署目前 main，仍回報原保存版本。
  await writeFile(join(cwd, 'public/drill-build.txt'), 'synthetic independent main update\n');
  git('add', '--', 'public/drill-build.txt');
  git('commit', '-qm', '合成獨立 main 更新');
  git('push', bare, 'HEAD:refs/heads/main');
  const interveningCommit = remoteHead();
  const retried = await release('已保存版本重試', 'retry', []);
  assert.notEqual(retried.saved.head, retried.saved.saved);
  assert.equal(retried.saved.saved, failed.saved.saved);
  assert.equal(list().find((work) => work.id === alpha.id).published.title, preserved.title);
  admin('save', { ...alpha, ...ref(alpha.id), title: '回執重送測試' });
  const acknowledged = await release('部署成功回執中斷', 'publish', [files(alpha.id)[1]], {
    loseAck: true,
  });
  const finalReports = timeline.at(-1).reports.filter((report) => report.status === 'deployed');
  assert.equal(finalReports.length, 2);
  assert(finalReports.every((report) => report.accepted));
  assert.equal(dispatches.length, timeline.length);
  // 已 push，但 runner 輸出寫入失敗，saved 回報尚未送出：不能宣稱可自動恢復。
  // 以目錄充當 GITHUB_OUTPUT 重現寫入失敗，無須改權限或修改正式發布程式。
  const unknownBefore = git('rev-parse', 'HEAD');
  admin('unpublish', ref(alpha.id));
  const unknownDispatch = dispatches.at(-1);
  const unknownOutput = join(temp, 'unreported-output');
  const unknownEnv = {
    ...acknowledged.env,
    RELEASE_JOB: unknownDispatch.release_job,
    GITHUB_SHA: unknownDispatch.expected_sha,
    EXPECTED_SHA: unknownDispatch.expected_sha,
    GITHUB_OUTPUT: unknownOutput,
  };
  await runRelease('prepare', unknownEnv);
  await build('保存回報全斷負例', initial.length);
  const unknownPrepared = Object.fromEntries(
    (await readFile(unknownOutput, 'utf8'))
      .trim()
      .split('\n')
      .map((line) => line.split('=')),
  );
  await assert.rejects(
    runRelease('save', {
      ...unknownEnv,
      GITHUB_OUTPUT: temp,
      WORK_ID: unknownPrepared.id,
      WORK_FINGERPRINT: unknownPrepared.fingerprint,
      PREVIOUS_SHA: unknownPrepared.savedSha,
    }),
  );
  const unreportedCommit = remoteHead();
  assert.notEqual(unreportedCommit, unknownBefore);
  assert.equal(git('rev-parse', 'HEAD'), unreportedCommit);
  const unknownChanged = git('diff', '--name-only', unknownBefore, unreportedCommit)
    .split('\n')
    .sort();
  assert.deepEqual(unknownChanged, files(alpha.id).sort());
  assert.equal(git('ls-files', ...files(alpha.id)), '');
  assert(
    !results.some((result) => result.jobId === unknownEnv.RELEASE_JOB && result.status === 'saved'),
  );
  const unknownRecord = plain(s.context.readRow_('Works', alpha.id));
  assert.equal(unknownRecord.job.status, 'processing');
  assert.equal(unknownRecord.job.savedSha, undefined);
  // 工作結尾也拿不到保存輸出，只能回報 failed、沒有 SHA。
  await runRelease('finish', { ...unknownEnv, RELEASE_RESULT: 'failure', PAGES_RESULT: 'skipped' });
  assert.equal(s.context.readRow_('Works', alpha.id).job.status, 'failed');
  admin('retry', ref(alpha.id));
  const blindRetry = dispatches.at(-1);
  const blindEnv = {
    ...unknownEnv,
    RELEASE_JOB: blindRetry.release_job,
    GITHUB_SHA: blindRetry.expected_sha,
    EXPECTED_SHA: blindRetry.expected_sha,
    GITHUB_OUTPUT: join(temp, 'blind-retry-output'),
  };
  await assert.rejects(runRelease('prepare', blindEnv));
  assert.equal(claims.at(-1).exists, true);
  assert.equal(claims.at(-1).savedSha, undefined);
  assert.equal(claims.at(-1).operation, 'unpublish');
  assert.equal(remoteHead(), unreportedCommit);
  assert.equal(git('rev-parse', 'HEAD'), unreportedCommit);
  assert.equal(git('status', '--porcelain'), '');
  await runRelease('finish', { ...blindEnv, RELEASE_RESULT: 'failure', PAGES_RESULT: 'skipped' });
  const unknownReadback = list().find((work) => work.id === alpha.id);
  assert.equal(unknownReadback.job.status, 'failed');
  assert.equal(unknownReadback.job.saved, false);
  assert(unknownReadback.published);
  const unknownPrivate = s.context.readRow_('Works', alpha.id).published;
  assert.equal(unknownPrivate.sha256, preserved.sha256);
  assert.equal(
    hash(Buffer.from(s.context.readWorkImage_(unknownPrivate).data, 'base64')),
    preserved.sha256,
  );
  assert.equal(pagesHead, unknownBefore);
  assert.equal(dispatches.length, timeline.length + 2);
  assert.deepEqual(plain(s.context.readRow_('Works', beta.id)), betaBefore);
  assert.equal(
    git('diff', base, unreportedCommit, '--', ...initial.flatMap((work) => files(work.id))),
    '',
  );
  const unreportedSave = {
    expectedLimitation: true,
    operation: 'unpublish',
    jobId: unknownEnv.RELEASE_JOB,
    retryJobId: blindEnv.RELEASE_JOB,
    approvedRevision: unknownRecord.revision - 1,
    dispatchSha: unknownBefore,
    actualGitCommit: unreportedCommit,
    allowedFiles: files(alpha.id),
    changed: unknownChanged,
    runnerSavedOutput: null,
    backendSavedSha: null,
    pages: { result: 'skipped', commitSha: pagesHead },
    reports: results.filter((result) =>
      [unknownEnv.RELEASE_JOB, blindEnv.RELEASE_JOB].includes(result.jobId),
    ),
    readback: unknownReadback,
    retryOutcome: 'prepare rejected: unpublish target already absent',
    diagnosis: 'Git 已下架；後端仍有 published，沒有 savedSha；停止盲目重試，先人工對帳。',
  };
  const evidence = {
    synthetic: true,
    externalDeployment: false,
    initialWorks: initial.length,
    portfolioWorks: portfolioCount,
    buildMode: fullBuild ? 'representative-astro' : 'fast-validation',
    base,
    interveningCommit,
    timeline,
    unreportedSave,
    assertions: {
      privateDraftPreserved: true,
      laterEditBlocked: true,
      otherWorksUnchanged: true,
      retryNoCommit: true,
      retryNewJobOldJobRejected: true,
      acknowledgmentIdempotent: true,
    },
  };
  if (privateOutput) {
    assert(isAbsolute(privateOutput));
    const rel = relative(root, resolve(privateOutput));
    assert(rel.startsWith('..') || isAbsolute(rel), '證據檔必須放在工作樹外');
    await mkdir(dirname(privateOutput), { recursive: true });
    await writeFile(privateOutput, JSON.stringify(evidence, null, 2) + '\n');
  }
  t.diagnostic(
    '完成 ' +
      timeline.length +
      ' 個流程工作及 2 個無保存回報負例工作；' +
      initial.length +
      ' 件來源、2 份合成草稿；外部服務皆為替身。',
  );
});

test('只剩 wave、rest、pizza：管理端實際拒絕下架最後一件一般作品', async () => {
  const s = createReleaseService();
  const rows = s.context.sheetRows_('Works');
  assert(rows.length > 0);
  // 合成縮減情境，只移除測試試算表列，不碰來源作品與其他工作樹。
  for (const { id } of rows.map(({ data }) => data)) {
    if (['wave', 'rest', 'pizza'].includes(id)) continue;
    const row = s.context.sheetRows_('Works').find(({ data }) => data.id === id);
    const table = s.tables.get('Works');
    const all = table.getRange(1, 1, table.getLastRow(), 2).getValues();
    table.deleteRow(all.findIndex((value) => value[0] === 'k:' + row.data.id) + 1);
  }
  // 固定負例使用合成列，不要求未來公開來源仍保留同名作品或肖像。
  for (const id of ['wave', 'rest', 'pizza']) {
    if (!s.context.readRow_('Works', id))
      s.context.writeRow_('Works', id, {
        id,
        revision: 1,
        published: { id, title: '合成作品', imageAlt: '合成圖片', order: 1 },
      });
  }
  const before = plain(s.context.sheetRows_('Works'));
  const jobs = plain(s.context.sheetRows_('PublishJobs'));
  s.context.UrlFetchApp = { fetch: () => assert.fail('拒絕應在圖片備份與派送前發生') };
  const pizza = s.context.readRow_('Works', 'pizza');
  const result = s.call('admin.works.unpublish', { id: 'pizza', revision: pizza.revision });
  assert.equal(result.ok, false);
  assert.match(result.error.message, /至少保留一件/);
  assert.deepEqual(plain(s.context.sheetRows_('Works')), before);
  assert.deepEqual(plain(s.context.sheetRows_('PublishJobs')), jobs);
  if (privateOutput) {
    const evidence = JSON.parse(await readFile(privateOutput, 'utf8'));
    evidence.lastWorkNegative = {
      ids: before.map(({ data }) => data.id).sort(),
      action: 'admin.works.unpublish',
      target: 'pizza',
      response: result,
      worksUnchanged: true,
      jobsUnchanged: true,
      externalCalls: 0,
    };
    await writeFile(privateOutput, JSON.stringify(evidence, null, 2) + '\n');
  }
});
