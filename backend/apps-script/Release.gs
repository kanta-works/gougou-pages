// GitHub App 僅用於讀取 main 的版本及觸發 Pages。寫入由 main 的 Actions 工作完成。
function releaseRepo_() {
  const repo = setting_('GITHUB_REPOSITORY');
  requireValue_(
    /^[a-zA-Z0-9_-]+\/[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(repo),
    '發布倉庫設定不正確。',
    'CONFIG',
  );
  return repo;
}

function releaseGitHub_(path, token, body) {
  const response = UrlFetchApp.fetch('https://api.github.com/' + path, {
    method: body ? 'post' : 'get',
    headers: {
      Authorization: 'Bearer ' + token,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2026-03-10',
    },
    ...(body ? { contentType: 'application/json', payload: JSON.stringify(body) } : {}),
    muteHttpExceptions: true,
    followRedirects: false,
  });
  const status = response.getResponseCode();
  requireValue_(
    status >= 200 && status < 300,
    'GitHub 未確認發布要求，請檢查倉庫及工作流程權限。',
    'GITHUB',
  );
  return response.getContentText() ? JSON.parse(response.getContentText()) : {};
}

function checkReleaseConfig_() {
  const repo = releaseRepo_();
  const app = setting_('GITHUB_APP_ID');
  const installation = setting_('GITHUB_INSTALLATION_ID');
  requireValue_(
    /^\d+$/.test(app) &&
      /^\d+$/.test(installation) &&
      setting_('GITHUB_PRIVATE_KEY') &&
      setting_('RELEASE_SECRET').length >= 32,
    '發布設定不完整。',
    'CONFIG',
  );
  return { repo, app, installation };
}

function pagesAccess_() {
  const { repo, app, installation } = checkReleaseConfig_();
  const now = Math.floor(Date.now() / 1000);
  const encode = (value) => Utilities.base64EncodeWebSafe(value).replace(/=+$/, '');
  const header = encode(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claims = encode(JSON.stringify({ iat: now - 60, exp: now + 540, iss: app }));
  const content = header + '.' + claims;
  let pem = setting_('GITHUB_PRIVATE_KEY').replace(/\\n/g, '\n');
  // GitHub 下載的 PKCS#1 需要先重新封裝為 Apps Script 可讀取的 PKCS#8。
  if (pem.includes('BEGIN RSA PRIVATE KEY')) {
    const pki = Forge_.pki;
    pem = pki.privateKeyInfoToPem(
      pki.wrapRsaPrivateKey(pki.privateKeyToAsn1(pki.privateKeyFromPem(pem))),
    );
  }
  const jwt = content + '.' + encode(Utilities.computeRsaSha256Signature(content, pem));
  const installationToken = releaseGitHub_(
    'app/installations/' + installation + '/access_tokens',
    jwt,
    {
      repositories: [repo.split('/')[1]],
      permissions: { actions: 'write', contents: 'read' },
    },
  );
  requireValue_(
    typeof installationToken.token === 'string' &&
      installationToken.token &&
      Date.parse(installationToken.expires_at) > Date.now() + 60000,
    '無法取得發布授權。',
    'GITHUB',
  );
  return { root: 'repos/' + repo + '/', token: installationToken.token };
}

// 開關只觸發一般建置。由 runner 讀取最新狀態，不傳送可覆蓋設定的工作參數。
function dispatchCommission_() {
  const { root, token } = pagesAccess_();
  releaseGitHub_(root + 'actions/workflows/pages.yml/dispatches', token, { ref: 'main' });
}

function dispatchRelease_(jobId) {
  requireValue_(/^[A-Za-z0-9_-]{32,128}$/.test(jobId), '發布工作編號無效。', 'CONFIG');
  const { root, token } = pagesAccess_();
  const ref = releaseGitHub_(root + 'git/ref/heads/main', token);
  requireValue_(
    ref.object && /^[0-9a-f]{40}$/.test(ref.object.sha),
    '無法確認發布版本。',
    'GITHUB',
  );
  releaseGitHub_(root + 'actions/workflows/pages.yml/dispatches', token, {
    ref: 'main',
    inputs: { release_job: jobId, expected_sha: ref.object.sha },
  });
}

function releaseVerify_(action, payload) {
  const denied = '作品發布授權無效。';
  const secret = setting_('RELEASE_SECRET');
  const { body, timestamp, nonce, signature } = payload;
  requireValue_(
    secret.length >= 32 &&
      ['release.claim', 'release.check', 'release.result'].includes(action) &&
      typeof body === 'string' &&
      body.length <= 2048 &&
      Number.isSafeInteger(timestamp) &&
      Math.abs(timestamp - Date.now()) <= 180000 &&
      typeof nonce === 'string' &&
      /^[a-f0-9]{32}$/.test(nonce),
    denied,
    'FORBIDDEN',
  );
  const signed = ['gougou-v1', action, timestamp, nonce, body].join('.');
  const hmac = Utilities.computeHmacSha256Signature(signed, secret, Utilities.Charset.UTF_8)
    .map((b) => (b & 255).toString(16).padStart(2, '0'))
    .join('');
  requireValue_(equal_(signature, hmac), denied, 'FORBIDDEN');
  const request = JSON.parse(body);
  requireValue_(
    request.repo === releaseRepo_() &&
      typeof request.jobId === 'string' &&
      /^[A-Za-z0-9_-]{32,128}$/.test(request.jobId),
    denied,
    'FORBIDDEN',
  );

  // 快取可能提前失效。持久化有效期內的 nonce，額滿時拒收而不淘汰有效紀錄。
  lock_(() => {
    const props = PropertiesService.getScriptProperties();
    const used = JSON.parse(props.getProperty('RELEASE_NONCES') || '{}');
    for (const old of Object.keys(used)) if (used[old] < Date.now()) delete used[old];
    requireValue_(!used[nonce] && Object.keys(used).length < 128, denied, 'FORBIDDEN');
    used[nonce] = timestamp + 180000;
    props.setProperty('RELEASE_NONCES', JSON.stringify(used));
  });
  return request;
}

function releaseAction_(action, payload) {
  const { jobId, status, sha } = releaseVerify_(action, payload);
  if (action === 'release.result') {
    requireValue_(
      ['saved', 'failed', 'deployed'].includes(status) &&
        ((sha === undefined && status === 'failed') ||
          (typeof sha === 'string' && /^[a-f0-9]{40}$/.test(sha))),
      '發布結果格式不正確。',
    );
    const result = { status, sha };
    if (status === 'failed') result.message = '作品發布未完成，請檢查 GitHub Actions 後重試。';
    finishRelease_(jobId, result);
    return { received: true };
  }
  const job = claimRelease_(jobId);
  // 建置可能耗時數分鐘，提交前再次確認有效期、目前工作和原核准者的權限。
  if (action === 'release.check') return { id: job.id };
  const output = {
    id: job.id,
    title: job.title,
    imageAlt: job.imageAlt,
    order: job.order,
    exists: job.exists,
    operation: job.operation,
  };
  if (job.savedSha) output.savedSha = job.savedSha;
  // 僅使用已核准工作中的檔案 ID，絕不使用來自 runner 的任意檔案參數。
  else if (job.operation === 'publish' && job.fileId) {
    const file = safeFile_('works', job.fileId);
    requireValue_(file.getSize() <= 5 * 1024 * 1024, '作品檔案過大。');
    const bytes = file.getBlob().getBytes();
    const hash = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, bytes)
      .map((b) => (b & 255).toString(16).padStart(2, '0'))
      .join('');
    requireValue_(equal_(job.sha256, hash), '作品圖片已變更，請重新確認。', 'CONFLICT');
    output.image = { data: Utilities.base64Encode(bytes), sha256: hash };
  }
  return output;
}
