/* Slows down password guessing. Failed attempts are counted per person and per
 * network address, so one agent's typing errors never lock out the office, and
 * a stranger elsewhere cannot lock an agent out of their own desk. Kept in
 * memory: a restart clears it, which costs a guesser nothing useful. */
const WINDOW = 15 * 60 * 1000;
const PER_ACCOUNT = 8;
const PER_ADDRESS = 40;
const fails = new Map();

const keys = (ip, email) => [[`a:${ip}|${email}`, PER_ACCOUNT], [`i:${ip}`, PER_ADDRESS]];
const recent = (key, now) => (fails.get(key) || []).filter((t) => now - t < WINDOW);

function blocked(ip, email, now = Date.now()) {
  return keys(ip, email).some(([key, max]) => recent(key, now).length >= max);
}
function failed(ip, email, now = Date.now()) {
  for (const [key, max] of keys(ip, email)) fails.set(key, [...recent(key, now), now].slice(-max));
  if (fails.size > 5000) for (const key of fails.keys()) if (!recent(key, now).length) fails.delete(key);
}
function succeeded(ip, email) { fails.delete(`a:${ip}|${email}`); }

module.exports = { blocked, failed, succeeded, PER_ACCOUNT, PER_ADDRESS, WINDOW };
