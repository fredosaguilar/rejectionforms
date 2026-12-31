'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const g = require('../services/googleSignIn');

const env = { CBI_GOOGLE_CLIENT_ID: 'x.apps.googleusercontent.com', CBI_GOOGLE_CLIENT_SECRET: 's'.repeat(24) };
const HOST = 'sign.columbiabasininsurance.com';
const cfg = g.config(HOST, env);
const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');

async function attempt({ claims = {}, header = {}, key = privateKey, query = {}, flowEdit = {}, later = 0 } = {}) {
  const { flow } = g.begin(cfg);
  const t = Math.floor(Date.now() / 1000);
  const body = `${b64({ alg: 'RS256', kid: 'k', ...header })}.${b64({
    iss: 'https://accounts.google.com', aud: cfg.client, azp: cfg.client, exp: t + 3600, iat: t, nonce: flow.nonce,
    email: 'Pat@columbiabasininsurance.com', email_verified: true, hd: 'columbiabasininsurance.com', ...claims })}`;
  const id_token = `${body}.${crypto.sign('RSA-SHA256', Buffer.from(body), key).toString('base64url')}`;
  const fetcher = async (url) => ({ ok: true, json: async () => (url.includes('token') ? { id_token } : { keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'k' }] }) });
  return g.finish(cfg, { ...flow, ...flowEdit }, { state: flow.state, code: 'code', ...query }, fetcher, Date.now() + later);
}

test('an agency account signs in', async () => assert.equal(await attempt(), 'pat@columbiabasininsurance.com'));
test('anything else is refused', async () => {
  const other = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
  for (const bad of [
    { claims: { hd: 'gmail.com' } }, { claims: { hd: undefined } }, { claims: { email: 'pat@gmail.com' } }, { claims: { email_verified: false } },
    { claims: { aud: 'other' } }, { claims: { azp: 'other' } }, { claims: { iss: 'https://evil.example' } }, { claims: { exp: 1 } }, { claims: { nonce: 'x' } },
    { key: other }, { header: { alg: 'none' } }, { header: { alg: 'HS256' } }, { header: { kid: 'z' } },
    { query: { state: 'x' } }, { query: { state: undefined } }, { query: { code: undefined } }, { flowEdit: { callback: 'https://portal.columbiabasininsurance.com/portal/google/callback' } }, { later: 6 * 60 * 1000 },
  ]) await assert.rejects(attempt(bad), undefined, JSON.stringify(bad));
  await assert.rejects(g.finish(cfg, undefined, {}));
});
test('off unless set up, and only on our own addresses', () => {
  assert.equal(g.config(HOST, {}), null);
  assert.equal(g.config('evil.example', env), null);
  assert.equal(g.config('portal.columbiabasininsurance.com', env).callback, 'https://portal.columbiabasininsurance.com/portal/google/callback');
});
