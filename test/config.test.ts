import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AuthProvider, authHeaders, cookieHeader, loadConfig, loadSettings } from '../src/config.js';
import { extractElementId } from '../src/client/ids.js';

test('MILANOTE_BASE_URL: only an https milanote.com origin is accepted (the cookie is sent to this address)', () => {
  assert.equal(loadSettings({}).baseUrl, 'https://app.milanote.com');
  assert.equal(loadSettings({ MILANOTE_BASE_URL: 'https://app.milanote.com/' }).baseUrl, 'https://app.milanote.com');
  assert.throws(() => loadSettings({ MILANOTE_BASE_URL: 'https://evil.example' }), /refused/);
  assert.throws(() => loadSettings({ MILANOTE_BASE_URL: 'http://app.milanote.com' }), /refused/);
  assert.throws(() => loadSettings({ MILANOTE_BASE_URL: 'https://milanote.com.evil.example' }), /refused/);
  assert.throws(() => loadSettings({ MILANOTE_TIMEOUT_MS: 'abc' }), /number/);
  assert.equal(loadSettings({ MILANOTE_AUTO_REFRESH: '0' }).autoRefresh, false);
});

test('lazy session: the server starts without a session, then picks it up as soon as the file appears', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'milanote-mcp-test-'));
  const file = path.join(dir, 'session.json');
  try {
    const provider = new AuthProvider({ MILANOTE_SESSION_FILE: file });
    assert.throws(() => provider.current(), /npm run session/);
    fs.writeFileSync(file, JSON.stringify({ token: 'tok1', expires: '2999-01-01T00:00:00.000Z', savedAt: 'x' }));
    assert.equal(provider.current().auth.token, 'tok1');
    assert.equal(provider.current().source, 'file');
    // New `npm run session`: the file changes, the session follows without restart.
    fs.writeFileSync(file, JSON.stringify({ token: 'tok2', expires: '2999-01-01T00:00:00.000Z', savedAt: 'y' }));
    fs.utimesSync(file, new Date(), new Date(Date.now() + 5_000));
    assert.equal(provider.current().auth.token, 'tok2');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('extractElementId: raw id or Milanote URL, nothing else', () => {
  assert.equal(extractElementId('1Xe000TESTCL02'), '1Xe000TESTCL02');
  assert.equal(extractElementId(' https://app.milanote.com/1Xe000TESTCL02/mcp-test?p=x '), '1Xe000TESTCL02');
  assert.equal(extractElementId('https://example.com/1Xe000TESTCL02'), undefined);
  assert.equal(extractElementId('not an id'), undefined);
});

const fakeJwt = (claims: object) =>
  ['eyJhbGciOiJIUzI1NiJ9', Buffer.from(JSON.stringify(claims)).toString('base64url'), 'signature'].join('.');

test('jwt mode: reads userId and rootBoardId from the JWT; writes disabled by default', () => {
  const c = loadConfig({ MILANOTE_TOKEN: fakeJwt({ _id: 'u1', rootBoardId: '1Xe000TESTCL01' }) });
  assert.equal(c.auth.kind, 'jwt');
  assert.equal(c.userId, 'u1');
  assert.equal(c.rootBoardId, '1Xe000TESTCL01');
  assert.equal(c.enableWrite, false);
  assert.equal(c.cacheTtlMs, 60_000);
  assert.match(authHeaders(c.auth).authorization ?? '', /^Bearer eyJ/);
  assert.match(cookieHeader(c.auth), /^mn-token=/);
});

test('session mode (Better Auth): cookie only, identity resolved later', () => {
  const c = loadConfig({ MILANOTE_SESSION_TOKEN: 'abc.def', MILANOTE_TOKEN: fakeJwt({ _id: 'u1', rootBoardId: 'r' }) });
  assert.equal(c.auth.kind, 'session', 'the session takes precedence over the JWT');
  assert.equal(c.userId, undefined);
  assert.equal(cookieHeader(c.auth), '__Secure-milanote.session_token=abc.def');
  assert.deepEqual(Object.keys(authHeaders(c.auth)), ['cookie']);
  assert.throws(() => loadConfig({ MILANOTE_SESSION_TOKEN: 'a b' }), /invalid/);
});

test('MILANOTE_ENABLE_WRITE=1 enables writes', () => {
  const c = loadConfig({ MILANOTE_TOKEN: fakeJwt({ _id: 'u1', rootBoardId: 'r' }), MILANOTE_ENABLE_WRITE: '1' });
  assert.equal(c.enableWrite, true);
});

test('explicit errors, without echoing the token', () => {
  assert.throws(() => loadConfig({ MILANOTE_SESSION_FILE: 'C:/nonexistent/session.json' }), /npm run session/);
  assert.throws(() => loadConfig({ MILANOTE_TOKEN: 'not-a-jwt' }), (e: Error) => !e.message.includes('not-a-jwt'));
  assert.throws(() => loadConfig({ MILANOTE_TOKEN: fakeJwt({}) }), /claims/);
});

test('falls back to the session file written by scripts/session.mjs', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'milanote-mcp-test-'));
  const file = path.join(dir, 'session.json');
  try {
    fs.writeFileSync(file, JSON.stringify({ token: 'tok', expires: '2999-01-01T00:00:00.000Z', savedAt: 'x' }));
    const c = loadConfig({ MILANOTE_SESSION_FILE: file });
    assert.equal(c.auth.kind, 'session');
    assert.equal(cookieHeader(c.auth), '__Secure-milanote.session_token=tok');
    fs.writeFileSync(file, JSON.stringify({ token: 'tok', expires: '2000-01-01T00:00:00.000Z', savedAt: 'x' }));
    assert.throws(() => loadConfig({ MILANOTE_SESSION_FILE: file }), /expired/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
