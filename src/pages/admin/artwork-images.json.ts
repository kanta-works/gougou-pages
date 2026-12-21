import type { APIRoute } from 'astro';
import { getWorks } from '../../data/works';

// 工作桌重新整理時也要取得最新的封面及肖像。只提供已公開的圖片網址。
export const GET: APIRoute = async () =>
  Response.json(
    Object.fromEntries((await getWorks()).map((work) => [work.id, work.data.image.src])),
  );
