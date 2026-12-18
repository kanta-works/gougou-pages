import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import vm from 'node:vm';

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
  const props = { ADMIN_TELEGRAM_IDS: '111,222', SESSION_SECRET: key() };
  const options = { getProperty: (k) => props[k] ?? null, setProperty: (k, v) => (props[k] = v) };
  function make(name, parent, blob) {
    const id = randomUUID();
    const item = {
      getId: () => id,
      getName: () => name,
      getMimeType: () => item.mimeType,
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
    'admin.works.list',
    'admin.works.image',
    'admin.works.save',
    'admin.commission.set',
    'setupGougou_',
  ]) {
    assert.equal(call(action, { id: '111' }, '').error.code, 'AUTH');
  }
  props.RELEASE_SECRET = key();
  assert.equal(call('release.claim', { jobId: key() }).error.code, 'FORBIDDEN');
  assert.equal(JSON.parse(context.callApi('not json')).ok, false);
  props.ADMIN_TELEGRAM_IDS = '222';
  assert.equal(call('admin.works.list').error.code, 'FORBIDDEN');
  props.ADMIN_TELEGRAM_IDS = '111,222';
  assert.equal(call('admin.works.list').error.code, 'AUTH');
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
  context.cleanupWorks_();
  assert(items.get(media).trashed);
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
  assert(!call('admin.works.publish', ref()).ok);
});
test('發布前撤權或派送失敗，沒有公開新草稿', () => {
  const { call, context, jobs, props } = service();
  call('admin.works.save', input);
  context.dispatchRelease_ = () => {
    throw new Error('secret backend info');
  };
  const failed = call('admin.works.publish', { id: input.id, revision: 1 });
  assert(!JSON.stringify(failed).includes('secret'));
  const row = context.readRow_('Works', input.id);
  assert.equal(row.job.status, 'failed');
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
