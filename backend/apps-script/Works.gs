// 每件作品的公開版、草稿、發布狀態共用同一筆紀錄，避免部分成功時讀到混合版本。
function workId_(id) {
  requireValue_(
    typeof id === 'string' && id.length <= 64 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id),
    '作品識別碼不正確。',
  );
  return id;
}
function workFields_(value) {
  const clean = (text, limit) => {
    requireValue_(
      typeof text === 'string' &&
        text.trim() &&
        text.length <= limit &&
        !/[\x00-\x1f\x7f]/.test(text),
      '請填寫單行的作品名稱與圖片描述。',
    );
    return text.trim();
  };
  requireValue_(
    Number.isSafeInteger(value.order) && value.order > 0 && value.order <= 99999,
    '展示順序需介於 1 與 99999。',
  );
  return {
    id: workId_(value.id),
    title: clean(value.title, 80),
    imageAlt: clean(value.imageAlt, 500),
    order: value.order,
  };
}
function activeJob_(job) {
  return job && ['queued', 'processing', 'saved'].includes(job.status) && job.until > Date.now();
}

// false 只由本服務在可信轉換時寫入；缺欄位的舊下架工作不能推定從未領取。
// 狀態留在 Works 而非 job，存草稿或重試替換工作後仍須保留未確認的結果。
function unpublishUncertain_(record) {
  const job = record.job;
  return (
    record.unpublishUncertain === true ||
    !!(
      job?.operation === 'unpublish' &&
      job.status !== 'deployed' &&
      (job.savedSha ||
        ['processing', 'saved'].includes(job.status) ||
        record.unpublishUncertain !== false)
    )
  );
}

// 與 getPortfolio 和網站檢查一致：封面 wave、作者肖像 rest 不算作品格。
// 未完成的下架可能已寫入版本庫，即使逾時也不能把舊 published 當成保底作品。
function remainingPortfolioWork_(record, removingId) {
  if (!record.published || [removingId, 'wave', 'rest'].includes(record.id)) return false;
  return (
    !unpublishUncertain_(record) &&
    !(record.job?.operation === 'unpublish' && activeJob_(record.job))
  );
}

function checkUnpublish_(record, rows, saved = false) {
  requireValue_(record.published && record.id !== 'wave', '請保留封面，且只能下架公開作品。');
  // 已保存工作只是重跑部署；runner 仍須核對既有提交與檔案，不能當成再次刪除。
  if (saved) return;
  requireValue_(
    rows.some(({ data }) => remainingPortfolioWork_(data, record.id)),
    '請至少保留一件公開作品集中的作品（不含封面與作者肖像）。若有未完成的下架，請先完成或確認其結果。',
  );
}
function workInfo_(record) {
  const fields = (value) =>
    value && Object.assign(workFields_(value), { hasImage: !!value.fileId });
  const job = record.job;
  return {
    id: record.id,
    revision: record.revision,
    published: fields(record.published),
    draft: fields(record.draft),
    job: job && {
      status: activeJob_(job) || job.status === 'deployed' ? job.status : 'failed',
      operation: job.operation,
      saved: !!job.savedSha,
      updatedAt: job.updatedAt,
    },
  };
}

function checkWork_(payload) {
  const id = workId_(payload.id);
  const record = readRow_('Works', id) || { id, revision: 0 };
  requireValue_(payload.revision === record.revision, '作品已變更，請重新整理清單。', 'CONFLICT');
  requireValue_(!activeJob_(record.job), '作品正在發布，請稍後再試。', 'BUSY');
  return record;
}

// 工作桌只取得 hasImage。圖片 ID 和摘要僅保存在私人資料表。
function workMedia_(version) {
  return version?.fileId ? { fileId: version.fileId, sha256: version.sha256 } : undefined;
}

function workHash_(bytes) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, bytes)
    .map((b) => (b & 255).toString(16).padStart(2, '0'))
    .join('');
}

function readWorkImage_(version) {
  const file = safeFile_('works', version.fileId);
  requireValue_(file.getSize() <= 5 * 1024 * 1024, '作品檔案過大。');
  const blob = file.getBlob();
  const bytes = blob.getBytes();
  requireValue_(equal_(version.sha256, workHash_(bytes)), '圖片已變更，請重新上傳。', 'CONFLICT');
  return { type: blob.getContentType(), data: Utilities.base64Encode(bytes) };
}

function storeWorkImage_(image) {
  const bytes = imageBytes_(image, 5 * 1024 * 1024);
  const folder = privateFolder_('works');
  const file = insideRoot_(
    folder.createFile(Utilities.newBlob(bytes, image.type, 'art-' + randomKey_())),
    folder,
  );
  return { fileId: file.getId(), sha256: workHash_(bytes) };
}

// 舊版匯入的作品只有公開展示圖。來源固定為本站公開倉庫，不接受用戶傳入的網址。
function fetchPublishedImage_(id, ref) {
  const repo = releaseRepo_();
  requireValue_(ref === 'main' || /^[0-9a-f]{40}$/.test(ref), '無效的作品版本。');
  const url =
    'https://raw.githubusercontent.com/' +
    repo +
    '/' +
    ref +
    '/src/assets/works/' +
    workId_(id) +
    '.webp';
  const result = UrlFetchApp.fetch(url, { followRedirects: false, muteHttpExceptions: true });
  requireValue_(result.getResponseCode() === 200, '無法備份展示圖，尚未下架。', 'GITHUB');
  const bytes = result.getContent();
  requireValue_(bytes.length <= 5 * 1024 * 1024, '作品檔案過大。');
  return { type: 'image/webp', data: Utilities.base64Encode(bytes) };
}

// 在鎖外完成讀圖和備份，待進入鎖內再檢查作品版本。若已另存替換圖，尊重該草稿。
function prepareUnpublish_(payload, operation) {
  if (operation === 'publish') return;
  const record = checkWork_(payload);
  if (operation === 'retry' && record.job?.operation !== 'unpublish') return;
  checkUnpublish_(record, sheetRows_('Works'), operation === 'retry' && !!record.job?.savedSha);
  const media = workMedia_(record.draft) || workMedia_(record.published);
  if (media) {
    readWorkImage_(media);
    return;
  }
  return storeWorkImage_(fetchPublishedImage_(record.id, 'main'));
}

function saveDraft_(payload, actor) {
  const fields = workFields_(payload);
  const image = payload.image;
  requireValue_(!image || fields.id !== 'wave', '替換封面需另外調整貼紙輪廓。');
  checkWork_(payload);
  const upload = image && storeWorkImage_(image);
  return lock_(() => {
    const record = checkWork_(payload);
    requireValue_(
      !record.job?.savedSha || record.job.status === 'deployed',
      '此版本已保存，請先完成部署。',
      'BUSY',
    );
    const media = upload || workMedia_(record.draft);
    requireValue_(media || record.published, '請為作品選擇圖片。');
    record.draft = Object.assign(fields, media || {});
    record.unpublishUncertain = unpublishUncertain_(record);
    delete record.job;
    record.revision++;
    record.updatedBy = actor.id;
    record.updatedAt = new Date().toISOString();
    writeRow_('Works', record.id, record);
    return workInfo_(record);
  });
}

function startRelease_(payload, actor, operation) {
  // 缺少發布憑證時不建立工作，避免在作品上留下無法派送的失敗標記。
  checkReleaseConfig_();
  const backup = prepareUnpublish_(payload, operation);
  const jobId = randomKey_();
  lock_(() => {
    const record = checkWork_(payload);
    const retry = operation === 'retry';
    if (retry) {
      requireValue_(
        record.job && record.job.status !== 'deployed',
        '沒有待重試的發布工作。',
        'CONFLICT',
      );
      operation = record.job.operation;
    } else {
      requireValue_(
        !record.job?.savedSha || record.job.status === 'deployed',
        '請先重試已保存的發布工作。',
        'BUSY',
      );
    }
    const rows = sheetRows_('Works');
    requireValue_(
      !rows.some(({ data }) => activeJob_(data.job)),
      '另一件作品正在發布，請稍後再試。',
      'BUSY',
    );
    if (operation === 'unpublish') {
      checkUnpublish_(record, rows, retry && !!record.job?.savedSha);
      if (backup) Object.assign(record.published, backup);
      requireValue_(
        record.draft?.fileId || record.published.fileId,
        '未能保留草稿圖片，尚未下架。',
      );
    } else {
      requireValue_(
        record.draft && (record.published || record.draft.fileId),
        '找不到可發布的草稿。',
      );
    }
    record.unpublishUncertain = unpublishUncertain_(record);
    record.job = {
      jobId,
      operation,
      status: 'queued',
      updatedAt: new Date().toISOString(),
      actor: actor.id,
      until: Date.now() + 30 * 60 * 1000,
      savedSha: retry ? record.job.savedSha : undefined,
    };
    record.revision++;
    writeRow_('PublishJobs', jobId, {
      id: record.id,
      actor: actor.id,
      operation,
      createdAt: record.job.updatedAt,
    });
    writeRow_('Works', record.id, record);
  });
  // GitHub 回應與真正部署分開。派送失敗不抹去已經開始處理的工作。
  try {
    dispatchRelease_(jobId);
  } catch (error) {
    lock_(() => {
      const record = readRow_('Works', payload.id);
      if (record.job?.jobId === jobId && record.job.status === 'queued') {
        const job = record.job;
        job.status = 'failed';
        job.failureStage = 'dispatch';
        job.updatedAt = new Date().toISOString();
        record.revision++;
        writeRow_('Works', record.id, record);
        writeRow_('PublishJobs', jobId, { id: record.id, ...job });
      }
    });
    throw error;
  }
  return workInfo_(readRow_('Works', payload.id));
}

function jobRecord_(jobId) {
  const index = readRow_('PublishJobs', jobId);
  const record = index && readRow_('Works', index.id);
  requireValue_(record?.job?.jobId === jobId, '發布工作已失效。', 'CONFLICT');
  return record;
}
function claimRelease_(jobId) {
  return lock_(() => {
    const record = jobRecord_(jobId);
    const job = record.job;
    requireValue_(
      activeJob_(job) && ['queued', 'processing'].includes(job.status) && isAdmin_(job.actor),
      '發布授權已失效。',
      'FORBIDDEN',
    );
    // 排程到領取、建置到提交之間，其他工作或資料可能已改變；寫入處理狀態前重查。
    if (job.operation === 'unpublish') checkUnpublish_(record, sheetRows_('Works'), !!job.savedSha);
    if (job.operation === 'unpublish') record.unpublishUncertain = true;
    job.status = 'processing';
    job.updatedAt = new Date().toISOString();
    writeRow_('Works', record.id, record);
    // 下架時僅傳送公開版本，不交付尚未核准的修改。
    const version = job.operation === 'publish' ? record.draft : workFields_(record.published);
    return {
      ...version,
      operation: job.operation,
      exists: !!record.published,
      savedSha: job.savedSha,
    };
  });
}
function finishRelease_(jobId, result) {
  return lock_(() => {
    const record = jobRecord_(jobId);
    const job = record.job;
    requireValue_(
      !job.savedSha || !result.sha || job.savedSha === result.sha,
      '發布版本不符。',
      'CONFLICT',
    );
    if (job.status === result.status) return;
    const allowed =
      result.status === 'failed' ||
      (result.status === 'saved' && job.status === 'processing') ||
      (result.status === 'deployed' && job.status === 'saved' && job.savedSha === result.sha);
    requireValue_(activeJob_(job) && allowed, '發布工作已結束或尚未保存。', 'CONFLICT');
    record.unpublishUncertain =
      unpublishUncertain_(record) || (job.operation === 'unpublish' && !!result.sha);
    if (result.sha) job.savedSha = result.sha;
    job.status = result.status;
    job.updatedAt = new Date().toISOString();
    record.revision++;
    if (result.status === 'deployed') {
      record.unpublishUncertain = false;
      // 純文字修改沿用原圖。兩個版本都有圖片時，以管理員最後保存的草稿為準。
      const media = workMedia_(record.draft) || workMedia_(record.published);
      if (job.operation === 'publish') {
        record.published = { ...workFields_(record.draft), ...media };
        delete record.draft;
      } else {
        record.draft = { ...workFields_(record.draft || record.published), ...media };
        delete record.published;
      }
    }
    writeRow_('Works', record.id, record);
    writeRow_('PublishJobs', jobId, { id: record.id, ...job });
  });
}

function workAction_(action, payload, actor) {
  switch (action) {
    case 'admin.works.list':
      return { works: sheetRows_('Works').map(({ data }) => workInfo_(data)) };
    case 'admin.works.image': {
      const record = readRow_('Works', workId_(payload.id));
      requireValue_(
        record?.revision === payload.revision && record?.draft?.fileId,
        '圖片已變更，請重新整理。',
        'CONFLICT',
      );
      return readWorkImage_(record.draft);
    }
    case 'admin.works.save':
      return saveDraft_(payload, actor);
    case 'admin.works.publish':
      return startRelease_(payload, actor, 'publish');
    case 'admin.works.unpublish':
      return startRelease_(payload, actor, 'unpublish');
    case 'admin.works.retry':
      return startRelease_(payload, actor, 'retry');
    default:
      requireValue_(false, '操作不正確。');
  }
}

// 只處理由工作桌產生、公開版與草稿皆未引用、超過一天的暫存檔，保留其他私人檔案。
function cleanupWorks_() {
  const files = privateFolder_('works').getFiles();
  const keep = new Set();
  for (const { data } of sheetRows_('Works')) {
    if (data.published?.fileId) keep.add(data.published.fileId);
    if (data.draft?.fileId) keep.add(data.draft.fileId);
  }
  const before = Date.now() - 86400000;
  while (files.hasNext()) {
    const file = files.next();
    if (
      /^art-[0-9a-f]{64}$/.test(file.getName()) &&
      !keep.has(file.getId()) &&
      file.getDateCreated().getTime() < before
    )
      safeFile_('works', file.getId()).setTrashed(true);
  }
}
