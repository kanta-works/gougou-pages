import type { APIRoute } from 'astro';
import { getWorks } from '../data/works';

// 工作桌可能比剛部署的圖片版本更舊。只提供已公開的作品網址。
export const GET: APIRoute = async () =>
  Response.json(
    Object.fromEntries((await getWorks()).map((work) => [work.id, work.data.image.src])),
  );
