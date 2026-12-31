'use strict';
/* Everything that applies only to the isolated portal test service.
 *
 * None of it runs unless CBI_ISOLATED_TEST=true, so the same server.js can be
 * deployed to production without blocking saves, stopping reminders or
 * touching agent accounts. */
const crypto = require('node:crypto');

const SAFE_POSTS = ['/login', '/logout', '/portal/logout', '/api/sso/transcripts/exchange'];
const INTEGRATIONS = /^(AGENCYZOOM|AGENCY_ZOOM|RINGCENTRAL|RETELL|CBI_CARRIER_RETELL|N8N|SMTP|STRIPE|ANTHROPIC|OPENAI|RESEND|SENDGRID|TWILIO|WEBHOOK)_/;
const EMAIL = /^[^\s@:,]+@[^\s@:,]+$/;

const enabled = (env = process.env) => env.CBI_ISOLATED_TEST === 'true';

function assertEnvironment(env = process.env) {
  if (!env.TRANSCRIPTS_BASE_URL || !env.CBI_PORTAL_BASE_URL) throw new Error('Explicit isolated application URLs are required');
  if (!env.DATABASE_URL || !env.SESSION_SECRET || env.SESSION_SECRET.length < 32)
    throw new Error('Dedicated staging requires its own database and strong session secret');
  for (const key of Object.keys(env)) {
    if (INTEGRATIONS.test(key) && env[key])
      throw new Error('External integration configuration is not permitted in isolated portal staging');
  }
  testAgents(env);
}

/* CBI_PORTAL_TEST_AGENTS is "email:role" or "email:role:inactive", separated by
   commas. These accounts have no usable password: they sign in with Google.
   The original single email and password pair still works, as an admin. */
function testAgents(env = process.env) {
  const agents = new Map();
  for (const entry of String(env.CBI_PORTAL_TEST_AGENTS || '').split(',').map(s => s.trim()).filter(Boolean)) {
    const [rawEmail, role, state, ...rest] = entry.split(':').map(s => s.trim());
    const email = rawEmail.toLowerCase();
    if (!EMAIL.test(email) || !['admin', 'agent'].includes(role) || rest.length ||
        (state !== undefined && state !== 'inactive') || agents.has(email)) throw new Error('Invalid CBI_PORTAL_TEST_AGENTS');
    agents.set(email, { email, role, active: state !== 'inactive', password: null });
  }
  if (env.CBI_PORTAL_TEST_AGENT_EMAIL && env.CBI_PORTAL_TEST_AGENT_PASSWORD) {
    const email = env.CBI_PORTAL_TEST_AGENT_EMAIL.trim().toLowerCase();
    const password = env.CBI_PORTAL_TEST_AGENT_PASSWORD;
    if (!EMAIL.test(email) || password.length < 20) throw new Error('Invalid test agent config');
    agents.set(email, { email, role: 'admin', active: true, password });
  }
  return [...agents.values()];
}

/* Run before any migration. A database holding real work is not a test
   database, whatever the settings say. */
async function assertTestDatabase(db) {
  for (const table of ['submissions', 'envelopes', 'payment_requests']) {
    const { rows } = await db.query('SELECT to_regclass($1) IS NOT NULL AS present', [table]);
    if (!rows[0].present) continue;
    const found = await db.query(`SELECT 1 FROM ${table} LIMIT 1`);
    if (found.rows.length) throw new Error(`Refusing to start isolated staging: ${table} already holds records`);
  }
}

/* Only the listed test accounts may sign in. One transaction, so a failure
   cannot leave everybody disabled. */
async function prepareAgents(db, env = process.env) {
  const bcrypt = require('bcryptjs');
  const agents = testAgents(env);
  for (const a of agents) a.hash = await bcrypt.hash(a.password || crypto.randomBytes(32).toString('base64url'), 12);
  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('UPDATE agents SET active=FALSE');
    for (const a of agents) {
      await client.query(
        `INSERT INTO agents (name,email,password_hash,role,active) VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (email) DO UPDATE SET password_hash=EXCLUDED.password_hash, role=EXCLUDED.role, active=EXCLUDED.active`,
        [`Portal Test ${a.role === 'admin' ? 'Admin' : 'Agent'}`, a.email, a.hash, a.role, a.active]);
    }
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

/* The portal address belongs to the live hub now. People who open it, or an old
   bookmark to one of its pages, are sent there. /health still answers, so the
   deploy can be checked. */
const LIVE_HUB = 'https://sign.columbiabasininsurance.com';
const PORTAL_HOST = 'portal.columbiabasininsurance.com';
const HUB_PAGES = ['/login', '/fee-agreement', '/esign', '/payments', '/transcripts'];

function toLiveHub(req, res, next) {
  if (String(req.hostname).toLowerCase() !== PORTAL_HOST || req.path === '/health') return next();
  const page = HUB_PAGES.includes(req.path) ? req.path : '/';
  res.set('Cache-Control', 'no-store');
  // 303: a form posted to the old address must not have its contents sent on.
  res.redirect(303, LIVE_HUB + page);
}

function guard(isReady) {
  return (req, res, next) => {
    if (!isReady() && req.path !== '/health') return res.status(503).send('Isolated staging is initializing');
    const safeWrite = req.method === 'POST' && SAFE_POSTS.includes(req.path);
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && !safeWrite) return res.status(403).send('Isolated read-only portal pilot');
    if (/^\/api\/az(\/|$)/i.test(req.path)) return res.status(403).json({ error: 'Integration disabled in test' });
    next();
  };
}

/* The database can be slower to come up than the app. Try again for a while;
   the caller exits if it never works, so the platform can restart it. */
async function withRetries(fn, { attempts = 5, delayMs = 3000 } = {}) {
  for (let n = 1; ; n++) {
    try { return await fn(); }
    catch (e) {
      if (n >= attempts) throw e;
      console.error(`Startup attempt ${n} of ${attempts} failed: ${e.message}`);
      await new Promise(r => setTimeout(r, delayMs));
    }
  }
}

module.exports = { enabled, assertEnvironment, testAgents, assertTestDatabase, prepareAgents, guard, toLiveHub, withRetries };
