import defaults from './commission.json';
import { configured, loginOnly } from '../services/api';

// 僅供 Astro 建置時讀取。兩個公開頁面與工作桌的部署識別檔共用同一份快照。
const { COMMISSION_OPEN: flag, COMMISSION_REVISION: version } = process.env;
if (typeof defaults.open !== 'boolean') throw new Error('委託開關 open 需要填入 true 或 false。');
const snapshot = configured && (flag !== undefined || version !== undefined);
if (
  snapshot &&
  ((flag !== 'true' && flag !== 'false') ||
    !/^(0|[1-9]\d*)$/.test(version ?? '') ||
    !Number.isSafeInteger(Number(version)))
) {
  throw new Error('請提供有效的委託開關與版本。');
}

export default {
  ...defaults,
  open: !loginOnly && (snapshot ? flag === 'true' : defaults.open),
  revision: snapshot ? Number(version) : 0,
};
