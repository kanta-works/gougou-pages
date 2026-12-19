// 與登入共用同一隻 Bot，但只有本站明確指定且仍有管理權限的個人帳號可收信。
function requestNotificationConfig_() {
  const token = setting_('TELEGRAM_BOT_TOKEN');
  const botId = setting_('TELEGRAM_CLIENT_ID');
  const allowed = new Set(adminIds_());
  const ids = [...new Set(setting_('TELEGRAM_NOTIFY_USER_IDS').split(/[,\s]+/))].filter((id) =>
    allowed.has(id),
  );
  requireValue_(
    /^[1-9]\d*:[A-Za-z0-9_-]{30,}$/.test(token) && token.split(':')[0] === botId && ids.length > 0,
    '請檢查委託通知的 Bot 和收件名單。',
    'CONFIG',
  );
  return { token, ids };
}

// Token 在網址內，Telegram 回覆可能含整封信。僅回傳確認結果，不輸出回應或例外。
function sendRequestPart_(token, id, text, document, silent = false) {
  const options = {
    method: 'post',
    followRedirects: false,
    muteHttpExceptions: true,
    timeoutSeconds: 15,
  };
  if (document) {
    options.payload = {
      chat_id: id,
      document,
      caption: text,
      disable_content_type_detection: 'true',
      disable_notification: String(silent),
      protect_content: 'true',
    };
  } else {
    options.contentType = 'application/json';
    options.payload = JSON.stringify({
      chat_id: id,
      text,
      link_preview_options: { is_disabled: true },
      protect_content: true,
    });
  }
  try {
    const method = document ? 'sendDocument' : 'sendMessage';
    const response = UrlFetchApp.fetch(
      'https://api.telegram.org/bot' + token + '/' + method,
      options,
    );
    const body = JSON.parse(response.getContentText());
    if (body.ok === false) return 'failed';
    const message = body.result;
    if (
      response.getResponseCode() === 200 &&
      body.ok === true &&
      message?.chat?.type === 'private' &&
      String(message.chat.id) === id &&
      Number.isSafeInteger(message.message_id) &&
      (document ? message.document?.file_id && message.caption === text : message.text === text)
    )
      return 'sent';
  } catch (_) {
    // 連線中斷時 Telegram 仍可能已收到訊息，不自動重發。
  }
  return 'unknown';
}

function deliverRequest_(item, bytes) {
  const { token, ids } = requestNotificationConfig_();
  const text = [
    '勾勾 gougou｜收到新的委託',
    '收件編號：' + item.receipt,
    '暱稱：' + item.name,
    '聯絡方式：' + item.contact,
    '',
    '委託需求',
    item.details,
    '',
    '工作桌 ' + siteUrl_() + 'admin/',
  ].join('\n');
  // 直接用已驗證的位元組，避免公開 Drive 連結或傳送私有檔名。
  const file =
    item.image &&
    Utilities.newBlob(bytes, item.image.type, item.receipt + '.' + item.image.type.split('/')[1]);
  const parts = [];
  for (const id of ids) {
    // 文件說明上限 1024，長文改用一則完整文字，附圖再靜音送出。
    if (file && text.length <= 1024) {
      parts.push(sendRequestPart_(token, id, text, file));
    } else {
      const result = sendRequestPart_(token, id, text);
      parts.push(result);
      if (file && result === 'sent') {
        parts.push(sendRequestPart_(token, id, '勾勾｜參考圖 ' + item.receipt, file, true));
      }
    }
  }
  const sent = parts.filter((p) => p === 'sent').length;
  const status =
    sent === parts.length
      ? 'sent'
      : sent
        ? 'partial'
        : parts.includes('unknown')
          ? 'unknown'
          : 'failed';
  return { status, recipients: ids.length, sent };
}

function notifyRequest_(item, bytes) {
  let outcome;
  try {
    outcome = deliverRequest_(item, bytes);
  } catch (e) {
    outcome = { status: e?.gougouCode === 'CONFIG' ? 'unconfigured' : 'unknown' };
  }
  try {
    lock_(() => {
      // 發送期間管理員可能已編輯處理狀態，重讀後只合併通知結果。
      const current = readRow_('Requests', item.receipt);
      if (current?.notification?.status !== 'pending' || current.fingerprint !== item.fingerprint)
        return;
      current.notification = { ...outcome, at: new Date().toISOString() };
      writeRow_('Requests', item.receipt, current);
    });
  } catch (_) {
    // 收件已成功，回寫失敗只能保留 pending，不可引導訪客另投。
    console.warn('委託通知結果未能寫回，請檢查工作桌信箱。');
  }
}

// 僅供部署者在編輯器檢查，不發測試信、不記錄來信或帳號資料。
function checkRequestNotifications_() {
  const { token, ids } = requestNotificationConfig_();
  let verified = false;
  try {
    const response = UrlFetchApp.fetch('https://api.telegram.org/bot' + token + '/getMe', {
      followRedirects: false,
      muteHttpExceptions: true,
      timeoutSeconds: 10,
    });
    const body = JSON.parse(response.getContentText());
    verified =
      body.ok === true &&
      body.result.is_bot &&
      String(body.result.id) === setting_('TELEGRAM_CLIENT_ID');
  } catch (_) {}
  requireValue_(verified, '通知 Bot 驗證失敗。', 'CONFIG');
  const recent = sheetRows_('Requests')
    .filter(({ data }) => data.telegramConsent === true)
    .slice(-1)[0];
  const notification = recent?.data.notification;
  console.log(
    JSON.stringify({
      botVerified: true,
      recipients: ids.length,
      latestReceiptSuffix: recent?.key.slice(-6),
      status: notification?.status,
      sent: notification?.sent,
      at: notification?.at,
    }),
  );
}
