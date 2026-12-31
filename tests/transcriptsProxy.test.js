const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');

let upstream, app, port, seen, session, allowed;
const listen = (s) => new Promise((r) => { const v = s.listen(0, '127.0.0.1', () => r(v)); });
const send = (method, path, headers = {}, body) => new Promise((resolve, reject) => {
  const q = http.request({ port, method, path, headers }, (r) => {
    const parts = []; r.on('data', (d) => parts.push(d)); r.on('end', () => resolve({ status: r.statusCode, headers: r.headers, body: Buffer.concat(parts) }));
  });
  q.on('error', reject); q.end(body);
});
const page = { accept: 'text/html', cookie: 'connect.sid=secret; access_token=tok; cbi_hub=h' };

before(async () => {
  upstream = await listen(http.createServer((q, r) => {
    const parts = []; q.on('data', (d) => parts.push(d)); q.on('end', () => {
      seen = { method: q.method, url: q.url, headers: q.headers, body: Buffer.concat(parts) };
      if (q.url.startsWith('/sso')) { r.writeHead(303, { location: '/admin/dashboard', 'set-cookie': ['access_token=new; Path=/', 'other=1; Path=/'] }); return r.end(); }
      if (q.url === '/admin/admins') { r.writeHead(303, { location: '/' }); return r.end(); }
      if (q.url === '/admin/dashboard/') { r.writeHead(307, { location: `http://127.0.0.1:${upstream.address().port}/admin/dashboard?a=1` }); return r.end(); }
      if (q.headers.range) { r.writeHead(206, { 'content-range': 'bytes 0-1/4', 'content-type': 'audio/mpeg' }); return r.end('ab'); }
      r.writeHead(200, { 'content-type': 'text/plain' }); r.end('from transcripts');
    });
  }));
  process.env.TRANSCRIPTS_BASE_URL = `http://127.0.0.1:${upstream.address().port}`;
  const proxy = require('../services/transcriptsProxy');
  const a = express();
  a.use(proxy.assets);
  a.use((req, res, next) => { req.session = session; next(); });
  a.use(proxy.pages((req, res, next) => (allowed ? next() : res.redirect('/login'))));
  a.use(express.json());
  a.use((req, res) => res.status(404).send('forms app'));
  app = await listen(http.createServer(a)); port = app.address().port;
});
after(() => { app.closeAllConnections(); app.close(); upstream.closeAllConnections(); upstream.close(); });

test('passes a page through with only its own cookies', async () => {
  session = { agentId: 1 }; allowed = true;
  const r = await send('GET', '/admin/transcripts?q=a%20b', page);
  assert.equal(r.body.toString(), 'from transcripts');
  assert.equal(seen.url, '/admin/transcripts?q=a%20b');
  assert.equal(seen.headers.cookie, 'access_token=tok; cbi_hub=h');
});
test('passes a large body through unchanged', async () => {
  const body = Buffer.alloc(3e6, 'x');
  await send('PUT', '/api/transcripts/7/transcription', { 'content-type': 'application/json', cookie: page.cookie }, body);
  assert.equal(seen.method, 'PUT'); assert.ok(seen.body.equals(body));
});
test('keeps ranges, for playing recordings', async () => {
  const r = await send('GET', '/api/transcripts/7/audio', { range: 'bytes=0-1', cookie: page.cookie });
  assert.equal(r.status, 206); assert.equal(r.headers['content-range'], 'bytes 0-1/4');
});
test('does not expose the workflow endpoints, the password login or anything else', async () => {
  session = { agentId: 1 }; allowed = true; seen = null;
  for (const [m, p] of [['POST', '/api/transcripts'], ['POST', '/api/transcribe-recording'], ['POST', '/admin/login'], ['GET', '/admin/agents'], ['GET', '/healthz'], ['GET', '/'], ['GET', '/logout'], ['GET', '/api/transcripts/'], ['GET', '/admin/dashboardx']]) {
    assert.equal((await send(m, p)).body.toString(), 'forms app', p);
  }
  assert.equal(seen, null);
});
test('nobody gets through signed out, and the page is remembered', async () => {
  session = {}; allowed = false; seen = null;
  const r = await send('GET', '/user/transcripts/abc', { accept: 'text/html' });
  assert.equal(r.headers.location, '/login'); assert.equal(session.returnTo, '/user/transcripts/abc');
  await send('POST', '/admin/carriers/add', {}, 'x=1');
  assert.equal(seen, null);
});
test('an expired sign-in is renewed and returns to the page', async () => {
  session = { agentId: 1 }; allowed = true;
  let r = await send('GET', '/admin/carriers', { accept: 'text/html' });
  assert.equal(r.headers.location, '/transcripts'); assert.equal(session.transcriptsReturn, '/admin/carriers');
  r = await send('GET', '/sso?code=x', page);
  assert.equal(r.headers.location, '/admin/carriers'); assert.equal(session.transcriptsReturn, undefined);
  assert.deepEqual(r.headers['set-cookie'], ['access_token=new; Path=/']);
  assert.equal((await send('GET', '/sso?code=x', page)).headers.location, '/admin/dashboard');
});
test('redirects stay on this address', async () => {
  assert.equal((await send('GET', '/admin/admins', page)).headers.location, '/transcripts');
  assert.equal((await send('GET', '/admin/dashboard/', page)).headers.location, '/admin/dashboard?a=1');
});
test('styles need no sign-in', async () => {
  session = {}; allowed = false;
  assert.equal((await send('GET', '/static/css/base.css')).status, 200);
  assert.equal(seen.headers.cookie, undefined);
});
test('saved recordings are not handed out as styles are', async () => {
  session = {}; allowed = false; seen = null;
  for (const p of ['/static/audio_cache/a.mp3', '/static/audio_cache/a.js', '/static/%61udio_cache/a.mp3', '/static/css/../audio_cache/a.css']) {
    assert.equal((await send('GET', p)).status, 404, p);
  }
  assert.equal(seen, null);
});
test('says so when the service is down', async () => {
  session = { agentId: 1 }; allowed = true;
  const was = process.env.TRANSCRIPTS_BASE_URL; process.env.TRANSCRIPTS_BASE_URL = 'http://127.0.0.1:1';
  const r = await send('GET', '/admin/transcripts', page); process.env.TRANSCRIPTS_BASE_URL = was;
  assert.equal(r.status, 502); assert.match(r.body.toString(), /not available right now/);
});
test('proves itself to the service, and passes on no key a browser sends', async () => {
  session = { agentId: 1 }; allowed = true;
  await send('GET', '/admin/transcripts', { ...page, 'x-cbi-hub-key': 'forged', 'x-cbi-workflow-key': 'forged' });
  assert.equal(seen.headers['x-cbi-hub-key'], undefined); assert.equal(seen.headers['x-cbi-workflow-key'], undefined);
  process.env.CBI_HUB_KEY = 'k'; await send('GET', '/admin/transcripts', { ...page, 'x-cbi-hub-key': 'forged' }); delete process.env.CBI_HUB_KEY;
  assert.equal(seen.headers['x-cbi-hub-key'], 'k');
});
