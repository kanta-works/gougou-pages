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

function saveDraft_(payload, actor) {
  const fields = workFields_(payload);
  const image = payload.image;
  requireValue_(!image || fields.id !== 'wave', '替換封面需另外調整貼紙輪廓。');
  checkWork_(payload);
  let upload;
  if (image) {
    const bytes = imageBytes_(image, 5 * 1024 * 1024);
    const sha256 = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, bytes)
      .map((b) => (b & 255).toString(16).padStart(2, '0'))
      .join('');
    const folder = privateFolder_('works');
    const file = insideRoot_(
      folder.createFile(Utilities.newBlob(bytes, image.type, 'art-' + randomKey_())),
      folder,
    );
    upload = { fileId: file.getId(), sha256 };
  }
  return lock_(() => {
    const record = checkWork_(payload);
    requireValue_(
      !record.job?.savedSha || record.job.status === 'deployed',
      '此版本已保存，請先完成部署。',
      'BUSY',
    );
    const current = record.draft;
    const media = upload || (current?.fileId && { fileId: current.fileId, sha256: current.sha256 });
    requireValue_(media || record.published, '請為作品選擇圖片。');
    record.draft = Object.assign(fields, media || {});
    delete record.job;
    record.revision++;
    record.updatedBy = actor.id;
    record.updatedAt = new Date().toISOString();
    writeRow_('Works', record.id, record);
    return workInfo_(record);
  });
}

function startRelease_(payload, actor, operation) {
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
      requireValue_(
        record.published &&
          record.id !== 'wave' &&
          rows.filter(({ data }) => data.published).length > 1,
        '請保留封面和至少一件公開作品。',
      );
    } else {
      requireValue_(
        record.draft && (record.published || record.draft.fileId),
        '找不到可發布的草稿。',
      );
    }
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
        record.job.status = 'failed';
        record.revision++;
        writeRow_('Works', record.id, record);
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
    job.status = 'processing';
    job.updatedAt = new Date().toISOString();
    writeRow_('Works', record.id, record);
    // 下架時僅傳送公開版本，不交付尚未核准的修改。
    const version = job.operation === 'publish' ? record.draft : record.published;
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
    if (result.sha) job.savedSha = result.sha;
    job.status = result.status;
    job.updatedAt = new Date().toISOString();
    record.revision++;
    if (result.status === 'deployed') {
      if (job.operation === 'publish') {
        record.published = workFields_(record.draft);
        delete record.draft;
      } else {
        record.draft = record.draft || record.published;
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
      const blob = safeFile_('works', record.draft.fileId).getBlob();
      const bytes = blob.getBytes();
      const hash = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, bytes)
        .map((b) => (b & 255).toString(16).padStart(2, '0'))
        .join('');
      requireValue_(equal_(record.draft.sha256, hash), '圖片已變更，請重新上傳。', 'CONFLICT');
      return { type: blob.getContentType(), data: Utilities.base64Encode(bytes) };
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

// 只處理由工作桌產生、已無草稿引用、超過一天的暫存檔，保留其他私人檔案。
function cleanupWorks_() {
  const files = privateFolder_('works').getFiles();
  const keep = new Set(sheetRows_('Works').map(({ data }) => data.draft?.fileId));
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
