import { defineConfig } from 'astro/config';

// 原型用獨立的入口和輸出目錄，網站的 dist 不會含有模擬登入。
export default defineConfig({
  srcDir: './prototype',
  outDir: './artifacts/prototype',
  cacheDir: './node_modules/.astro-prototype',
  output: 'static',
  trailingSlash: 'always',
  devToolbar: { enabled: false },
});
