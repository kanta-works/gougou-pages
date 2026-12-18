// 只有空白轉送頁允許嵌入。來源、上層視窗和每頁的隨機通道必須全部吻合。
function bridgePage_(channel) {
  requireValue_(typeof channel === 'string' && /^[0-9a-f]{64}$/.test(channel), '無效的通道。');
  const origin = siteUrl_().match(/^https:\/\/[^/]+/)[0];
  const script = `
    const origin = ${JSON.stringify(origin)};
    const channel = ${JSON.stringify(channel)};
    if (window.top !== window) {
      window.addEventListener('message', (event) => {
        const request = event.data;
        if (event.origin !== origin || event.source !== window.top ||
          !request || request.channel !== channel || request.type !== 'gougou:request' ||
          typeof request.id !== 'string' || !/^[a-f0-9-]{36}$/.test(request.id) ||
          typeof request.text !== 'string' || request.text.length > 7100000) return;
        const respond = (result) => window.top.postMessage({
          type: 'gougou:response', channel, id: request.id, result
        }, origin);
        google.script.run.withSuccessHandler(respond).withFailureHandler(() => {
          respond(JSON.stringify({ok:false, error:{code:'NETWORK',message:'無法確認操作結果，請重試。'}}));
        }).callApi(request.text);
      });
      window.top.postMessage({type:'gougou:ready', channel}, origin);
    }
  `;
  return HtmlService.createHtmlOutput(
    '<!doctype html><title>勾勾網站連線</title><script>' + script + '</script>',
  ).setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

function doGet(event) {
  const params = (event && event.parameter) || {};
  let title = '勾勾的工作桌';
  let message = '請從作品網站登入。';
  if (!setting_('SITE_URL', true)) {
    message = 'Telegram 登入尚未開放，請稍後從作品網站重新登入。';
  } else if (params.bridge) {
    return bridgePage_(params.bridge);
  } else if (params.state) {
    try {
      const admin = siteUrl_() + 'admin/';
      const origin = admin.match(/^https:\/\/[^/]+/)[0];
      const ticket = completeLogin_(params);
      title = 'Telegram 驗證完成';
      // 回傳票證而非登入憑證。若瀏覽器隔離 opener，由使用者回到同源頁面轉交。
      message = `請保留原本的分頁。若未自動登入，請按
        <a href="${admin}#gougou-ticket=${params.state}.${ticket}" target="_top" rel="noreferrer">返回工作桌</a>。
        <script>
          if (window.top.opener) window.top.opener.postMessage(
            {type:'gougou:ticket',ticket:${JSON.stringify(ticket)}}, ${JSON.stringify(origin)}
          );
        </script>`;
    } catch (error) {
      title = '無法登入';
      message =
        error.gougouCode === 'FORBIDDEN'
          ? '這個帳號沒有管理權限。'
          : '登入已取消或逾時，請回到原本的分頁重試。';
    }
  }
  return HtmlService.createHtmlOutput(
    `<!doctype html><html lang="zh-Hant-TW"><head>
    <meta name="referrer" content="no-referrer"><title>${title}</title>
    <style>body{max-width:32rem;margin:15vh auto;padding:1.5rem;font:18px/1.8 system-ui;background:#fff8e9;color:#502513}a{color:inherit;font-weight:bold}</style>
    </head><body><h1>${title}</h1><p>${message}</p></body></html>`,
  ).addMetaTag('viewport', 'width=device-width,initial-scale=1');
}
