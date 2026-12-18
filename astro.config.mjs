import { defineConfig } from 'astro/config';
import sitemap from '@astrojs/sitemap';

// A complete deployment URL covers both a custom host and a Pages project subpath.
const address = process.env.SITE_URL?.trim();
const target = address ? new URL(address) : undefined;
if (
  target &&
  (!/^https?:$/.test(target.protocol) ||
    target.search ||
    target.hash ||
    target.username ||
    target.password)
) {
  throw new Error('SITE_URL must be an HTTP(S) site URL, without credentials, query or fragment.');
}

export default defineConfig({
  site: target?.origin,
  base: target?.pathname ?? '/',
  output: 'static',
  trailingSlash: 'always',
  integrations: target
    ? [sitemap({ filter: (page) => !new URL(page).pathname.endsWith('/admin/') })]
    : [],
  devToolbar: { enabled: false },
});
