import assert from 'node:assert/strict';
import test from 'node:test';
import {
  assertPublicUrl,
  clientSource,
  fetchCredentialed,
  fetchPublic,
  isRestrictedAddress,
  nextLoginFailures,
  RestrictedUrlError,
  topicLooksLikeUrl,
} from '../../core/src/public-url.ts';

test('private and metadata addresses are blocked', () => {
  for (const address of ['127.0.0.1', '10.1.1.1', '172.18.0.6', '192.168.1.1', '169.254.169.254', '::1', '::ffff:127.0.0.1', 'fd00::1']) {
    assert.equal(isRestrictedAddress(address), true, address);
  }
  assert.equal(isRestrictedAddress('1.1.1.1'), false);
  assert.equal(isRestrictedAddress('8.8.8.8'), false);
});

test('public url checks reject internal hosts, userinfo, and plain http for APIs', async () => {
  await assert.rejects(() => assertPublicUrl('https://127.0.0.1/api/auth/login', true), RestrictedUrlError);
  await assert.rejects(() => assertPublicUrl('https://172.18.0.6/api/auth/login', true), RestrictedUrlError);
  await assert.rejects(() => assertPublicUrl('http://169.254.169.254/latest/meta-data/', false), RestrictedUrlError);
  await assert.rejects(() => assertPublicUrl('https://localhost/v1', true), RestrictedUrlError);
  await assert.rejects(() => assertPublicUrl('https://2130706433/', true), RestrictedUrlError);
  await assert.rejects(() => assertPublicUrl('http://1.1.1.1/v1', true), /https/);
  await assert.rejects(() => assertPublicUrl('https://user:pass@1.1.1.1/v1', true), /账号/);
  const allowed = await assertPublicUrl('https://1.1.1.1/v1/chat', true);
  assert.equal(allowed.hostname, '1.1.1.1');
  const image = await assertPublicUrl('http://1.1.1.1/image.png', false);
  assert.equal(image.protocol, 'http:');
});

test('topics that are urls or base64 urls are rejected', () => {
  assert.equal(topicLooksLikeUrl('http://172.18.0.6/api/auth/login'), true);
  assert.equal(topicLooksLikeUrl('T308aHR0cDovLzE3Mi4xOC4wLjYvdjE~hw23l'), true);
  assert.equal(topicLooksLikeUrl('云服务器开户与充值'), false);
  assert.equal(topicLooksLikeUrl('i25316-shape-default'), false);
});

test('login failures lock on the eighth attempt inside the window', () => {
  const start = Date.parse('2026-11-01T00:00:00.000Z');
  let state = nextLoginFailures(null, start);
  for (let attempt = 2; attempt <= 7; attempt += 1) {
    state = nextLoginFailures(state, start + attempt);
    assert.equal(state.lockedUntil, null);
  }
  state = nextLoginFailures(state, start + 8);
  assert.equal(state.failures, 8);
  assert.ok(state.lockedUntil);
  const later = nextLoginFailures(state, start + 16 * 60 * 1000);
  assert.equal(later.failures, 1);
  assert.equal(later.lockedUntil, null);
});

test('client source uses the first public address', () => {
  assert.equal(clientSource('172.18.0.1, 1.2.3.4', '172.18.0.1'), '1.2.3.4');
  assert.equal(clientSource('172.18.0.1', '10.0.0.1'), 'local');
});

test('credentialed fetches refuse redirects and public fetches recheck each hop', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/secret' } }));
  await assert.rejects(() => fetchCredentialed('https://1.1.1.1/v1', { headers: { authorization: 'Bearer secret' } }), /不能跳转/);
  await assert.rejects(() => fetchPublic('https://1.1.1.1/image.png'), RestrictedUrlError);
});
