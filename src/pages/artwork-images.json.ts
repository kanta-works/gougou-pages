import type { APIRoute } from 'astro';
import { getPortfolio } from '../data/works';

// 與首頁作品集及獨立作品頁使用同一份清單。
export const GET: APIRoute = async () => {
  const { works } = await getPortfolio();
  return Response.json(Object.fromEntries(works.map((work) => [work.id, work.data.image.src])));
};
