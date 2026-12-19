import assert from 'node:assert/strict';
import { randomBytes, createHmac } from 'node:crypto';
import { appendFile, writeFile } from 'node:fs/promises';
import { setTimeout as wait } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const sha = /^[a-f0-9]{40}$/;
const jobId = /^[A-Za-z0-9_-]{32,128}$/;

function envelope(action, payload, secret) {
  const timestamp = Date.now();
  const nonce = randomBytes(16).toString('hex');
  const body = JSON.stringify(payload);
  const signed = ['gougou-v1', action, timestamp, nonce, body].join('.');
  const signature = createHmac('sha256', secret).update(signed).digest('hex');
  return JSON.stringify({ action, payload: { body, timestamp, nonce, signature } });
}

export async function releaseRequest(env, action, result = {}, fetcher = fetch) {
  const { RELEASE_JOB, RELEASE_SECRET, PUBLIC_GAS_URL, GITHUB_REPOSITORY } = env;
  assert(
    jobId.test(RELEASE_JOB) && typeof RELEASE_SECRET === 'string' && RELEASE_SECRET.length >= 32,
  );
  const params = { ...result, repo: GITHUB_REPOSITORY, jobId: RELEASE_JOB };
  return serviceRequest(PUBLIC_GAS_URL, () => envelope(action, params, RELEASE_SECRET), fetcher);
}

async function serviceRequest(endpoint, body, fetcher) {
  assert(/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(endpoint));
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await wait(attempt * 1000);
    const signal = AbortSignal.timeout(90000);
    let response = await fetcher(endpoint, {
      method: 'POST',
      redirect: 'manual',
      body: body(),
      signal,
      headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
    }).catch(() => null);
    if (!response) continue;
    // 只取回 Content Service 的一次性結果，避免把已簽章要求轉送至其他位置。
    if ([302, 303].includes(response.status)) {
      const next = new URL(response.headers.get('location'));
      assert(
        next.origin === 'https://script.googleusercontent.com' && !next.username && !next.password,
      );
      response = await fetcher(next, { method: 'GET', redirect: 'error', signal }).catch(
        () => null,
      );
    }
    if (!response?.ok) continue;
    const decoded = await response.json().catch(() => null);
    if (decoded?.ok === true) return decoded.data;
    if (decoded?.ok === false && decoded.error?.code !== 'BUSY') break;
  }
  throw new Error('無法確認發布服務的回應。');
}

async function latest(env, head) {
  const repo = env.GITHUB_REPOSITORY;
  assert(/^[\w.-]+\/[\w.-]+$/.test(repo) && sha.test(head) && env.GITHUB_TOKEN);
  const response = await fetch('https://api.github.com/repos/' + repo + '/git/ref/heads/main', {
    headers: {
      Authorization: 'Bearer ' + env.GITHUB_TOKEN,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2026-03-10',
    },
    redirect: 'error',
    signal: AbortSignal.timeout(30000),
  });
  assert(response.ok && (await response.json()).object?.sha === head);
}

function markerUrl(site) {
  const base = new URL(site);
  assert(
    base.protocol === 'https:' && !base.username && !base.password && !base.search && !base.hash,
  );
  return new URL('release.json', base.href.replace(/\/?$/, '/'));
}

export async function verifyWebsite(site, head, fetcher = fetch) {
  assert(sha.test(head));
  const url = markerUrl(site);
  for (let attempt = 0; attempt < 10; attempt++) {
    if (attempt) await wait(5000);
    url.searchParams.set('check', randomBytes(12).toString('hex'));
    const result = await fetcher(url, {
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(12000),
    })
      .then((response) => (response.ok ? response.json() : null))
      .catch(() => null);
    if (result?.commitSha === head) return;
  }
  throw new Error('尚未確認網站已部署正確版本。');
}

function output(env, values) {
  return appendFile(
    env.GITHUB_OUTPUT,
    Object.entries(values)
      .map(([key, value]) => {
        assert(/^[A-Za-z0-9_-]*$/.test(value));
        return key + '=' + value + '\n';
      })
      .join(''),
  );
}

async function report(env, status, commit) {
  const acknowledgment = await releaseRequest(env, 'release.result', {
    status,
    sha: commit || undefined,
  });
  assert(acknowledgment?.received === true);
}

export async function runRelease(command, env = process.env) {
  assert(env.GITHUB_REF === 'refs/heads/main' && sha.test(env.GITHUB_SHA));
  if (command === 'commission') {
    assert(['push', 'workflow_dispatch'].includes(env.GITHUB_EVENT_NAME));
    const snapshot = await serviceRequest(
      env.PUBLIC_GAS_URL,
      () => JSON.stringify({ action: 'commission.status' }),
      fetch,
    );
    assert(typeof snapshot?.open === 'boolean');
    assert(Number.isSafeInteger(snapshot.revision) && snapshot.revision >= 0);
    await appendFile(
      env.GITHUB_ENV,
      'COMMISSION_OPEN=' + snapshot.open + '\nCOMMISSION_REVISION=' + snapshot.revision + '\n',
    );
    return;
  }
  if (command === 'current') {
    await latest(env, env.RELEASE_SHA || env.GITHUB_SHA);
    return;
  }
  assert(env.GITHUB_EVENT_NAME === 'workflow_dispatch' && jobId.test(env.RELEASE_JOB));
  if (command === 'finish') {
    if (env.RELEASE_RESULT !== 'success' || env.PAGES_RESULT !== 'success') {
      await report(env, 'failed', env.SAVED_SHA);
      return;
    }
    try {
      await verifyWebsite(env.SITE_URL, env.RELEASE_SHA);
      await latest(env, env.RELEASE_SHA);
    } catch (error) {
      await report(env, 'failed', env.SAVED_SHA);
      throw error;
    }
    // 回執遺失時只重試相同結果；不得以失敗覆寫已生效的成功回報。
    await report(env, 'deployed', env.SAVED_SHA);
    return;
  }

  assert(env.EXPECTED_SHA === env.GITHUB_SHA);
  markerUrl(env.SITE_URL);
  await latest(env, env.GITHUB_SHA);
  const { prepareArtwork, commitArtwork, pushArtwork } = await import('./release-artwork.mjs');
  if (command === 'prepare') {
    const job = await releaseRequest(env, 'release.claim');
    await output(env, await prepareArtwork(job, env.GITHUB_SHA));
  } else if (command === 'save') {
    const prepared = {
      id: env.WORK_ID,
      fingerprint: env.WORK_FINGERPRINT,
      savedSha: env.PREVIOUS_SHA,
    };
    const head = await commitArtwork(prepared, env.GITHUB_SHA);
    const confirmed = await releaseRequest(env, 'release.check');
    assert(confirmed?.id === prepared.id);
    if (head !== env.GITHUB_SHA) {
      try {
        pushArtwork(env.GITHUB_TOKEN, env.GITHUB_REPOSITORY);
      } catch {
        // git push 可能因網路中斷沒拿到回應。只有遠端已指向同一個 commit 才視為成功。
        await latest(env, head);
      }
    }
    const saved = prepared.savedSha || head;
    await output(env, { head, saved });
    await latest(env, head);
    await report(env, 'saved', saved);
    await writeFile('dist/release.json', JSON.stringify({ commitSha: head }) + '\n');
  } else throw new Error('不支援的發布步驟。');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runRelease(process.argv[2]).catch(() => {
    // 錯誤物件可能含權杖、私人檔名、表單內容或一次性重新導向網址。
    console.error(
      process.argv[2] === 'commission'
        ? '無法取得有效的委託設定，已停止部署。請檢查收件服務並重試。'
        : '作品發布未完成。請檢查此步驟的設定、main 版本和工作狀態。',
    );
    process.exitCode = 1;
  });
}
