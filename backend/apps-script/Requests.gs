// 工作桌與 Pages 建置只需要開關和版本。未設定時維持關閉，讀取錯誤時中止建置。
function commissionStatus_() {
  const state = readRow_('Settings', 'commission');
  if (!state) return { open: false, revision: 0 };
  requireValue_(
    typeof state.open === 'boolean' && Number.isSafeInteger(state.revision) && state.revision >= 0,
    '無法確認委託狀態。',
    'CONFIG',
  );
  return { open: state.open, revision: state.revision };
}

function requestAction_(action, payload, actor) {
  if (action === 'commission.status') return commissionStatus_();
  if (action === 'requests.submit') return submitRequest_(payload);

  requireValue_(actor && actor.id && actor.expiresAt > Date.now(), '請重新登入。', 'AUTH');
  if (action === 'admin.commission.set') {
    requireValue_(
      Object.keys(payload).every((key) => key === 'open' || key === 'revision') &&
        typeof payload.open === 'boolean' &&
        Number.isSafeInteger(payload.revision) &&
        payload.revision >= 0,
      '請提供收件狀態和目前的版本。',
    );
    const saved = lock_(() => {
      const current = commissionStatus_();
      requireValue_(
        current.revision === payload.revision,
        '收件狀態已更新，請重新整理。',
        'CONFLICT',
      );
      const retry = current.open === payload.open;
      const state = retry ? current : { open: payload.open, revision: current.revision + 1 };
      if (!retry) writeRow_('Settings', 'commission', state);
      writeRow_('History', randomKey_(), {
        actor: actor.id,
        action,
        retry,
        ...state,
        at: new Date().toISOString(),
      });
      return state;
    });
    // 試算表寫入並釋放鎖後才聯絡 GitHub。即使派送失敗，關單也必須立即生效。
    try {
      dispatchCommission_();
      return { ...saved, deployment: 'queued' };
    } catch (error) {
      return { ...saved, deployment: 'failed' };
    }
  }
  if (action === 'admin.requests.list') {
    const requests = sheetRows_('Requests').map(({ data }) => requestSummary_(data));
    return { requests: requests.sort((a, b) => b.createdAt.localeCompare(a.createdAt)) };
  }
  requireValue_(
    ['admin.requests.get', 'admin.requests.update', 'admin.requests.delete'].includes(action),
    '未知的委託操作。',
  );
  const { receipt, status, revision } = payload;
  requireValue_(
    typeof receipt === 'string' && /^GG-[A-Za-z0-9_-]{20}$/.test(receipt),
    '無效的收件編號。',
  );
  function get() {
    const item = readRow_('Requests', receipt);
    requireValue_(item && item.receipt === receipt, '找不到這筆委託。', 'NOT_FOUND');
    return item;
  }
  if (action === 'admin.requests.get') return requestDetails_(get());
  if (action === 'admin.requests.delete') {
    requireValue_(
      Object.keys(payload).every((key) => key === 'receipt' || key === 'revision') &&
        Number.isSafeInteger(revision) &&
        revision > 0,
      '請使用委託編號與目前的版本刪除。',
    );
    return lock_(() => {
      const current = get();
      requireValue_(current.revision === revision, '委託狀態已更新，請重新整理。', 'CONFLICT');
      return deleteRequest_(current, actor);
    });
  }
  requireValue_(['待查看', '洽談中', '已婉拒', '已接案'].includes(status), '委託狀態有誤。');
  const updated = lock_(() => {
    const current = get();
    requireValue_(current.revision === revision, '委託狀態已更新，請重新整理。', 'CONFLICT');
    const at = new Date().toISOString();
    const result = { ...current, status, revision: revision + 1, updatedAt: at };
    writeRow_('Requests', receipt, result);
    writeRow_('History', randomKey_(), { actor: actor.id, action, receipt, status, at });
    return result;
  });
  return requestDetails_(updated);
}

function requestSummary_(item) {
  const { receipt, name, status, createdAt, revision } = item;
  return { receipt, name, status, createdAt, revision, hasImage: Boolean(item.image) };
}

function requestAttachment_(item) {
  const { image, receipt } = item;
  const file = safeFile_('requests', image.id);
  const invalid = '附件內容已變更，請檢查私人資料夾。';
  requireValue_(
    file.getName() === image.name &&
      image.name.startsWith(receipt + '.') &&
      /^[a-f0-9]{20}\.(png|jpeg|webp)$/.test(image.name.slice(receipt.length + 1)) &&
      file.getSize() <= 5 * 1024 * 1024 &&
      file.getMimeType() === image.type,
    invalid,
  );
  const data = Utilities.base64Encode(file.getBlob().getBytes());
  requireValue_(digest_(data) === image.hash, invalid);
  return { file, data };
}

function requestDetails_(item) {
  const { contact, details, updatedAt, image } = item;
  const result = { ...requestSummary_(item), contact, details, updatedAt };
  if (image) result.image = { type: image.type, data: requestAttachment_(item).data };
  return result;
}

// 以不含私人內容的索引攔下延遲送達的舊表單，避免刪除後被同一 requestId 重新建立。
function requestDeletionKey_(receipt) {
  return 'deleted:' + digest_(receipt);
}

function deleteRequestRow_(receipt) {
  const sheet = table_('Requests');
  const row = rowPosition_(sheet, receipt);
  requireValue_(
    row > 1 && sheet.getRange(row, 1).getValue() === 'k:' + receipt,
    '找不到這筆委託。',
    'NOT_FOUND',
  );
  sheet.deleteRow(row);
}

// 呼叫端已持有指令碼鎖。只接受由本站私人資料列取出的檔案，不接受前台傳入的 Drive ID。
function deleteRequest_(item, actor) {
  const { receipt, image } = item;
  const rows = sheetRows_('Requests');
  requireValue_(
    rows.filter(({ key }) => key === receipt).length === 1 &&
      (!image || !rows.some(({ key, data }) => key !== receipt && data.image?.id === image.id)),
    '委託編號或附件重複，請先檢查收件資料。',
    'CONFLICT',
  );
  const file = image && requestAttachment_(item).file;
  const key = requestDeletionKey_(receipt);
  const log = { action: 'admin.requests.delete', actor: actor.id, at: new Date().toISOString() };
  // 先持久化防重送索引。若尚未刪除資料列，原收件編號仍以 Requests 內容為準。
  writeRow_('History', key, { ...log, status: 'started' });
  flushStorage_();
  try {
    if (file) {
      file.setTrashed(true);
      requireValue_(DriveApp.getFileById(image.id).isTrashed(), '參考圖尚未移至垃圾桶。');
    }
    deleteRequestRow_(receipt);
    flushStorage_();
  } catch (_) {
    // 試算表可能已寫入才斷線。仍有同一筆委託時才復原附件，不重做刪列。
    const remaining = readRow_('Requests', receipt);
    if (remaining) {
      if (file && remaining.image?.id === image.id && file.isTrashed()) file.setTrashed(false);
      requireValue_(false, '刪除未完成，請重新整理信箱後再試。', 'SERVER');
    }
  }
  try {
    writeRow_('History', key, { ...log, status: 'deleted' });
    flushStorage_();
  } catch (_) {
    // 初始索引仍在，勿因操作紀錄未更新而引導重複刪除。
    console.warn('委託已刪除，操作紀錄尚未更新。');
  }
  return { deleted: true, attachmentTrashed: Boolean(file) };
}

// 只保存每日總量和最近十分鐘的聯絡方式摘要。ScriptLock 內計入上傳嘗試，
// 防止多個請求同時通過檢查。成功回執的重查不計入新投件。
function checkRequestRate_() {
  const props = PropertiesService.getScriptProperties();
  const now = Date.now();
  const rate = JSON.parse(props.getProperty('REQUEST_RATE') || '{}');
  if (!rate.day || now >= rate.day + 86400000) {
    rate.day = now;
    rate.total = 0;
  }
  rate.recent = (rate.recent || []).filter(([time]) => now - time < 600000);
  return { props, now, rate };
}

function reserveRequest_(contact) {
  const { props, now, rate } = checkRequestRate_();
  const hash = digest_(contact.toLowerCase()).slice(0, 22);
  requireValue_(
    rate.total < 80 &&
      rate.recent.length < 20 &&
      rate.recent.filter(([, key]) => key === hash).length < 3,
    '短時間內收到太多委託，請稍後再試。',
    'RATE_LIMIT',
  );
  rate.recent.push([now, hash]);
  rate.total++;
  props.setProperty('REQUEST_RATE', JSON.stringify(rate));
}

function submitRequest_(payload) {
  const { requestId, consent, image, website } = payload;
  requireValue_(
    typeof requestId === 'string' &&
      /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(requestId) &&
      consent === true &&
      (website === undefined || website === ''),
    '請確認資料及同意欄。',
  );
  function text(value, limit) {
    requireValue_(
      typeof value === 'string' &&
        value.trim() &&
        value.trim().length <= limit &&
        !/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(value),
      '欄位內容或長度有誤。',
    );
    return value.trim();
  }
  const name = text(payload.name, 40);
  const contact = text(payload.contact, 120);
  const details = text(payload.details, 1500);
  const hasImage = image !== undefined;
  const bytes = hasImage ? imageBytes_(image, 5 * 1024 * 1024) : null;
  const hash = hasImage ? digest_(image.data) : null;
  const fingerprint = digest_(
    JSON.stringify([name, contact, details, hash, hasImage ? image.type : null]),
  );
  // 由瀏覽器隨機 UUID 導出固定索引，私人資料不進入編號。沒有公開查單管道。
  const receipt = 'GG-' + digest_('request:' + requestId).slice(0, 20);
  function check(expected) {
    const existing = readRow_('Requests', receipt);
    if (existing) {
      requireValue_(existing.fingerprint === fingerprint, '這個編號已收到其他內容。', 'CONFLICT');
      return null;
    }
    requireValue_(
      !readRow_('History', requestDeletionKey_(receipt)),
      '此收件編號已失效。',
      'CONFLICT',
    );
    const state = commissionStatus_();
    requireValue_(
      state.open && (expected === undefined || expected === state.revision),
      '委託收件狀態已變更，請重新確認。',
      'CLOSED',
    );
    if (expected === undefined) reserveRequest_(contact);
    return state.revision;
  }
  let staged;
  let writing = false;
  try {
    let attachment;
    let revision;
    if (hasImage) {
      revision = lock_(() => check());
      if (revision === null) return { receipt };
      // Drive 寫入較慢，離開鎖再傳檔。最終鎖內需要重查回執、開關與版本。
      const folder = privateFolder_('requests');
      const filename = receipt + '.' + randomKey_().slice(0, 20) + '.' + image.type.split('/')[1];
      staged = folder.createFile(Utilities.newBlob(bytes, image.type, filename));
      insideRoot_(staged, folder);
      attachment = { id: staged.getId(), name: filename, type: image.type, hash };
    }
    const created = lock_(() => {
      if (check(revision) === null) return null;
      const now = new Date().toISOString();
      // 舊表單只告知 Google 儲存用途。不能事後拿新同意欄替舊件補發。
      const telegramConsent = payload.telegramConsent === true;
      const item = {
        receipt,
        fingerprint,
        name,
        contact,
        details,
        consent,
        telegramConsent,
        notification: { status: telegramConsent ? 'pending' : 'skipped' },
        image: attachment,
        revision: 1,
        status: '待查看',
        createdAt: now,
        updatedAt: now,
      };
      writing = true;
      writeRow_('Requests', receipt, item);
      return item;
    });
    // 只有寫入新件的執行個體可以發送。鎖已釋放，HTTP 重試只會取回原收件編號。
    if (created?.telegramConsent) notifyRequest_(created, bytes);
    return { receipt };
  } finally {
    // 已嘗試寫入試算表時可能是回覆中斷，不能貿然刪圖。交由每日工作核對。
    if (staged && !writing) staged.setTrashed(true);
  }
}

function cleanupRequestFiles_() {
  lock_(() => {
    const { props, rate } = checkRequestRate_();
    props.setProperty('REQUEST_RATE', JSON.stringify(rate));
  });
  const cutoff = Date.now() - 86400000;
  const retained = new Set(sheetRows_('Requests').map(({ data }) => data.image && data.image.id));
  const files = privateFolder_('requests').getFiles();
  while (files.hasNext()) {
    const file = files.next();
    if (
      /^GG-[\w-]{20}\.[a-f0-9]{20}\.(png|jpeg|webp)$/.test(file.getName()) &&
      !retained.has(file.getId()) &&
      file.getDateCreated().getTime() < cutoff
    ) {
      safeFile_('requests', file.getId()).setTrashed(true);
    }
  }
}
