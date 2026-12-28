import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { startGalleryServer } from './gallery-static-server.mjs';

// Use an explicitly supplied, already installed Playwright; never install dependencies here.
const playwright = await import(pathToFileURL(process.env.QA_PLAYWRIGHT_MODULE).href);
const root = path.resolve(process.argv[2] ?? 'dist');
const output = path.resolve(process.argv[3]);
assert(
  !output.startsWith(process.cwd() + path.sep),
  'Keep browser evidence outside the repository',
);
const base = process.argv[4] ?? '/';
await mkdir(output, { recursive: true });
const server = await startGalleryServer(root, base);
const results = [];
const artifacts = [];
let failed = false;

async function check(label, run) {
  try {
    const detail = await run();
    results.push({ label, status: 'PASS', detail });
    console.log('PASS', label);
  } catch (error) {
    failed = true;
    results.push({ label, status: 'FAIL', error: error.stack });
    console.log('FAIL', label, error.message);
  }
}

async function healthy(page) {
  const state = await page.evaluate(() => ({
    title: document.title,
    url: location.href,
    text: document.body.innerText.slice(0, 300),
    width: innerWidth,
    scrollWidth: document.documentElement.scrollWidth,
    overlays: document.querySelectorAll('vite-error-overlay, astro-error-overlay').length,
  }));
  assert(state.title && state.text.length > 15);
  assert.equal(state.overlays, 0);
  assert(state.scrollWidth <= state.width + 1, `Horizontal overflow: ${JSON.stringify(state)}`);
  return state;
}

async function swipe(page, dx, dy) {
  // Portable DOM touch events exercise site gesture logic; this is not physical touch hardware.
  await page.locator('.lightbox').evaluate(
    (box, { dx, dy }) => {
      const touch = (x, y) => ({ identifier: 1, target: box, clientX: x, clientY: y });
      for (const [type, touches, changed] of [
        ['touchstart', [touch(200, 250)], [touch(200, 250)]],
        ['touchend', [], [touch(200 + dx, 250 + dy)]],
      ]) {
        const event = new Event(type, { bubbles: true });
        Object.defineProperties(event, {
          touches: { value: touches },
          changedTouches: { value: changed },
        });
        box.dispatchEvent(event);
      }
    },
    { dx, dy },
  );
}

try {
  for (const engine of ['chromium', 'webkit']) {
    const browser = await playwright[engine].launch({
      headless: true,
      ...(engine === 'chromium' && process.env.QA_CHROMIUM_EXECUTABLE
        ? { executablePath: process.env.QA_CHROMIUM_EXECUTABLE }
        : {}),
    });
    try {
      for (const width of [320, 390, 1440]) {
        const prefix = `${engine}-${width}`;
        const context = await browser.newContext({
          viewport: { width, height: width === 1440 ? 900 : width === 320 ? 640 : 844 },
          hasTouch: width < 500,
          colorScheme: 'light',
          serviceWorkers: 'block',
        });
        const external = [],
          errors = [],
          network = [];
        await context.route('**/*', (route) => {
          const request = route.request();
          if (new URL(request.url()).origin === server.origin) return route.continue();
          external.push({ url: request.url(), method: request.method() });
          return route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
        });
        const page = await context.newPage();
        page.setDefaultTimeout(7000);
        page.on('console', (message) => {
          if (['error', 'warning'].includes(message.type()))
            errors.push({ type: message.type(), text: message.text() });
        });
        page.on('pageerror', (error) => errors.push({ type: 'pageerror', text: error.message }));
        page.on('response', (response) =>
          network.push({ url: response.url(), status: response.status() }),
        );
        page.on('requestfailed', (request) =>
          errors.push({
            type: 'requestfailed',
            url: request.url(),
            text: request.failure()?.errorText,
          }),
        );
        const shot = async (name) => {
          const file = `${prefix}-${name}.png`;
          await page.screenshot({ path: path.join(output, file), fullPage: name !== 'viewer' });
          artifacts.push(file);
        };
        try {
          await check(prefix + ' identity-grid', async () => {
            assert.equal((await page.goto(server.origin + base)).status(), 200);
            await page.locator('.views:not([hidden])').waitFor();
            assert.equal(await page.locator('#gallery a').count(), 7);
            assert.equal(await page.locator('#gallery').getAttribute('data-layout'), 'grid');
            await page.locator('#gallery').scrollIntoViewIfNeeded();
            await shot('grid');
            return { version: browser.version(), ...(await healthy(page)) };
          });
          await check(prefix + ' list-keyboard-history-focus', async () => {
            await page.getByRole('button', { name: '清單顯示' }).click();
            assert.equal(await page.locator('#gallery').getAttribute('data-layout'), 'list');
            assert.equal(
              await page.getByRole('button', { name: '清單顯示' }).getAttribute('aria-pressed'),
              'true',
            );
            await shot('list');
            await healthy(page);
            const first = page.locator('#gallery a').first();
            await first.focus();
            const id = await first.getAttribute('id');
            const before = await page.evaluate(() => ({ y: scrollY, length: history.length }));
            await page.keyboard.press('Enter');
            await page.locator('#viewer[open]').waitFor();
            assert(
              await page
                .locator('#viewer')
                .evaluate((dialog) => dialog.contains(document.activeElement)),
            );
            const firstURL = page.url();
            await page.keyboard.press('Tab');
            assert(
              await page
                .locator('#viewer')
                .evaluate((dialog) => dialog.contains(document.activeElement)),
            );
            assert.equal(
              await page.evaluate(() => document.activeElement.getAttribute('data-step')),
              '-1',
            );
            const focusSequence = [];
            for (let i = 0; i < 5; i++) {
              await page.keyboard.press('Tab');
              const focus = await page.evaluate(() => ({
                inPage: document.hasFocus(),
                tag: document.activeElement.tagName,
                label: document.activeElement.getAttribute('aria-label'),
                inViewer: document.querySelector('#viewer').contains(document.activeElement),
              }));
              focusSequence.push(focus);
              // Native Tab may visit browser chrome; it must never focus the inert background.
              assert(focus.inViewer || (!focus.inPage && focus.tag === 'BODY'));
            }
            if (!(await page.evaluate(() => document.hasFocus()))) await page.keyboard.press('Tab');
            await page.keyboard.press('ArrowRight');
            assert.notEqual(page.url(), firstURL);
            assert.equal((await page.locator('#number').innerText()).trim(), '2 / 7');
            await page.keyboard.press('ArrowLeft');
            assert.equal(page.url(), firstURL);
            assert.equal(await page.evaluate(() => history.length), before.length + 1);
            await shot('viewer');
            await page.keyboard.press('Escape');
            await page.locator('#viewer[open]').waitFor({ state: 'hidden' });
            assert.equal(await page.evaluate(() => document.activeElement.id), id);
            assert(Math.abs((await page.evaluate(() => scrollY)) - before.y) < 4);
            await first.click();
            await page.goBack();
            await page.locator('#viewer[open]').waitFor({ state: 'hidden' });
            assert.equal(await page.evaluate(() => document.activeElement.id), id);
            await page.goForward();
            await page.locator('#viewer[open]').waitFor();
            await page.locator('#viewer .close').click();
            await page.locator('#viewer[open]').waitFor({ state: 'hidden' });
            return {
              restoredFocus: id,
              restoredScroll: before.y,
              historyEntryCount: 1,
              focusSequence,
            };
          });
          await check(prefix + ' direct-seven-return', async () => {
            const links = await page
              .locator('#gallery a')
              .evaluateAll((links) => links.map((a) => ({ id: a.id, href: a.href })));
            for (const link of links) {
              assert.equal((await page.goto(link.href)).status(), 200);
              await page.locator('#full').evaluate((img) => img.decode());
              assert(await page.locator('#full').evaluate((img) => img.naturalWidth > 0));
              await healthy(page);
              const returnTo = await page.locator('.close').getAttribute('href');
              assert.equal(returnTo, base + '#' + link.id);
            }
            await page.keyboard.press('Escape');
            await page.waitForURL('**/#work-adventure');
            return { directPages: links.map((link) => link.id), close: page.url() };
          });
          await check(prefix + ' touch-and-scroll', async () => {
            await page.goto(server.origin + base);
            await page.locator('#gallery a').first().click();
            await page.locator('#viewer[open]').waitFor();
            const first = page.url();
            await swipe(page, -110, 10);
            assert.notEqual(page.url(), first);
            await swipe(page, 110, 10);
            assert.equal(page.url(), first);
            await swipe(page, 12, -130);
            assert.equal(page.url(), first, 'Vertical gesture must not change artwork');
            await page.keyboard.press('Escape');
            await page.locator('#viewer[open]').waitFor({ state: 'hidden' });
            await page.evaluate(() => scrollTo(0, 0));
            await page.mouse.wheel(0, 500);
            await page.waitForFunction(() => scrollY > 20);
            return {
              gesture: 'synthetic touchstart/touchend',
              verticalScroll: await page.evaluate(() => scrollY),
            };
          });
          await check(prefix + ' reduced-motion', async () => {
            await page.emulateMedia({ reducedMotion: 'reduce' });
            await page.goto(server.origin + base);
            await page.locator('.views:not([hidden])').waitFor();
            const motion = await page.evaluate(() => ({
              reduce: matchMedia('(prefers-reduced-motion: reduce)').matches,
              animations: document.getAnimations().filter((a) => a.playState === 'running').length,
              footer: [...document.querySelectorAll('footer img')]
                .filter((img) => getComputedStyle(img).display !== 'none')
                .map((img) => img.getAttribute('src')),
            }));
            assert(motion.reduce);
            assert.equal(motion.animations, 0);
            assert(!motion.footer.some((src) => src.endsWith('.gif')));
            await shot('reduced-motion');
            return motion;
          });
          await check(prefix + ' original-colors-contrast', async () => {
            await page.goto(server.origin + base);
            await page.getByRole('button', { name: '清單顯示' }).click();
            const colors = await page.evaluate(() => {
              const css = getComputedStyle(document.documentElement);
              return {
                paper: css.getPropertyValue('--paper').trim(),
                ink: css.getPropertyValue('--ink').trim(),
                caption: getComputedStyle(document.querySelector('.caption')).color,
                inactive: getComputedStyle(document.querySelector('[data-mode="grid"]')).color,
                focus: css.getPropertyValue('--focus').trim(),
                night: css.getPropertyValue('--night').trim(),
                darkReader: Boolean(document.querySelector('.darkreader, [data-darkreader-mode]')),
              };
            });
            assert.equal(colors.darkReader, false);
            assert.equal(colors.paper, '#fff8e9');
            assert.equal(colors.ink, '#502513');
            const luminance = (color) => {
              const values = color.startsWith('#')
                ? color
                    .slice(1)
                    .match(/../g)
                    .map((v) => parseInt(v, 16))
                : color
                    .match(/[\d.]+/g)
                    .slice(0, 3)
                    .map(Number);
              const rgb = values
                .map((v) => v / 255)
                .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
              return rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
            };
            const ratio = (a, b) =>
              (Math.max(luminance(a), luminance(b)) + 0.05) /
              (Math.min(luminance(a), luminance(b)) + 0.05);
            const contrast = {
              body: ratio(colors.ink, colors.paper),
              caption: ratio(colors.caption, colors.paper),
              inactiveControl: ratio(colors.inactive, colors.paper),
              focus: ratio(colors.focus, colors.paper),
              viewer: ratio(colors.paper, colors.night),
            };
            assert(contrast.body >= 4.5 && contrast.caption >= 4.5 && contrast.viewer >= 4.5);
            assert(contrast.inactiveControl >= 3 && contrast.focus >= 3);
            return { colors, contrast };
          });
          await check(prefix + ' text-200-percent', async () => {
            await page.goto(server.origin + base);
            await page.getByRole('button', { name: '清單顯示' }).click();
            await page.evaluate(() => {
              const sizes = [...document.querySelectorAll('body, body *')].map((el) => [
                el,
                parseFloat(getComputedStyle(el).fontSize),
              ]);
              for (const [el, size] of sizes)
                if (el instanceof HTMLElement) el.style.fontSize = size * 2 + 'px';
            });
            await shot('text-200');
            const state = await healthy(page);
            const overlaps = await page.evaluate(() => {
              const a = document.querySelector('#gallery-title').getBoundingClientRect();
              const b = document.querySelector('.views').getBoundingClientRect();
              return a.right > b.left && a.bottom > b.top && b.bottom > a.top;
            });
            assert(!overlaps, 'Enlarged gallery title overlaps view controls');
            await page.locator('#gallery a').first().click();
            await page.locator('#viewer[open]').waitFor();
            await page.locator('#viewer .close').click();
            return state;
          });
          await check(prefix + ' retired-routes', async () => {
            for (const route of ['works/wave', 'works/wave/', 'works/rest', 'works/rest/']) {
              const response = await page.goto(server.origin + base + route);
              assert.equal(response.status(), 404);
              assert.equal(response.request().redirectedFrom(), null);
              assert.equal(await page.locator('link[rel="canonical"]').count(), 0);
              assert.equal(
                await page.locator('meta[name="robots"]').getAttribute('content'),
                'noindex, follow',
              );
              await page.locator('main img').evaluate((img) => img.decode());
              await healthy(page);
              await page.getByRole('link', { name: '回去看作品' }).click();
              await page.waitForURL(server.origin + base);
              assert.equal(await page.locator('#gallery a').count(), 7);
            }
            await page.goto(server.origin + base + 'works/rest/');
            await shot('404');
          });
          await check(prefix + ' console-network', async () => {
            const unexpected = errors.filter(
              (e) => !/404|aborted|cancelled|canceled/i.test(e.text),
            );
            assert.deepEqual(unexpected, []);
            assert(
              network.every(
                (r) => r.status < 400 || /\/works\/(wave|rest)\/?$/.test(new URL(r.url).pathname),
              ),
            );
            assert(
              external.every((r) => r.method === 'GET' && new URL(r.url).hostname === 'api.ivr.fi'),
            );
            return { externalRequestsReplaced: external.length, errors, responses: network.length };
          });
        } finally {
          await writeFile(
            path.join(output, prefix + '-network.json'),
            JSON.stringify({ errors, external, network }, null, 2),
          );
          await context.close();
        }

        await check(prefix + ' no-javascript', async () => {
          const nojs = await browser.newContext({
            viewport: { width, height: 844 },
            javaScriptEnabled: false,
            serviceWorkers: 'block',
          });
          const outbound = [];
          await nojs.route('**/*', (route) => {
            if (new URL(route.request().url()).origin === server.origin) return route.continue();
            outbound.push(route.request().url());
            return route.fulfill({ status: 200, body: '' });
          });
          const p = await nojs.newPage();
          try {
            await p.goto(server.origin + base);
            assert(await p.locator('.views').isHidden());
            await p.locator('#gallery a').first().click();
            await p.locator('#full').evaluate((img) => img.decode());
            assert(await p.locator('#full').evaluate((img) => img.naturalWidth > 0));
            await p.getByRole('link', { name: '下一張' }).click();
            assert(p.url().endsWith('/works/glasses/'));
            await p.getByRole('link', { name: '關閉作品' }).click();
            assert(p.url().endsWith('/#work-glasses'));
            for (const route of ['works/wave', 'works/wave/', 'works/rest', 'works/rest/']) {
              assert.equal((await p.goto(server.origin + base + route)).status(), 404);
              await p.getByRole('link', { name: '回去看作品' }).click();
              assert.equal(await p.locator('#gallery a').count(), 7);
            }
            await p.goto(server.origin + base + 'commission/');
            const form = await p.locator('#request').count();
            if (form) {
              assert(await p.locator('#fields').evaluate((fieldset) => fieldset.disabled));
              assert(await p.locator('#nickname').isDisabled());
              assert(await p.locator('#submit').isDisabled());
              assert(await p.locator('noscript').isVisible());
              const before = server.requests.length;
              await p.keyboard.press('Tab');
              await p.keyboard.press('Enter');
              assert(!server.requests.slice(before).some((r) => r.method !== 'GET'));
            }
            await healthy(p);
            const file = prefix + '-nojs-commission.png';
            await p.screenshot({ path: path.join(output, file), fullPage: true });
            artifacts.push(file);
            assert.deepEqual(outbound, []);
            return { formPresent: Boolean(form), disabledSubmit: Boolean(form), outbound };
          } finally {
            await nojs.close();
          }
        });
      }
    } finally {
      await browser.close();
    }
  }
} finally {
  await server.close();
  await writeFile(
    path.join(output, 'results.json'),
    JSON.stringify({ root, base, results, artifacts, requests: server.requests }, null, 2),
  );
}
if (failed) process.exitCode = 1;
