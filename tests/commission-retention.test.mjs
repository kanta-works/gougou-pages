import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { checkCommissionNotice } from '../scripts/check-commission-notice.mjs';

const read = (file) => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const form = read('src/components/RequestForm.astro');

test('三段告知在同意前，沿用必填同意及 X 刪除申請，沒有固定保存天數', () => {
  checkCommissionNotice(form);
  assert(read('src/data/site.ts').includes("x: 'https://x.com/Goukogouko'"));
  const script = read('src/scripts/commission.ts');
  assert(script.includes('if (!form.reportValidity()) return;'));
  assert(
    script.includes('consent: consent.checked') &&
      script.includes('telegramConsent: consent.checked'),
  );
});

test('告知檢查會拒絕缺漏、隱藏、固定天數、先勾選與失去關聯的段落', () => {
  const invalid = [
    form.replace(/<p id="retention">[\s\S]*?<\/p>/, ''),
    form.replace('id="deletion"', 'id="deletion" hidden'),
    form.replace('資料不訂固定保存天數。', '資料不訂固定保存天數。另保留 30 天。'),
    form.replace('id="consent"', 'id="consent" checked'),
    form.replace(/type="checkbox"\s+required/, 'type="checkbox"'),
    form.replace('purpose retention deletion', 'purpose'),
    form.replace('href={social.x}', 'href="https://example.invalid/"'),
    form.replace('原留的聯絡方式核實', '收件編號核實'),
  ];
  for (const html of invalid) assert.throws(() => checkCommissionNotice(html));
  const paragraph = form.match(/<p id="retention">[\s\S]*?<\/p>/)[0];
  assert.throws(() =>
    checkCommissionNotice(
      form
        .replace(paragraph, '')
        .replace('<section id="review"', paragraph + '<section id="review"'),
    ),
  );
});

test('正式入口沿用同一元件，建置檢查使用同一告知驗證', () => {
  const component = read('src/components/Commission.astro');
  assert(component.includes("import RequestForm from './RequestForm.astro'"));
  assert(component.includes('<RequestForm />') && component.includes('data-request-link'));
  assert(read('src/pages/commission.astro').includes('<Commission standalone />'));
  assert(read('prototype/pages/commission.astro').includes('勾勾不會收到通知'));
  const siteCheck = read('scripts/check-site.mjs');
  assert(siteCheck.includes("from './check-commission-notice.mjs'"));
  assert(siteCheck.includes('checkCommissionNotice(commission, { rendered: true })'));
});
