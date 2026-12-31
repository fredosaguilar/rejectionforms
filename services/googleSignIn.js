'use strict';
/* Sign in with the agency's Google Workspace account.
 *
 * Google says who someone is; the hub still decides whether they may come in.
 * Only an address with an active account under Manage agents gets through, and
 * nobody is added by signing in. Off until the client ID and secret are set. */
const crypto = require('crypto');

const AUTH  = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN = 'https://oauth2.googleapis.com/token';
const KEYS  = 'https://www.googleapis.com/oauth2/v3/certs';
const CALLBACK = '/portal/google/callback';
const FLOW_MS = 5 * 60 * 1000;
// Google sends people back only to an address registered with it, so the
// address is picked from this list and never taken from the request itself.
const HOSTS = ['sign.columbiabasininsurance.com', 'portal.columbiabasininsurance.com'];

const random = () => crypto.randomBytes(32).toString('base64url');
const equal = (a, b) => typeof a === 'string' && typeof b === 'string' && a.length === b.length
  && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

function config(hostname, env = process.env) {
  const client = (env.CBI_GOOGLE_CLIENT_ID || '').trim();
  const secret = (env.CBI_GOOGLE_CLIENT_SECRET || '').trim();
  const domain = (env.CBI_GOOGLE_WORKSPACE_DOMAIN || 'columbiabasininsurance.com').trim().toLowerCase();
  const host = HOSTS.find((h) => h === String(hostname).toLowerCase());
  if (!host || !client.endsWith('.apps.googleusercontent.com') || secret.length < 16) return null;
  return { client, secret, domain, callback: `https://${host}${CALLBACK}` };
}

function begin(cfg, now = Date.now()) {
  const flow = { state: random(), nonce: random(), verifier: random(), callback: cfg.callback, started: now };
  const query = new URLSearchParams({
    client_id: cfg.client, redirect_uri: cfg.callback, response_type: 'code', scope: 'openid email profile',
    state: flow.state, nonce: flow.nonce, hd: cfg.domain, prompt: 'select_account',
    code_challenge: crypto.createHash('sha256').update(flow.verifier).digest('base64url'), code_challenge_method: 'S256',
  });
  return { flow, url: `${AUTH}?${query}` };
}

function verify(idToken, keys, cfg, nonce, now = Date.now()) {
  const parts = String(idToken).split('.');
  if (parts.length !== 3) throw new Error('not an ID token');
  const [header, claims] = parts.slice(0, 2).map((p) => JSON.parse(Buffer.from(p, 'base64url').toString('utf8')));
  if (header.alg !== 'RS256') throw new Error('unexpected signing algorithm');
  const key = (keys.keys || []).find((k) => k.kid === header.kid && k.kty === 'RSA');
  if (!key || !crypto.verify('RSA-SHA256', Buffer.from(`${parts[0]}.${parts[1]}`),
    crypto.createPublicKey({ key, format: 'jwk' }), Buffer.from(parts[2], 'base64url'))) throw new Error('bad signature');
  const t = Math.floor(now / 1000);
  if (!['accounts.google.com', 'https://accounts.google.com'].includes(claims.iss)) throw new Error('wrong issuer');
  if (claims.aud !== cfg.client || (claims.azp !== undefined && claims.azp !== cfg.client)) throw new Error('meant for another app');
  if (!(claims.exp > t) || !(claims.iat <= t + 60)) throw new Error('expired');
  if (!equal(claims.nonce, nonce)) throw new Error('from another sign-in');
  const email = String(claims.email || '').toLowerCase();
  if (claims.email_verified !== true || claims.hd !== cfg.domain || email.split('@')[1] !== cfg.domain) throw new Error('not an agency account');
  return email;
}

async function json(url, options, fetcher) {
  const r = await fetcher(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(10000) });
  if (!r.ok) throw new Error(`Google answered ${r.status}`);
  return r.json();
}

/* The agency address of whoever came back from Google, or an error. */
async function finish(cfg, flow, query, fetcher = fetch, now = Date.now()) {
  if (!flow || flow.callback !== cfg.callback || now - flow.started > FLOW_MS || !equal(flow.state, query.state)) throw new Error('sign-in expired');
  if (typeof query.code !== 'string') throw new Error('declined');
  const token = await json(TOKEN, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code: query.code, client_id: cfg.client, client_secret: cfg.secret, redirect_uri: cfg.callback,
      grant_type: 'authorization_code', code_verifier: flow.verifier,
    }),
  }, fetcher);
  return verify(token.id_token, await json(KEYS, {}, fetcher), cfg, flow.nonce, now);
}

module.exports = { config, begin, finish, CALLBACK };
