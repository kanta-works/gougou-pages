import assert from 'node:assert/strict';

// 來源測試與建置產物共用告知檢查，不需讀取 dist 或連線服務。
export function checkCommissionNotice(html, { rendered = false } = {}) {
  const consent = html.match(/<input\b[^>]*id="consent"[^>]*>/);
  assert(consent, '委託表單缺少同意欄位');
  assert(/\brequired\b/.test(consent[0]) && consent[0].includes('type="checkbox"'));
  assert(!/\bchecked\b/.test(consent[0]), '不得預先勾選');
  const describedBy = consent[0].match(/aria-describedby="([^"]+)"/)?.[1].split(/\s+/) ?? [];
  const terms = {
    purpose: [
      '暱稱',
      '聯絡方式',
      '委託需求',
      '參考圖',
      '私人 Google',
      '試算表和雲端硬碟',
      '評估、聯繫及處理委託與相關爭議',
      '經你同意後',
      'Telegram',
      '指定的管理員',
    ],
    retention: [
      '不訂固定保存天數',
      '未接案或委託結束後',
      '管理員會在用途結束時清理資料',
      '若仍有爭議',
      '只保留處理爭議所需的部分',
      '待爭議處理完畢後清理',
    ],
    deletion: [
      '申請刪除',
      '收件編號',
      '私訊勾勾的 X',
      '原留的聯絡方式核實',
      '不會自動撤回已送出的 Telegram 訊息與附件',
    ],
  };
  let previous = html.indexOf('id="fields"');
  assert(previous >= 0, '告知須位於填表階段');
  for (const [id, requiredTerms] of Object.entries(terms)) {
    const paragraph = html.match(new RegExp(`<p\\b[^>]*id="${id}"[^>]*>([\\s\\S]*?)<\\/p>`));
    assert(paragraph, '告知缺少段落 ' + id);
    assert(
      paragraph.index > previous && paragraph.index < consent.index,
      '三段告知須依序位於勾選之前',
    );
    assert(!/\bhidden\b|display\s*:\s*none|aria-hidden/.test(paragraph[0]), '告知不能被隱藏');
    assert(describedBy.includes(id), '同意欄位須關聯告知段落 ' + id);
    const text = paragraph[1]
      .replace(/<[^>]*>/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    for (const term of requiredTerms) assert(text.includes(term), '資料告知缺少「' + term + '」');
    assert(
      !/[0-9０-９一二三四五六七八九十百]+\s*(天|日|週|個月|年)/.test(text),
      '不得新增固定保存期限',
    );
    if (id === 'deletion') {
      const href = rendered ? 'href="https://x.com/Goukogouko"' : 'href={social.x}';
      assert(paragraph[1].includes(href), '保留既有 X 刪除聯絡');
    }
    previous = paragraph.index;
  }
  assert(consent.index < html.indexOf('id="review"'), '告知須先於送出確認階段');
  assert(html.includes('我同意上述資料用途、保存條件及 Telegram 傳送方式'));
}
