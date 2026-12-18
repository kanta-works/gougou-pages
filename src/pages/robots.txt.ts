import type { APIRoute } from 'astro';
import { home } from '../data/site';

export const GET: APIRoute = ({ site }) => {
  const rules = site
    ? `Allow: /\nSitemap: ${new URL(home + 'sitemap-index.xml', site)}`
    : 'Disallow: /';
  return new Response(`User-agent: *\n${rules}\n`, {
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  });
};
