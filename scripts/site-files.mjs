import assert from 'node:assert/strict';
import path from 'node:path';

// 只轉換 readdir 的原生路徑分隔符號；POSIX 檔名中的反斜線仍是檔名。
// 值保留原始名稱供讀檔使用，網址不經過這個轉換。
export function siteFiles(entries, separator = path.sep) {
  return new Map(entries.map((file) => [file.split(separator).join('/'), file]));
}

export function requirePages(html, pages) {
  for (const file of pages) assert(html.has(file), 'Missing a required page: ' + file);
}
