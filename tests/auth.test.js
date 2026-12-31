'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const db = require('../db');
const { requireAuth } = require('../middleware/auth');

async function run(query, session = { agentId: 1, role: 'admin' }) {
  db.query = query;
  const out = { session };
  session.destroy = (cb) => { out.destroyed = true; cb(); };
  const res = { status(s) { out.status = s; return this; }, json() {}, redirect(u) { out.redirect = u; } };
  await requireAuth({ session, headers: {} }, res, () => { out.next = true; });
  return out;
}
const found = (row) => async () => ({ rows: row ? [row] : [] });

test('an active agent gets through', async () => assert.equal((await run(found({ role: 'admin', active: true }))).next, true));
test('a disabled or deleted agent is signed out', async () => {
  for (const row of [{ role: 'admin', active: false }, null]) {
    const out = await run(found(row));
    assert.equal(out.next, undefined); assert.equal(out.destroyed, true); assert.equal(out.redirect, '/login');
  }
});
test('a changed role applies at once', async () => assert.equal((await run(found({ role: 'agent', active: true }))).session.role, 'agent'));
test('a database error refuses the request but keeps the session', async () => {
  const out = await run(async () => { throw new Error('down'); });
  assert.equal(out.status, 503); assert.equal(out.next, undefined); assert.equal(out.destroyed, undefined);
});
test('nobody signed in goes to the login page', async () => assert.equal((await run(found(null), {})).redirect, '/login'));
