function requireValue_(ok, message, code) {
  if (ok) return;
  const error = new Error(message);
  error.gougouCode = code || 'VALIDATION';
  throw error;
}

function lock_(task) {
  const lock = LockService.getScriptLock();
  requireValue_(lock.tryLock(10000), '目前有其他操作，請稍後重試。', 'BUSY');
  try {
    return task();
  } finally {
    try {
      // 第一階段只有 Telegram 登入，沒有試算表服務或其授權。
      if (typeof flushStorage_ === 'function') flushStorage_();
    } finally {
      lock.releaseLock();
    }
  }
}

function doPost(e) {
  return ContentService.createTextOutput(
    callApi(e && e.postData && e.postData.contents),
  ).setMimeType(ContentService.MimeType.JSON);
}

// Html Service 與自動發布的 POST 都要通過同一層檢查。未列為公開的動作一律驗證。
function callApi(text) {
  try {
    requireValue_(typeof text === 'string' && text.length <= 7100000, '請求格式或長度有誤。');
    let request;
    try {
      request = JSON.parse(text);
    } catch (error) {
      requireValue_(false, '無法解析請求。');
    }
    requireValue_(request && typeof request.action === 'string', '缺少操作名稱。');
    const { action, payload = {}, token } = request;
    requireValue_(
      payload && typeof payload === 'object' && !Array.isArray(payload),
      '資料格式有誤。',
    );
    requireValue_(
      ['requests.submit', 'admin.works.save'].includes(action) || text.length <= 40000,
      '請求過長。',
    );
    let data;
    if (action.startsWith('auth.')) data = authAction_(action, payload, token);
    else if (typeof requestAction_ !== 'function') {
      if (action.startsWith('admin.')) requireAdmin_(token);
      requireValue_(false, '目前只提供登入服務。', 'CONFIG');
    } else if (action.startsWith('release.')) data = releaseAction_(action, payload);
    else if (action === 'commission.status' || action === 'requests.submit')
      data = requestAction_(action, payload, null);
    else {
      const actor = requireAdmin_(token);
      if (action.startsWith('admin.works.')) data = workAction_(action, payload, actor);
      else if (action.startsWith('admin.requests.') || action === 'admin.commission.set')
        data = requestAction_(action, payload, actor);
      else requireValue_(false, '找不到這個操作。');
    }
    return JSON.stringify({ ok: true, data });
  } catch (error) {
    const code = error && error.gougouCode;
    return JSON.stringify({
      ok: false,
      error: code
        ? { code, message: error.message }
        : { code: 'SERVER', message: '服務暫時無法完成操作，請稍後再試。' },
    });
  }
}
