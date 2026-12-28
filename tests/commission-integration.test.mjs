import assert from 'node:assert/strict';
import test from 'node:test';
import sharp from 'sharp';
import {
  openService,
  rows,
  attachments,
  letter,
  image,
  pngAtSize,
} from './helpers/commission-isolation.mjs';

function state(env, count, files, notifications) {
  assert.equal(rows(env).length, count);
  assert.equal(attachments(env).filter((file) => !file.trashed).length, files);
  assert.equal(env.sent.length, notifications);
  for (const attempt of env.sent) {
    assert.equal(
      String(attempt.payload.chat_id),
      '111',
      'Only the separately designated recipient receives notifications',
    );
    assert.equal(String(attempt.payload.protect_content), 'true');
    assert(attempt.receipts.length > 0, 'Persist before notifying');
  }
}
function accepted(env, payload) {
  const result = env.call('requests.submit', payload);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(Object.keys(result.data), ['receipt']);
  assert.match(result.data.receipt, /^GG-[\w-]{20}$/);
  const detail = env.admin('requests.get', result.data);
  assert.equal(detail.ok, true);
  assert.equal(detail.data.details, payload.details);
  assert.equal(detail.data.contact, payload.contact);
  if (payload.image) {
    assert.deepEqual(detail.data.image, payload.image);
    const stored = rows(env).find((row) => row.receipt === result.data.receipt);
    const file = env.items.get(stored.image.id);
    assert.equal(file.getSharingAccess(), 'PRIVATE');
    assert.equal(file.parent.getId(), env.props.REQUESTS_FOLDER_ID);
    assert(file.getName().startsWith(result.data.receipt + '.'));
    assert.deepEqual(
      Buffer.from(file.getBlob().getBytes()),
      Buffer.from(payload.image.data, 'base64'),
    );
  }
  return result;
}

test('P1 isolation: two independently authenticated administrators manage; third identity cannot read private content', () => {
  const env = openService();
  const result = accepted(env, letter({ image: image() }));
  for (const [index, token] of env.tokens.entries()) {
    assert.equal(env.call('auth.session', {}, token).ok, true);
    assert.equal(env.admin('requests.get', result.data, token).ok, true);
    assert.equal(
      env.admin(
        'requests.update',
        {
          ...result.data,
          revision: index + 1,
          status: index ? '已接案' : '洽談中',
        },
        token,
      ).ok,
      true,
    );
  }
  const denied = env.login('333');
  assert.equal(denied.error.code, 'FORBIDDEN');
  for (const action of ['list', 'get', 'update', 'delete']) {
    const response = env.call('admin.requests.' + action, result.data);
    assert.equal(response.error.code, 'AUTH');
    assert(!JSON.stringify(response).includes('Synthetic private commission'));
  }
  state(env, 1, 1, 1);
});

test('P1 isolation: no-image receipt, duplicate retry and retry after closing persist once and notify once', () => {
  const env = openService(),
    payload = letter();
  const result = accepted(env, payload);
  assert.deepEqual(env.call('requests.submit', payload), result);
  assert.equal(env.admin('commission.set', { open: false, revision: 1 }).ok, true);
  assert.deepEqual(env.call('requests.submit', payload), result);
  assert.equal(rows(env)[0].notification.status, 'sent');
  state(env, 1, 0, 1);
});

test('P1 isolation: exact 5 MiB decodable PNG is preserved byte-for-byte through storage and notification', async () => {
  const bytes = pngAtSize(5 * 1024 * 1024);
  assert.equal(bytes.length, 5242880);
  assert.equal((await sharp(bytes).metadata()).width, 1);
  await sharp(bytes).raw().toBuffer();
  const env = openService();
  const result = accepted(env, letter({ image: image(bytes) }));
  assert.equal(rows(env)[0].notification.status, 'sent');
  assert.deepEqual(Buffer.from(env.sent[0].payload.document.getBytes()), bytes);
  assert(env.sent[0].payload.caption.includes(result.data.receipt));
  state(env, 1, 1, 1);
});

test('P1 isolation: valid PNG above limit by one byte and missing consent leave no records or attachments', async () => {
  const bytes = pngAtSize(5242881);
  await sharp(bytes).raw().toBuffer();
  for (const payload of [
    letter({ image: image(bytes) }),
    letter({ image: image(), consent: false }),
  ]) {
    const env = openService();
    assert.equal(env.call('requests.submit', payload).error.code, 'VALIDATION');
    state(env, 0, 0, 0);
    assert.equal(attachments(env).length, 0);
  }
});

test('P1 isolation: closing while filling rejects without writing or uploading', () => {
  const env = openService(),
    payload = letter({ image: image() });
  env.admin('commission.set', { open: false, revision: 1 });
  assert.equal(env.call('requests.submit', payload).error.code, 'CLOSED');
  state(env, 0, 0, 0);
  assert.equal(attachments(env).length, 0);
});

test('P1 isolation: closing during upload trashes only the rejected temporary attachment', () => {
  const env = openService(),
    other = letter({ image: image() });
  const retained = accepted(env, other);
  env.hooks.upload = () => env.admin('commission.set', { open: false, revision: 1 });
  assert.equal(env.call('requests.submit', letter({ image: image() })).error.code, 'CLOSED');
  state(env, 1, 1, 1);
  assert.equal(attachments(env).filter((file) => file.trashed).length, 1);
  assert.deepEqual(env.admin('requests.get', retained.data).data.image, other.image);
});

test('P1 isolation: notification failure preserves original and retry does not resend', () => {
  const env = openService(),
    payload = letter({ image: image() });
  env.hooks.notify = () => ({
    getResponseCode: () => 403,
    getContentText: () => '{"ok":false}',
  });
  const result = accepted(env, payload);
  assert.equal(rows(env)[0].notification.status, 'failed');
  assert.deepEqual(env.call('requests.submit', payload), result);
  state(env, 1, 1, 1);
});

test('P1 isolation: cleanup validates ownership, deletes one case, prevents resurrection and preserves another case', () => {
  const env = openService(),
    payload = letter({ image: image() });
  const first = accepted(env, payload),
    second = accepted(env, letter({ image: image() }));
  const [firstFile, secondFile] = attachments(env);
  firstFile.shared = true;
  assert.equal(env.admin('requests.delete', { ...first.data, revision: 1 }).error.code, 'CONFIG');
  state(env, 2, 2, 2);
  firstFile.shared = false;
  const removed = env.admin('requests.delete', { ...first.data, revision: 1 }, env.tokens[1]);
  assert.deepEqual(removed.data, { deleted: true, attachmentTrashed: true });
  assert(firstFile.trashed);
  assert(!secondFile.trashed);
  assert.equal(env.call('requests.submit', payload).error.code, 'CONFLICT');
  assert.equal(env.admin('requests.get', second.data).ok, true);
  state(env, 1, 1, 2);
});
