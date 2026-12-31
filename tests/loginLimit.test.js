'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const limit = require('../services/loginLimit');

test('stops guessing at one account, from that address only', () => {
  for (let i = 0; i < limit.PER_ACCOUNT; i++) { assert.equal(limit.blocked('1.1.1.1', 'a@x', 1000), false); limit.failed('1.1.1.1', 'a@x', 1000); }
  assert.equal(limit.blocked('1.1.1.1', 'a@x', 1000), true);
  assert.equal(limit.blocked('1.1.1.1', 'b@x', 1000), false);
  assert.equal(limit.blocked('2.2.2.2', 'a@x', 1000), false);
  assert.equal(limit.blocked('1.1.1.1', 'a@x', 1001 + limit.WINDOW), false);
});
test('stops one address trying many accounts', () => {
  for (let i = 0; i < limit.PER_ADDRESS; i++) limit.failed('3.3.3.3', `u${i}@x`, 1000);
  assert.equal(limit.blocked('3.3.3.3', 'new@x', 1000), true);
});
test('signing in clears the count', () => {
  for (let i = 0; i < limit.PER_ACCOUNT; i++) limit.failed('4.4.4.4', 'a@x', 1000);
  limit.succeeded('4.4.4.4', 'a@x');
  assert.equal(limit.blocked('4.4.4.4', 'a@x', 1000), false);
});
