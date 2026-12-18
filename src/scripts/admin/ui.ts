export const get = <T extends HTMLElement = HTMLElement>(id: string) =>
  document.getElementById(id) as T;
export const button = (id: string) => get<HTMLButtonElement>(id);
export function explain(error: unknown) {
  return error instanceof Error ? error.message : '操作未完成，請稍後再試。';
}
let dismiss: number;
export function notice(text: string) {
  get('notice').textContent = text;
  clearTimeout(dismiss);
  dismiss = window.setTimeout(() => (get('notice').textContent = ''), 6500);
}
export type ImageData = { type: string; data: string };
export function source(value: ImageData) {
  if (
    !['image/png', 'image/jpeg', 'image/webp'].includes(value.type) ||
    typeof value.data !== 'string'
  )
    throw new Error('無法顯示這張圖片。');
  return 'data:' + value.type + ';base64,' + value.data;
}
