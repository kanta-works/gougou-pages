import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import vm from 'node:vm';
import { releaseRequest } from '../scripts/release.mjs';

const dir = new URL('../build/apps-script/', import.meta.url);
const source = readdirSync(dir)
  .filter((file) => file.endsWith('.gs'))
  .map((file) => readFileSync(new URL(file, dir), 'utf8'))
  .join('\n');
const program = new vm.Script(source);
const key = () => randomBytes(32).toString('hex');
const iterator = (items) => ({ hasNext: () => !!items.length, next: () => items.shift() });

// 用實際打包產物和記憶體內的 Google 服務驗證初始化及各層權限。沒有對外連線。
function sheet() {
  const rows = [];
  return {
    getLastRow: () => rows.length,
    deleteRow(r) {
      assert(Number.isInteger(r) && r > 1 && r <= rows.length);
      rows.splice(r - 1, 1);
    },
    getMaxRows: () => 1000,
    setFrozenRows: () => {},
    getRange(r, c, n = 1, m = 1) {
      return {
        getValues: () => rows.slice(r - 1, r - 1 + n).map((row) => row.slice(c - 1, c - 1 + m)),
        getValue: () => rows[r - 1][c - 1],
        setValues(values) {
          assert.equal(c, 1);
          values.forEach((row, i) => {
            rows[r - 1 + i] = row;
          });
        },
        createTextFinder(value) {
          const finder = {
            matchEntireCell: () => finder,
            matchCase: () => finder,
            useRegularExpression: () => finder,
            findNext() {
              const i = rows.findIndex((row) => row[0] === value);
              return i === -1 ? null : { getRow: () => i + 1 };
            },
          };
          return finder;
        },
      };
    },
  };
}
function service({ initialize = true } = {}) {
  const items = new Map(),
    tables = new Map(),
    triggers = [],
    cache = new Map();
  const props = {
    ADMIN_TELEGRAM_IDS: '111,222',
    SESSION_SECRET: key(),
    GITHUB_REPOSITORY: 'example/test-repo',
    GITHUB_APP_ID: '100',
    GITHUB_INSTALLATION_ID: '200',
    GITHUB_PRIVATE_KEY: 'mock-key',
    RELEASE_SECRET: key(),
  };
  const options = { getProperty: (k) => props[k] ?? null, setProperty: (k, v) => (props[k] = v) };
  function make(name, parent, blob) {
    const id = randomUUID();
    const item = {
      getId: () => id,
      getName: () => name,
      getMimeType: () => item.mimeType ?? blob?.getContentType(),
      moveTo: (to) => {
        item.parent = to;
      },
      parent,
      trashed: false,
      shared: false,
      isTrashed: () => !!item.trashed,
      setTrashed: (value) => (item.trashed = value),
      getSharingAccess: () => (item.shared ? 'ANYONE' : 'PRIVATE'),
      getEditors: () => [],
      getViewers: () => [],
      getParents: () => iterator(item.parent ? [item.parent] : []),
      getDateCreated: () => new Date(Date.now() - 172800000),
      getFiles: () => iterator([...items.values()].filter((f) => f.parent === item && !f.trashed)),
      createFile: (file) => make(file.name, item, file),
      getBlob: () => blob,
      getSize: () => blob.getBytes().length,
      createFolder: (n) => make(n, item),
      getSheetByName: (n) => tables.get(n),
      insertSheet: (n) => {
        const s = sheet();
        tables.set(n, s);
        return s;
      },
    };
    items.set(id, item);
    return item;
  }
  const driveRoot = make('我的雲端硬碟');
  const project = make('測試專案', driveRoot);
  const script = make('測試專用 Apps Script', project);
  props.PROJECT_FOLDER_ID = project.getId();
  const fallback = [];
  const context = {
    PropertiesService: { getScriptProperties: () => options },
    CacheService: {
      getScriptCache: () => ({ get: (k) => cache.get(k), remove: (k) => cache.delete(k) }),
    },
    ScriptApp: {
      getScriptId: () => script.getId(),
      getProjectTriggers: () => triggers,
      newTrigger: (name) => {
        const trigger = {
          getHandlerFunction: () => name,
          timeBased: () => trigger,
          everyDays: () => trigger,
          create: () => triggers.push(trigger),
        };
        return trigger;
      },
    },
    SpreadsheetApp: {
      create: (name) => {
        fallback.push('SpreadsheetApp.create');
        return make(name, driveRoot);
      },
      openById: (id) => items.get(id),
      flush: () => {},
    },
    Drive: {
      Files: {
        create({ name, mimeType, parents }) {
          assert.deepEqual(Array.from(parents), [props.ROOT_FOLDER_ID]);
          assert.equal(mimeType, 'application/vnd.google-apps.spreadsheet');
          const book = make(name, items.get(parents[0]));
          book.mimeType = mimeType;
          return { id: book.getId() };
        },
      },
    },
    DriveApp: {
      getRootFolder: () => driveRoot,
      Access: { PRIVATE: 'PRIVATE' },
      getFolderById: (id) => items.get(id),
      getFileById: (id) => items.get(id),
      createFolder: (name) => {
        fallback.push('DriveApp.createFolder');
        return make(name, driveRoot);
      },
    },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {} }) },
    Utilities: {
      getUuid: randomUUID,
      Charset: { UTF_8: 'utf8' },
      DigestAlgorithm: { SHA_256: 'sha256' },
      computeDigest: (algo, data) =>
        Array.from(
          createHash(algo)
            .update(typeof data === 'string' ? data : Buffer.from(data))
            .digest(),
        ),
      computeHmacSha256Signature: (value, secret) =>
        Array.from(createHmac('sha256', secret).update(value).digest()),
      base64EncodeWebSafe: (bytes) => Buffer.from(bytes).toString('base64url'),
      base64Encode: (bytes) => Buffer.from(bytes).toString('base64'),
      base64Decode: (data) => Array.from(Buffer.from(data, 'base64')),
      newBlob: (bytes, type, name) => ({ name, getBytes: () => bytes, getContentType: () => type }),
    },
  };
  program.runInNewContext(context);
  const token = key();
  cache.set(
    'session:' + context.digest_(token),
    JSON.stringify({ id: '111', expiresAt: Date.now() + 3600000 }),
  );
  const call = (action, payload = {}, credential = token) =>
    JSON.parse(context.callApi(JSON.stringify({ action, payload, token: credential })));
  let jobs = [];
  context.dispatchRelease_ = (id) => jobs.push(id);
  context.dispatchCommission_ = () => {};
  if (initialize) context.setupGougou_();
  return {
    context,
    items,
    tables,
    props,
    triggers,
    jobs,
    call,
    driveRoot,
    project,
    script,
    fallback,
  };
}
const image = {
  type: 'image/webp',
  data: readFileSync(new URL('../src/assets/works/wave.webp', import.meta.url)).toString('base64'),
};
const input = {
  id: 'test-new',
  title: '測試作品',
  imageAlt: '會揮手的小狗',
  order: 1,
  revision: 0,
  image,
};
const sha = '1'.repeat(40);

// 不依賴目前公開清單中的特定作品，模擬原始匯入時只有文字與順序的紀錄。
function seedLegacy(context) {
  const published = { id: 'legacy', title: '舊作品', imageAlt: '一隻小狗', order: 8 };
  const ref = { id: published.id, revision: 1 };
  context.writeRow_('Works', ref.id, { ...ref, published });
  return ref;
}

// 以工作桌的操作與發布程式的簽章跑完一次工作。請求只交給記憶體內的 Apps Script。
async function deploy({ call, context, props, jobs }, operation, ref) {
  const start = call('admin.works.' + operation, ref);
  assert.equal(start.ok, true, start.error?.message);
  const env = {
    GITHUB_REPOSITORY: props.GITHUB_REPOSITORY,
    RELEASE_SECRET: props.RELEASE_SECRET,
    RELEASE_JOB: jobs.at(-1),
    PUBLIC_GAS_URL: 'https://script.google.com/macros/s/test/exec',
  };
  const send = (action, payload) =>
    releaseRequest(env, action, payload, async (_, { body }) =>
      Response.json(JSON.parse(context.callApi(body))),
    );
  const job = await send('release.claim');
  assert.equal(job.operation, operation);
  assert.equal(job.id, ref.id);
  assert.equal((await send('release.check')).id, ref.id);
  const commit = randomBytes(20).toString('hex');
  await send('release.result', { status: 'saved', sha: commit });
  await send('release.result', { status: 'deployed', sha: commit });
  return job;
}

test('初始化可重跑，不清除開關與草稿。資料夾被分享或搬動即拒用', () => {
  const { call, context, items, triggers, props } = service();
  assert.equal(call('commission.status').data.open, false);
  assert(call('admin.commission.set', { open: true, revision: 0 }).ok);
  assert(call('admin.works.save', input).ok);
  const count = items.size;
  context.setupGougou_();
  assert.equal(items.size, count);
  assert.equal(triggers.length, 1);
  assert.equal(call('commission.status').data.open, true);
  assert.equal(context.readRow_('Works', input.id).draft.title, input.title);
  items.get(props.WORKS_FOLDER_ID).shared = true;
  assert.throws(() => context.privateFolder_('works'));
  items.get(props.REQUESTS_FOLDER_ID).moveTo(items.get(props.WORKS_FOLDER_ID));
  assert.throws(() => context.privateFolder_('requests'));
});
test('公開 API 不讀取訂單、私稿和管理設定，拒絕偽造身分與直接發行', () => {
  const { call, context, props } = service();
  assert.deepEqual(call('commission.status', {}, '').data, { open: false, revision: 0 });
  for (const action of [
    'admin.requests.list',
    'admin.requests.delete',
    'admin.works.list',
    'admin.works.image',
    'admin.works.save',
    'admin.commission.set',
    'setupGougou_',
  ]) {
    assert.equal(call(action, { id: '111' }, '').error.code, 'AUTH');
  }
  assert.equal(call('release.claim', { jobId: key() }).error.code, 'FORBIDDEN');
  assert.equal(JSON.parse(context.callApi('not json')).ok, false);
  props.ADMIN_TELEGRAM_IDS = '222';
  assert.equal(call('admin.works.list').error.code, 'FORBIDDEN');
  props.ADMIN_TELEGRAM_IDS = '111,222';
  assert.equal(call('admin.works.list').error.code, 'AUTH');
});
test('委託開關僅允許管理員修改，試算表寫入並解鎖後才派送網站部署', () => {
  const { call, context, jobs, props } = service();
  const events = [];
  context.SpreadsheetApp.flush = () => events.push('flush');
  context.LockService.getScriptLock = () => ({
    tryLock: () => true,
    releaseLock: () => events.push('unlock'),
  });
  const deployments = [];
  context.dispatchCommission_ = () => {
    events.push('dispatch');
    deployments.push(call('commission.status', {}, '').data);
  };
  const action = 'admin.commission.set';
  const change = { open: true, revision: 0 };
  assert.equal(call(action, change, '').error.code, 'AUTH');
  assert.equal(call(action, { ...change, ref: 'other' }).error.code, 'VALIDATION');
  assert.deepEqual(call('commission.status', {}, '').data, { open: false, revision: 0 });
  assert.deepEqual(events, []);
  const opened = { open: true, revision: 1 };
  assert.deepEqual(call(action, change).data, { ...opened, deployment: 'queued' });
  assert.deepEqual(events, ['flush', 'unlock', 'dispatch']);
  assert.equal(call(action, change).error.code, 'CONFLICT');
  props.ADMIN_TELEGRAM_IDS = '222';
  assert.equal(call(action, opened).error.code, 'FORBIDDEN');
  assert.deepEqual(call('commission.status', {}, '').data, opened);
  assert.deepEqual(deployments, [opened]);
  assert.deepEqual(jobs, []);
  assert.equal(context.sheetRows_('PublishJobs').length, 0);
});

test('作品圖片私有，發布需核准版本，先保存再上線，過期版本和重複回覆不覆蓋', () => {
  const { call, context, jobs, items } = service();
  const draft = call('admin.works.save', input).data;
  const ref = { id: input.id, revision: draft.revision };
  const media = context.readRow_('Works', input.id).draft.fileId;
  assert.equal(draft.published, undefined);
  assert(!JSON.stringify(call('admin.works.list')).includes(media));
  assert.deepEqual(call('admin.works.image', ref).data, image);
  assert.equal(call('admin.works.save', input).error.code, 'CONFLICT');
  assert.equal(call('admin.works.publish', ref).data.job.status, 'queued');
  const [id] = jobs;
  const approved = context.claimRelease_(id);
  assert.equal(approved.exists, false);
  assert.equal(approved.fileId, media);
  context.cleanupWorks_();
  assert(!items.get(media).trashed);
  assert.throws(() => context.finishRelease_(id, { status: 'deployed', sha }));
  context.finishRelease_(id, { status: 'saved', sha });
  assert.throws(() => context.finishRelease_(id, { status: 'deployed', sha: '2'.repeat(40) }));
  context.finishRelease_(id, { status: 'deployed', sha });
  context.finishRelease_(id, { status: 'deployed', sha });
  const published = context.readRow_('Works', input.id);
  assert.equal(published.published.title, input.title);
  assert(!published.draft);
  const orphan = context.privateFolder_('works').createFile({ name: 'art-' + key() });
  context.cleanupWorks_();
  assert(orphan.trashed);
  assert(!items.get(media).trashed);
  assert(!JSON.stringify(call('admin.works.list')).includes(media));
  assert.throws(() => context.finishRelease_(id, { status: 'failed' }));
});
test('部署失敗後只允許重跑已保存版本，發布成功後可再下架。封面不能換圖或下架', () => {
  const { call, context, jobs } = service();
  const wave = { id: 'wave', revision: 1 };
  assert.equal(call('admin.works.unpublish', wave).ok, false);
  assert.equal(call('admin.works.save', { ...input, ...wave }).ok, false);
  const saved = call('admin.works.save', input).data;
  const ref = () => ({ id: input.id, revision: context.readRow_('Works', input.id).revision });
  assert.equal(saved.revision, 1);
  call('admin.works.publish', ref());
  const [id] = jobs;
  context.claimRelease_(id);
  context.finishRelease_(id, { status: 'saved', sha });
  context.finishRelease_(id, { status: 'failed' });
  assert.equal(call('admin.works.save', { ...input, ...ref() }).error.code, 'BUSY');
  assert(call('admin.works.retry', ref()).ok);
  const retry = jobs[1];
  assert.equal(context.claimRelease_(retry).savedSha, sha);
  assert.throws(() => context.claimRelease_(id));
  context.finishRelease_(retry, { status: 'saved', sha });
  context.finishRelease_(retry, { status: 'deployed', sha });
  assert(call('admin.works.unpublish', ref()).ok);
  const removal = jobs[2];
  assert.equal(context.claimRelease_(removal).operation, 'unpublish');
  context.finishRelease_(removal, { status: 'saved', sha });
  context.finishRelease_(removal, { status: 'deployed', sha });
  assert(!context.readRow_('Works', input.id).published);
  assert.deepEqual(call('admin.works.image', ref()).data, image);
  assert(call('admin.works.publish', ref()).ok);
});

test('只改文字不重傳圖片，下架後讀回原圖，不再選圖就能儲存並發布', async () => {
  const state = service();
  const { call, context, items } = state;
  const row = () => context.readRow_('Works', input.id);
  const ref = () => ({ id: input.id, revision: row().revision });
  assert(call('admin.works.save', input).ok);
  const fileId = row().draft.fileId;
  const first = await deploy(state, 'publish', ref());
  assert.equal(first.image.data, image.data);

  const edit = { ...input, title: '新標題', image: undefined };
  assert(call('admin.works.save', { ...edit, ...ref() }).ok);
  const changed = await deploy(state, 'publish', ref());
  assert.equal(changed.image, undefined);
  context.cleanupWorks_();
  assert(!items.get(fileId).trashed);

  const removal = await deploy(state, 'unpublish', ref());
  assert.equal(removal.title, edit.title);
  assert.equal(removal.image, undefined);
  assert(!JSON.stringify(removal).includes(fileId));
  context.cleanupWorks_();
  assert.equal(row().draft.title, edit.title);
  assert.deepEqual(call('admin.works.image', ref()).data, image);
  const saved = call('admin.works.save', { ...edit, ...ref() });
  assert.equal(saved.data.draft.hasImage, true);
  const again = await deploy(state, 'publish', ref());
  assert.equal(again.exists, false);
  assert.deepEqual(again.image, first.image);
  assert.equal(row().published.title, edit.title);
  assert(!row().draft);
});

test('下架時保留未公開的文字與替換圖片，發布程式只收到公開版本', async () => {
  const replacement = {
    type: 'image/png',
    data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  };
  for (const newImage of [undefined, replacement]) {
    const state = service();
    const { call, context } = state;
    const row = () => context.readRow_('Works', input.id);
    const ref = () => ({ id: input.id, revision: row().revision });
    assert(call('admin.works.save', input).ok);
    await deploy(state, 'publish', ref());
    const draft = { ...input, ...ref(), title: '未公開的標題', order: 3, image: newImage };
    assert(call('admin.works.save', draft).ok);
    context.cleanupWorks_();
    const removal = await deploy(state, 'unpublish', ref());
    assert.equal(removal.title, input.title);
    assert.equal(removal.order, input.order);
    assert.equal(removal.image, undefined);
    context.cleanupWorks_();
    assert.equal(row().draft.title, draft.title);
    assert.equal(row().draft.order, draft.order);
    assert.deepEqual(call('admin.works.image', ref()).data, newImage ?? image);
  }
});

test('舊作品沒有私人原圖時，先備份公開展示圖才能下架，備份失敗不改動作品', async () => {
  const state = service();
  const { call, context, jobs } = state;
  const ref = seedLegacy(context);
  const row = () => context.readRow_('Works', ref.id);
  const before = row();
  const downloads = [];
  context.fetchPublishedImage_ = (id, version) => {
    downloads.push({ id, version });
    if (downloads.length === 1) throw new Error('模擬備份失敗');
    return image;
  };
  assert.equal(call('admin.works.unpublish', ref).ok, false);
  assert.deepEqual(downloads, [{ id: ref.id, version: 'main' }]);
  assert.deepEqual(row(), before);
  assert.equal(jobs.length, 0);
  assert.equal(context.sheetRows_('PublishJobs').length, 0);

  const removal = await deploy(state, 'unpublish', ref);
  assert.equal(downloads.length, 2);
  assert.deepEqual(downloads[1], downloads[0]);
  assert.equal(removal.image, undefined);
  context.cleanupWorks_();
  const draft = { id: ref.id, revision: row().revision };
  assert.deepEqual(call('admin.works.image', draft).data, image);
  const repost = await deploy(state, 'publish', draft);
  assert.equal(repost.image.data, image.data);
  assert.equal(downloads.length, 2);
});

test('舊作品已有換圖草稿時，下架不必再下載公開圖', async () => {
  const state = service();
  const { call, context } = state;
  const ref = seedLegacy(context);
  const saved = call('admin.works.save', { ...input, ...ref });
  assert.equal(saved.ok, true);
  let downloads = 0;
  context.fetchPublishedImage_ = () => {
    downloads++;
    throw new Error('不應下載公開圖');
  };
  const removal = await deploy(state, 'unpublish', { id: ref.id, revision: saved.data.revision });
  assert.equal(downloads, 0);
  assert.equal(removal.image, undefined);
  const { revision, draft } = context.readRow_('Works', ref.id);
  assert.equal(draft.title, input.title);
  assert.deepEqual(call('admin.works.image', { id: ref.id, revision }).data, image);
});

test('缺少發布設定時仍可儲存草稿，發布和下架都不建立失敗的工作', () => {
  const { call, context, jobs, props } = service();
  delete props.GITHUB_APP_ID;
  const saved = call('admin.works.save', input);
  assert.equal(saved.ok, true);
  const published = seedLegacy(context);
  context.fetchPublishedImage_ = () => image;
  for (const [action, ref] of [
    ['publish', { id: input.id, revision: saved.data.revision }],
    ['unpublish', published],
  ]) {
    const before = context.readRow_('Works', ref.id);
    assert.equal(call('admin.works.' + action, ref).error.code, 'CONFIG');
    assert.deepEqual(context.readRow_('Works', ref.id), before);
    const item = call('admin.works.list').data.works.find((work) => work.id === ref.id);
    assert.equal(item.job, undefined);
  }
  assert.equal(context.sheetRows_('PublishJobs').length, 0);
  assert.equal(jobs.length, 0);
});

test('發布前撤權或派送失敗，沒有公開新草稿，失敗原因不含原始例外', () => {
  const { call, context, jobs, props } = service();
  call('admin.works.save', input);
  context.dispatchRelease_ = () => {
    throw new Error('secret backend info');
  };
  const failed = call('admin.works.publish', { id: input.id, revision: 1 });
  assert(!JSON.stringify(failed).includes('secret'));
  const row = context.readRow_('Works', input.id);
  assert.equal(row.job.status, 'failed');
  const failure = context.readRow_('PublishJobs', row.job.jobId);
  assert.equal(failure.status, 'failed');
  assert(!JSON.stringify([row.job, failure]).includes('secret backend info'));
  assert(row.draft && !row.published);
  context.dispatchRelease_ = (id) => jobs.push(id);
  assert(call('admin.works.retry', { id: input.id, revision: row.revision }).ok);
  props.ADMIN_TELEGRAM_IDS = '222';
  assert.throws(() => context.claimRelease_(jobs[0]));
});

test('專案目錄缺失、指定個人根目錄、指令碼未放入或有分享時，不建立任何資源', () => {
  for (const change of [
    ({ props }) => delete props.PROJECT_FOLDER_ID,
    ({ props }) => (props.PROJECT_FOLDER_ID = '   '),
    ({ props, script, driveRoot }) => {
      props.PROJECT_FOLDER_ID = driveRoot.getId();
      script.moveTo(driveRoot);
    },
    ({ script, driveRoot }) => script.moveTo(driveRoot),
    ({ script }) => (script.shared = true),
    ({ project }) => (project.shared = true),
    ({ project }) => (project.getViewers = () => ['viewer']),
    ({ project }) => (project.getEditors = () => ['editor']),
    ({ project }) => (project.trashed = true),
  ]) {
    const state = service({ initialize: false });
    const { context, props, items, triggers, fallback } = state;
    change(state);
    const count = items.size;
    assert.throws(() => context.setupGougou_(), { gougouCode: 'CONFIG' });
    assert.equal(items.size, count);
    assert(!props.ROOT_FOLDER_ID);
    assert.equal(triggers.length, 0);
    assert.deepEqual(fallback, []);
  }
});

test('試算表直接建立在專案私人目錄，不更動同名資料夾或使用者已有的檔案', () => {
  const manifest = JSON.parse(readFileSync(new URL('appsscript.json', dir), 'utf8'));
  assert(
    manifest.dependencies.enabledAdvancedServices.some(
      (s) => s.userSymbol === 'Drive' && s.serviceId === 'drive' && s.version === 'v3',
    ),
  );
  const { project, script, context, items, props, fallback, triggers } = service({
    initialize: false,
  });
  const unrelated = project.createFolder('gougou-pages 私人資料');
  const existing = unrelated.createFile({ name: 'gougou-pages 管理資料' });
  const count = items.size;
  context.setupGougou_();
  context.setupGougou_();
  assert.equal(items.size, count + 4);
  const root = items.get(props.ROOT_FOLDER_ID);
  assert.equal(root.parent, project);
  assert.notEqual(root, unrelated);
  assert.equal(script.parent, project);
  for (const key of ['WORKS_FOLDER_ID', 'REQUESTS_FOLDER_ID', 'DATABASE_ID']) {
    assert.equal(items.get(props[key]).parent, root);
  }
  assert.equal(existing.parent, unrelated);
  assert(!existing.trashed);
  assert.equal(triggers.length, 1);
  assert.deepEqual(fallback, []);
});

test('既有資源移出或遭分享時，重跑初始化與跨請求讀取均停止，不擅自搬回或另建', () => {
  for (const key of ['ROOT_FOLDER_ID', 'WORKS_FOLDER_ID', 'REQUESTS_FOLDER_ID', 'DATABASE_ID']) {
    for (const moved of [true, false]) {
      const { context, driveRoot, items, props, fallback, call } = service();
      const old = items.get(props[key]);
      if (moved) old.moveTo(driveRoot);
      else old.shared = true;
      const count = items.size;
      // 新一次 Apps Script 請求沒有上次執行的全域試算表快取。
      vm.runInContext('activeBook_ = undefined;', context);
      if (key === 'WORKS_FOLDER_ID' || key === 'REQUESTS_FOLDER_ID') {
        const kind = key === 'WORKS_FOLDER_ID' ? 'works' : 'requests';
        assert.throws(() => context.privateFolder_(kind), { gougouCode: 'CONFIG' });
      } else {
        assert.equal(call('commission.status', {}, '').error.code, 'CONFIG');
      }
      assert.throws(() => context.setupGougou_(), { gougouCode: 'CONFIG' });
      assert.equal(items.size, count);
      assert.equal(props[key], old.getId());
      if (moved) assert.equal(old.parent, driveRoot);
      assert(!old.trashed);
      assert.deepEqual(fallback, []);
    }
  }
});

test('建立試算表中斷可重試。遺失私人目錄設定時不重建或改指其他目錄', () => {
  const { context, props, items, triggers, fallback } = service({
    initialize: false,
  });
  const create = context.Drive.Files.create;
  context.Drive.Files.create = () => {
    throw new Error('服務中斷');
  };
  assert.throws(() => context.setupGougou_(), /服務中斷/);
  assert(!props.DATABASE_ID);
  assert.equal(triggers.length, 0);
  const count = items.size;
  context.Drive.Files.create = create;
  context.setupGougou_();
  assert.equal(items.size, count + 1);
  assert.equal(triggers.length, 1);
  delete props.ROOT_FOLDER_ID;
  assert.throws(() => context.setupGougou_(), { gougouCode: 'CONFIG' });
  assert(!props.ROOT_FOLDER_ID);
  assert.equal(items.size, count + 1);
  assert.deepEqual(fallback, []);
});

test('舊圖備份只接受固定來源的有效 WebP，拒絕重新導向或非圖片內容', async () => {
  const state = service();
  const { context, call, jobs } = state;
  const ref = seedLegacy(context);
  let status = 302;
  let bytes = Buffer.from('not an image');
  context.UrlFetchApp = {
    fetch(url, options) {
      assert.equal(
        url,
        'https://raw.githubusercontent.com/example/test-repo/main/src/assets/works/legacy.webp',
      );
      assert.equal(options.followRedirects, false);
      assert.equal(options.headers, undefined);
      return { getResponseCode: () => status, getContent: () => [...bytes] };
    },
  };
  assert.equal(call('admin.works.unpublish', ref).error.code, 'GITHUB');
  status = 200;
  assert.equal(call('admin.works.unpublish', ref).error.code, 'VALIDATION');
  assert.equal(jobs.length, 0);
  bytes = Buffer.from(image.data, 'base64');
  await deploy(state, 'unpublish', ref);
  const item = context.readRow_('Works', ref.id);
  assert.deepEqual(call('admin.works.image', { id: ref.id, revision: item.revision }).data, image);
});

test('私圖遭變更時拒絕下架，不把錯圖留在草稿', async () => {
  const state = service();
  const { call, context, jobs, items } = state;
  const saved = call('admin.works.save', input).data;
  const fileId = context.readRow_('Works', input.id).draft.fileId;
  await deploy(state, 'publish', { id: input.id, revision: saved.revision });
  const before = context.readRow_('Works', input.id);
  items.get(fileId).getBlob = () => ({ getBytes: () => [1, 2, 3] });
  assert.equal(
    call('admin.works.unpublish', { id: input.id, revision: before.revision }).error.code,
    'CONFLICT',
  );
  assert.deepEqual(context.readRow_('Works', input.id), before);
  assert.equal(jobs.length, 1);
});

test('實際資料表按編號刪除中間列，位移後仍能刪對下一筆，保留表頭與其他附件', () => {
  const { context, tables, items, props, call } = service();
  assert(call('admin.commission.set', { open: true, revision: 0 }).ok);
  const entries = Array.from({ length: 3 }, (_, i) => {
    const payload = {
      requestId: randomUUID(),
      consent: true,
      name: '測試' + i,
      contact: 'local-' + i + '@example.invalid',
      details: '請核對附件',
      image,
    };
    const { receipt } = call('requests.submit', payload, '').data;
    const file = items.get(context.readRow_('Requests', receipt).image.id);
    return { payload, file, ref: { receipt, revision: 1 } };
  });
  const sheet = tables.get('Requests');
  assert.equal(sheet.getLastRow(), 4);
  const [first, second, third] = entries;
  for (const entry of [second, third, first]) {
    const count = sheet.getLastRow();
    assert.deepEqual(call('admin.requests.delete', entry.ref).data, {
      deleted: true,
      attachmentTrashed: true,
    });
    assert(entry.file.trashed);
    assert.equal(sheet.getLastRow(), count - 1);
    assert.equal(sheet.getRange(1, 1).getValue(), 'key');
    assert.equal(context.readRow_('Requests', entry.ref.receipt), null);
    assert.equal(call('requests.submit', entry.payload, '').error.code, 'CONFLICT');
    assert.equal(call('admin.requests.delete', entry.ref).error.code, 'NOT_FOUND');
    assert.equal(call('admin.requests.list').data.requests.length, count - 2);
    if (entry !== first) {
      assert.equal(first.file.trashed, false);
      assert.deepEqual(call('admin.requests.get', first.ref).data.image, image);
    }
  }
  assert.equal(call('commission.status').data.open, true);
  assert.equal(items.get(props.REQUESTS_FOLDER_ID).trashed, false);
  assert.equal(sheet.getLastRow(), 1);
});

// 從完整來源初始化後才縮減測試清單，不以只有兩張圖的假來源掩蓋封面／肖像差異。
function portfolioService(ids) {
  const state = service();
  const { context, tables } = state;
  const originals = context.sheetRows_('Works');
  assert(originals.length > 0);
  for (const { key } of originals) {
    if (!ids.includes(key)) {
      const sheet = tables.get('Works');
      sheet.deleteRow(context.rowPosition_(sheet, key));
    }
  }
  // 已發布作品未來可能增減；情境所需但不在來源的 ID 使用合成公開紀錄補齊。
  for (const id of ids) {
    if (!context.readRow_('Works', id))
      context.writeRow_('Works', id, {
        id,
        revision: 1,
        published: { id, title: '測試作品', imageAlt: '測試圖片', order: 1 },
      });
  }
  context.fetchPublishedImage_ = () => image;
  return state;
}

function releaseState({ context, jobs, items }) {
  return JSON.stringify({
    works: context.sheetRows_('Works'),
    jobs: context.sheetRows_('PublishJobs'),
    dispatched: jobs,
    files: [...items.keys()],
  });
}

function unchangedRejection(state, action, ref, code = 'VALIDATION') {
  const before = releaseState(state);
  const write = state.context.writeRow_;
  const writes = [];
  state.context.writeRow_ = (...args) => {
    writes.push(args);
    return write(...args);
  };
  try {
    const result = state.call('admin.works.' + action, ref);
    assert.equal(result.ok, false);
    assert.equal(result.error.code, code);
    assert.deepEqual(writes, []);
    assert.equal(releaseState(state), before);
    return result;
  } finally {
    state.context.writeRow_ = write;
  }
}

function refFor(state, id = 'pizza') {
  return { id, revision: state.context.readRow_('Works', id).revision };
}

test('最後一件作品不能靠封面、肖像或未發布草稿下架，入口拒絕且完全不寫入或派送', () => {
  for (const ids of [
    ['wave', 'rest', 'pizza'],
    ['wave', 'pizza'],
  ]) {
    for (const draftOnly of [false, true]) {
      const state = portfolioService(ids);
      if (draftOnly) {
        assert(state.call('admin.works.save', { ...input, id: 'glasses' }).ok);
      }
      const result = unchangedRejection(state, 'unpublish', refFor(state));
      assert.match(result.error.message, /不含封面與作者肖像/);
      assert.equal(state.context.sheetRows_('PublishJobs').length, 0);
      assert.equal(state.jobs.length, 0);
    }
  }
});

test('多一件 glasses 時只派送一次，下架 pizza 後保留 glasses 和原封面規則', async () => {
  for (const ids of [
    ['wave', 'rest', 'pizza', 'glasses'],
    ['wave', 'pizza', 'glasses'],
  ]) {
    const state = portfolioService(ids);
    const glasses = state.context.readRow_('Works', 'glasses');
    unchangedRejection(state, 'unpublish', refFor(state, 'wave'));
    unchangedRejection(state, 'save', { ...input, ...refFor(state, 'wave') });
    const ref = refFor(state);
    await deploy(state, 'unpublish', ref);
    assert.equal(state.jobs.length, 1);
    assert.equal(state.context.sheetRows_('PublishJobs').length, 1);
    assert.equal(state.context.readRow_('Works', 'pizza').published, undefined);
    assert.deepEqual(state.context.readRow_('Works', 'glasses'), glasses);
    unchangedRejection(state, 'unpublish', ref, 'CONFLICT');
    unchangedRejection(state, 'unpublish', refFor(state, 'glasses'));
  }
});

test('肖像不占作品格名額，保留一件一般作品時可下架肖像', async () => {
  const state = portfolioService(['wave', 'rest', 'pizza']);
  await deploy(state, 'unpublish', refFor(state, 'rest'));
  assert(state.context.readRow_('Works', 'pizza').published);
  assert.equal(state.jobs.length, 1);
});

test('完整來源初始化全部公開作品，封面與肖像定義和作品集一致', () => {
  const state = service();
  const { context } = state;
  const site = readFileSync(new URL('../src/data/site.ts', import.meta.url), 'utf8');
  assert.match(site, /cover: 'wave'/);
  assert.match(site, /portrait: 'rest'/);
  const originals = vm.runInContext('ORIGINAL_WORKS_', context);
  assert.equal(context.sheetRows_('Works').length, originals.length);
  for (const work of originals) {
    const row = context.readRow_('Works', work.id);
    assert.deepEqual(row.published, work);
    assert.equal(context.remainingPortfolioWork_(row, ''), !['wave', 'rest'].includes(work.id));
  }
});

function setJob(state, id, job) {
  const row = state.context.readRow_('Works', id);
  row.job = {
    jobId: key(),
    operation: 'unpublish',
    status: 'failed',
    actor: '111',
    until: Date.now() - 1000,
    updatedAt: new Date().toISOString(),
    ...job,
  };
  state.context.writeRow_('Works', id, row);
  state.context.writeRow_('PublishJobs', row.job.jobId, { id, ...row.job });
  return row;
}

test('過時的公開版不充當保底：已保存、逾時與結果不明的下架仍須排除', () => {
  for (const job of [
    { status: 'queued', until: Date.now() + 60000 },
    { status: 'processing' },
    { status: 'saved', savedSha: sha },
    { status: 'failed', savedSha: sha },
    { status: 'failed' },
  ]) {
    const state = portfolioService(['wave', 'rest', 'pizza', 'glasses']);
    setJob(state, 'glasses', job);
    unchangedRejection(state, 'unpublish', refFor(state));
  }
});

test('尚未領取的派送失敗、既有作品的發布失敗不誤扣公開作品', async () => {
  for (const job of [
    { status: 'failed', failureStage: 'dispatch' },
    { status: 'queued' },
    { operation: 'publish', status: 'failed' },
    { operation: 'publish', status: 'deployed', savedSha: sha },
  ]) {
    const state = portfolioService(['wave', 'pizza', 'glasses']);
    const row = setJob(state, 'glasses', job);
    // 此案例代表服務已記下「整段下架尚未領取」，不是未知的舊 queued。
    row.unpublishUncertain = false;
    state.context.writeRow_('Works', 'glasses', row);
    assert.throws(() => state.context.claimRelease_(row.job.jobId), { gougouCode: 'FORBIDDEN' });
    await deploy(state, 'unpublish', refFor(state));
    assert.equal(state.jobs.length, 1);
  }
});

test('未保存的下架重試採最新數量，拒絕時保留原工作；有保底作品時只派送一次', () => {
  for (const allowed of [false, true]) {
    const state = portfolioService(['wave', 'rest', 'pizza', ...(allowed ? ['glasses'] : [])]);
    setJob(state, 'pizza', {});
    if (!allowed) unchangedRejection(state, 'retry', refFor(state));
    else {
      assert(state.call('admin.works.retry', refFor(state)).ok);
      assert.equal(state.jobs.length, 1);
      assert.equal(state.context.claimRelease_(state.jobs[0]).operation, 'unpublish');
    }
  }
});

test('已保存下架的重試只重跑部署，不因目前清單再次扣除或拒絕復原', () => {
  const state = portfolioService(['wave', 'rest', 'pizza']);
  setJob(state, 'pizza', { savedSha: sha });
  const result = state.call('admin.works.retry', refFor(state));
  assert.equal(result.ok, true, result.error?.message);
  assert.equal(state.jobs.length, 1);
  const jobId = state.jobs[0];
  assert.equal(state.context.claimRelease_(jobId).savedSha, sha);
  state.context.finishRelease_(jobId, { status: 'saved', sha });
  state.context.finishRelease_(jobId, { status: 'deployed', sha });
  assert.equal(state.context.readRow_('Works', 'pizza').published, undefined);
});

test('兩筆交錯下架會在鎖內重查：另一件進行中則拒絕，已完成也不能刪掉最後一件', () => {
  for (const completed of [false, true]) {
    const state = portfolioService(['wave', 'rest', 'pizza', 'glasses']);
    const { context, call, jobs } = state;
    const row = context.readRow_('Works', 'pizza');
    Object.assign(row.published, context.storeWorkImage_(image));
    context.writeRow_('Works', 'pizza', row);
    const readImage = context.readWorkImage_;
    let before;
    context.readWorkImage_ = (media) => {
      context.readWorkImage_ = readImage;
      assert(call('admin.works.unpublish', refFor(state, 'glasses')).ok);
      if (completed) {
        context.claimRelease_(jobs[0]);
        context.finishRelease_(jobs[0], { status: 'saved', sha });
        context.finishRelease_(jobs[0], { status: 'deployed', sha });
      }
      before = releaseState(state);
      return readImage(media);
    };
    const result = call('admin.works.unpublish', refFor(state));
    assert.equal(result.error.code, completed ? 'VALIDATION' : 'BUSY');
    assert.equal(releaseState(state), before);
    assert.equal(jobs.length, 1);
    assert.equal(context.sheetRows_('PublishJobs').length, 1);
  }
});

test('同件交錯請求以版本拒絕舊請求，只派送一次', () => {
  const state = portfolioService(['wave', 'pizza', 'glasses']);
  const { context, call, jobs } = state;
  const row = context.readRow_('Works', 'pizza');
  Object.assign(row.published, context.storeWorkImage_(image));
  context.writeRow_('Works', 'pizza', row);
  const ref = refFor(state);
  const readImage = context.readWorkImage_;
  let before;
  context.readWorkImage_ = (media) => {
    context.readWorkImage_ = readImage;
    assert(call('admin.works.unpublish', ref).ok);
    before = releaseState(state);
    return readImage(media);
  };
  assert.equal(call('admin.works.unpublish', ref).error.code, 'CONFLICT');
  assert.equal(releaseState(state), before);
  assert.equal(jobs.length, 1);
});

test('排程後與建置後的過時數量都在實際 release 入口拒絕，保留工作狀態', async () => {
  for (const action of ['release.claim', 'release.check']) {
    const state = portfolioService(['wave', 'rest', 'pizza', 'glasses']);
    const { context, call, jobs, props } = state;
    assert(call('admin.works.unpublish', refFor(state)).ok);
    if (action === 'release.check') context.claimRelease_(jobs[0]);
    const other = context.readRow_('Works', 'glasses');
    other.draft = other.published;
    delete other.published;
    context.writeRow_('Works', 'glasses', other);
    const before = releaseState(state);
    const writes = [];
    const write = context.writeRow_;
    context.writeRow_ = (...args) => {
      writes.push(args);
      return write(...args);
    };
    const responses = [];
    await assert.rejects(
      releaseRequest(
        {
          GITHUB_REPOSITORY: props.GITHUB_REPOSITORY,
          RELEASE_SECRET: props.RELEASE_SECRET,
          RELEASE_JOB: jobs[0],
          PUBLIC_GAS_URL: 'https://script.google.com/macros/s/test/exec',
        },
        action,
        {},
        async (_, { body }) => {
          const response = JSON.parse(context.callApi(body));
          responses.push(response);
          return Response.json(response);
        },
      ),
      /無法確認發布服務/,
    );
    assert(responses.length > 0);
    for (const response of responses) {
      assert.equal(response.error.code, 'VALIDATION');
      assert.match(response.error.message, /至少保留一件/);
    }
    assert.deepEqual(writes, []);
    assert.equal(releaseState(state), before);
    assert.equal(jobs.length, 1);
  }
});

// 使用真實簽章請求及 API 路由；錯誤回應也留下供行為斷言，不連線遠端服務。
async function releaseApi(state, action, jobId, payload = {}) {
  let response;
  try {
    await releaseRequest(
      {
        GITHUB_REPOSITORY: state.props.GITHUB_REPOSITORY,
        RELEASE_SECRET: state.props.RELEASE_SECRET,
        RELEASE_JOB: jobId,
        PUBLIC_GAS_URL: 'https://script.google.com/macros/s/test/exec',
      },
      'release.' + action,
      payload,
      async (_, { body }) => {
        response = JSON.parse(state.context.callApi(body));
        return Response.json(response);
      },
    );
  } catch (error) {
    assert.equal(response?.ok, false, error.message);
  }
  return response;
}

function expireJob(state, id) {
  const row = state.context.readRow_('Works', id);
  row.job.until = Date.now() - 1000;
  state.context.writeRow_('Works', id, row);
}

test('領取歷程 A：首次 queued 在 claim 前回報 failed，另一件可下架並只派送一次', async () => {
  const state = portfolioService(['wave', 'rest', 'pizza', 'glasses']);
  assert(state.call('admin.works.unpublish', refFor(state)).ok);
  const first = state.jobs[0];
  assert((await releaseApi(state, 'result', first, { status: 'failed' })).ok);
  const pizza = state.context.readRow_('Works', 'pizza');
  assert.equal(pizza.job.savedSha, undefined);
  const count = state.jobs.length;
  await deploy(state, 'unpublish', refFor(state, 'glasses'));
  assert.equal(state.jobs.length, count + 1);
  assert.deepEqual(state.context.readRow_('Works', 'pizza'), pizza);
  assert.equal((await releaseApi(state, 'claim', first)).error.code, 'FORBIDDEN');
});

for (const mode of ['dispatch-failed', 'queued-expired', 'failed-before-claim']) {
  test('領取歷程 B：前次已領取的重試不能因 ' + mode + ' 恢復保底資格', async () => {
    const state = portfolioService(['wave', 'rest', 'pizza', 'glasses']);
    assert(state.call('admin.works.unpublish', refFor(state)).ok);
    const first = state.jobs[0];
    assert((await releaseApi(state, 'claim', first)).ok);
    assert((await releaseApi(state, 'result', first, { status: 'failed' })).ok);
    const dispatch = state.context.dispatchRelease_;
    if (mode === 'dispatch-failed')
      state.context.dispatchRelease_ = () => {
        throw new Error('測試派送失敗');
      };
    const retry = state.call('admin.works.retry', refFor(state));
    assert.equal(retry.ok, mode !== 'dispatch-failed');
    const current = state.context.readRow_('Works', 'pizza').job.jobId;
    if (mode === 'queued-expired') expireJob(state, 'pizza');
    if (mode === 'failed-before-claim')
      assert((await releaseApi(state, 'result', current, { status: 'failed' })).ok);
    state.context.dispatchRelease_ = dispatch;
    unchangedRejection(state, 'unpublish', refFor(state, 'glasses'));
    const before = releaseState(state);
    for (const status of ['failed', 'saved', 'deployed']) {
      const payload = { status, ...(status !== 'failed' ? { sha } : {}) };
      assert.equal((await releaseApi(state, 'result', first, payload)).error.code, 'CONFLICT');
      assert.equal(releaseState(state), before);
    }
    // 已存在的排程也必須在領取時拒絕，不只阻擋管理端建立新工作。
    const queued = setJob(state, 'glasses', { status: 'queued', until: Date.now() + 60000 });
    const scheduled = releaseState(state);
    assert.equal((await releaseApi(state, 'claim', queued.job.jobId)).error.code, 'VALIDATION');
    assert.equal(releaseState(state), scheduled);
  });
}

test('領取歷程：processing 逾時、多次重試與重送同一操作仍保留不確定結果', async () => {
  const state = portfolioService(['wave', 'pizza', 'glasses']);
  // 先留下草稿，驗證下架完成後仍能復原並發布。
  assert(state.call('admin.works.save', { ...input, ...refFor(state), image: undefined }).ok);
  assert(state.call('admin.works.unpublish', refFor(state)).ok);
  const first = state.jobs[0];
  assert((await releaseApi(state, 'claim', first)).ok);
  expireJob(state, 'pizza');
  unchangedRejection(state, 'unpublish', refFor(state, 'glasses'));
  for (let attempt = 0; attempt < 3; attempt++) {
    assert(state.call('admin.works.retry', refFor(state)).ok);
    const id = state.jobs.at(-1);
    if (attempt === 1) assert((await releaseApi(state, 'result', id, { status: 'failed' })).ok);
    else expireJob(state, 'pizza');
    unchangedRejection(state, 'unpublish', refFor(state, 'glasses'));
  }
  // 同一操作以 unpublish 重新送出，也不能洗掉前次領取歷程。
  assert(state.call('admin.works.unpublish', refFor(state)).ok);
  expireJob(state, 'pizza');
  unchangedRejection(state, 'unpublish', refFor(state, 'glasses'));
  // 完成原下架並重新發布後，作品才重新取得明確的公開版。
  assert(state.call('admin.works.retry', refFor(state)).ok);
  const last = state.jobs.at(-1);
  assert((await releaseApi(state, 'claim', last)).ok);
  assert((await releaseApi(state, 'result', last, { status: 'saved', sha })).ok);
  assert((await releaseApi(state, 'result', last, { status: 'deployed', sha })).ok);
  await deploy(state, 'publish', refFor(state));
  await deploy(state, 'unpublish', refFor(state, 'glasses'));
});

test('領取歷程：編輯草稿可刪除 job，但不抹掉未確認結果；成功發布後正常解除', async () => {
  for (const legacy of [false, true]) {
    const state = portfolioService(['wave', 'pizza', 'glasses']);
    const { context, call } = state;
    assert(call('admin.works.save', { ...input, ...refFor(state), title: '保留的草稿' }).ok);
    const media = context.readRow_('Works', 'pizza').draft.fileId;
    assert(call('admin.works.unpublish', refFor(state)).ok);
    const first = state.jobs[0];
    assert((await releaseApi(state, 'claim', first)).ok);
    assert((await releaseApi(state, 'result', first, { status: 'failed' })).ok);
    if (legacy) {
      const row = context.readRow_('Works', 'pizza');
      delete row.unpublishUncertain;
      context.writeRow_('Works', 'pizza', row);
    }
    const saved = call('admin.works.save', {
      ...input,
      ...refFor(state),
      image: undefined,
      title: '編輯後仍保留的草稿',
      unpublishUncertain: false, // 用戶欄位不能替服務確認舊結果。
    });
    assert.equal(saved.ok, true);
    const row = context.readRow_('Works', 'pizza');
    assert.equal(row.job, undefined);
    assert.equal(row.draft.fileId, media);
    assert.equal(row.draft.title, '編輯後仍保留的草稿');
    assert.deepEqual(call('admin.works.image', refFor(state)).data, image);
    unchangedRejection(state, 'unpublish', refFor(state, 'glasses'));
    const before = releaseState(state);
    assert.equal(
      (await releaseApi(state, 'result', first, { status: 'deployed', sha })).error.code,
      'CONFLICT',
    );
    assert.equal(releaseState(state), before);
    // 改走發布若在領取前失敗，仍不能宣稱舊下架已復原。
    assert(call('admin.works.publish', refFor(state)).ok);
    assert((await releaseApi(state, 'result', state.jobs.at(-1), { status: 'failed' })).ok);
    unchangedRejection(state, 'unpublish', refFor(state, 'glasses'));
    assert(call('admin.works.save', { ...input, ...refFor(state), image: undefined }).ok);
    await deploy(state, 'publish', refFor(state));
    assert.equal(context.readRow_('Works', 'pizza').published.fileId, media);
    const count = state.jobs.length;
    await deploy(state, 'unpublish', refFor(state, 'glasses'));
    assert.equal(state.jobs.length, count + 1);
  }
});

test('領取歷程：多次確定未領取的失敗或逾時不誤扣保底，仍可改草稿', async () => {
  const state = portfolioService(['wave', 'pizza', 'glasses']);
  assert(state.call('admin.works.unpublish', refFor(state)).ok);
  for (let attempt = 0; attempt < 3; attempt++) {
    const id = state.context.readRow_('Works', 'pizza').job.jobId;
    if (attempt === 1) expireJob(state, 'pizza');
    else assert((await releaseApi(state, 'result', id, { status: 'failed' })).ok);
    if (attempt < 2) assert(state.call('admin.works.retry', refFor(state)).ok);
  }
  assert(state.call('admin.works.save', { ...input, ...refFor(state), image: undefined }).ok);
  await deploy(state, 'unpublish', refFor(state, 'glasses'));
});

test('領取歷程：明確 savedSha 的重試及重複回報不丟失保存資訊', async () => {
  const state = portfolioService(['wave', 'pizza', 'glasses']);
  assert(state.call('admin.works.unpublish', refFor(state)).ok);
  const first = state.jobs[0];
  assert((await releaseApi(state, 'claim', first)).ok);
  assert((await releaseApi(state, 'result', first, { status: 'saved', sha })).ok);
  assert((await releaseApi(state, 'result', first, { status: 'failed' })).ok);
  const before = releaseState(state);
  assert((await releaseApi(state, 'result', first, { status: 'failed' })).ok);
  assert.equal(releaseState(state), before);
  const dispatch = state.context.dispatchRelease_;
  state.context.dispatchRelease_ = () => {
    throw new Error('測試派送失敗');
  };
  assert.equal(state.call('admin.works.retry', refFor(state)).ok, false);
  unchangedRejection(state, 'unpublish', refFor(state, 'glasses'));
  state.context.dispatchRelease_ = dispatch;
  assert(state.call('admin.works.retry', refFor(state)).ok);
  expireJob(state, 'pizza');
  unchangedRejection(state, 'unpublish', refFor(state, 'glasses'));
  assert(state.call('admin.works.retry', refFor(state)).ok);
  const id = state.jobs.at(-1);
  assert.equal((await releaseApi(state, 'claim', id)).data.savedSha, sha);
  assert((await releaseApi(state, 'result', id, { status: 'saved', sha })).ok);
  assert((await releaseApi(state, 'result', id, { status: 'deployed', sha })).ok);
});

test('領取歷程：沒有新欄位的舊下架工作保守延續，普通舊公開紀錄仍可使用', () => {
  for (const job of [
    { status: 'queued' },
    { status: 'failed', failureStage: 'dispatch' },
    { status: 'processing' },
    { status: 'failed' },
    { status: 'saved', savedSha: sha },
  ]) {
    const state = portfolioService(['wave', 'pizza', 'glasses']);
    setJob(state, 'pizza', job);
    unchangedRejection(state, 'unpublish', refFor(state, 'glasses'));
    const dispatch = state.context.dispatchRelease_;
    state.context.dispatchRelease_ = () => {
      throw new Error('測試派送失敗');
    };
    assert.equal(state.call('admin.works.retry', refFor(state)).ok, false);
    state.context.dispatchRelease_ = dispatch;
    unchangedRejection(state, 'unpublish', refFor(state, 'glasses'));
  }
  const state = portfolioService(['wave', 'pizza', 'glasses']);
  assert(state.call('admin.works.unpublish', refFor(state, 'glasses')).ok);
  assert.equal(state.jobs.length, 1);
});

test('備份副作用：一般最後一件在下載與存圖之前拒絕', () => {
  const state = portfolioService(['wave', 'rest', 'pizza']);
  let backups = 0;
  state.context.fetchPublishedImage_ = state.context.storeWorkImage_ = () => {
    backups++;
    throw new Error('不應備份');
  };
  unchangedRejection(state, 'unpublish', refFor(state));
  assert.equal(backups, 0);
});

for (const completed of [false, true])
  test(
    '備份副作用：備份後交錯拒絕 ' + (completed ? 'VALIDATION' : 'BUSY') + ' 只留未引用暫存圖',
    () => {
      const state = portfolioService(['wave', 'pizza', 'glasses']);
      const { context, items, call, jobs } = state;
      const pizza = context.readRow_('Works', 'pizza');
      const glasses = context.readRow_('Works', 'glasses');
      const cover = context.readRow_('Works', 'wave');
      Object.assign(cover.published, context.storeWorkImage_(image));
      context.writeRow_('Works', 'wave', cover);
      Object.assign(glasses.published, context.storeWorkImage_(image));
      context.writeRow_('Works', 'glasses', glasses);
      const store = context.storeWorkImage_;
      let orphan, workState, jobState;
      const writes = [];
      const write = context.writeRow_;
      context.storeWorkImage_ = (value) => {
        const backup = store(value);
        orphan = items.get(backup.fileId);
        orphan.getDateCreated = () => new Date();
        context.storeWorkImage_ = store;
        assert(call('admin.works.unpublish', refFor(state, 'glasses')).ok);
        if (completed) {
          context.claimRelease_(jobs[0]);
          context.finishRelease_(jobs[0], { status: 'saved', sha });
          context.finishRelease_(jobs[0], { status: 'deployed', sha });
        }
        workState = JSON.stringify(context.sheetRows_('Works'));
        jobState = JSON.stringify(context.sheetRows_('PublishJobs'));
        context.writeRow_ = (...args) => {
          writes.push(args);
          return write(...args);
        };
        return backup;
      };
      assert.equal(
        call('admin.works.unpublish', refFor(state)).error.code,
        completed ? 'VALIDATION' : 'BUSY',
      );
      assert.deepEqual(writes, []);
      assert.deepEqual(context.readRow_('Works', 'pizza'), pizza);
      assert.equal(JSON.stringify(context.sheetRows_('Works')), workState);
      assert.equal(JSON.stringify(context.sheetRows_('PublishJobs')), jobState);
      assert.equal(jobs.length, 1); // 僅勝出的 glasses 有工作與派送。
      assert.equal(orphan.trashed, false);
      assert.equal(orphan.parent, items.get(state.props.WORKS_FOLDER_ID));
      assert.match(orphan.getName(), /^art-[0-9a-f]{64}$/);
      assert.deepEqual(Buffer.from(orphan.getBlob().getBytes()), Buffer.from(image.data, 'base64'));
      const fresh = items.get(store(image).fileId);
      fresh.getDateCreated = () => new Date();
      const other = context.privateFolder_('works').createFile({ name: 'unrelated-file' });
      context.cleanupWorks_();
      assert.equal(orphan.trashed, false);
      const expiredCreatedAt = new Date(Date.now() - 86400001);
      orphan.getDateCreated = () => expiredCreatedAt;
      context.cleanupWorks_();
      assert.equal(orphan.trashed, true);
      assert.equal(fresh.trashed, false);
      assert.equal(other.trashed, false);
      assert.equal(items.get(glasses.published.fileId).trashed, false);
      assert.equal(items.get(cover.published.fileId).trashed, false);
      assert.equal(JSON.stringify(context.sheetRows_('Works')), workState);
      assert.equal(JSON.stringify(context.sheetRows_('PublishJobs')), jobState);
    },
  );
