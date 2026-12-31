/* Call Transcripts and Carrier Connect, served from this app's own address.
 *
 * They are pages of a separate service with its own database. Passing them
 * through here means one address, one sign-in and one menu, while neither
 * service nor its data has to move. The two apps' paths do not overlap apart
 * from '/' and '/logout', which stay here, so nothing needs rewriting. */
const http  = require('http');
const https = require('https');
const { COOKIES } = require('./transcriptsSignIn');

const base = () => new URL(process.env.TRANSCRIPTS_BASE_URL || 'https://cbitranscripts.up.railway.app');

/* Only what a signed-in person's browser uses. The calls the phone workflow
   makes (POST /api/transcripts, /api/transcribe-recording) and the old
   password login are deliberately not reachable here. */
const PAGES = [
  /^\/admin\/(dashboard|add-user|admins|analytics|carrier-connect|carriers|delete-user|edit-user|import-agents|transcripts|rescan|test-email)(\/|$)/,
  /^\/user\/transcripts\/[^/]+/,
  /^\/api\/transcripts\/[^/]+/,
  /^\/api\/carrier-connect\//,
  /^\/sso$/,
];
const isPage = (path) => PAGES.some((p) => p.test(path));

const HOP = ['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade'];
const agents = { 'http:': new http.Agent({ keepAlive: true }), 'https:': new https.Agent({ keepAlive: true }) };

const cookieName = (c) => c.split('=')[0].trim();
const wantsPage = (req) => req.method === 'GET' && String(req.headers.accept || '').includes('text/html');
const hasSignIn = (req) => String(req.headers.cookie || '').split(';').some((c) => cookieName(c) === 'access_token');

function forward(req, res) {
  const target = base();
  const headers = { ...req.headers };
  for (const name of HOP) delete headers[name];
  headers.host = target.host;
  headers['x-forwarded-host'] = req.hostname;
  headers['x-forwarded-proto'] = 'https';
  if (req.ip) headers['x-forwarded-for'] = req.ip;
  // How the service knows a request came through here; see transcripts/door.py.
  headers['x-cbi-via-hub'] = '1';
  delete headers['x-cbi-workflow-key'];
  delete headers['x-cbi-hub-key'];
  const key = (process.env.CBI_HUB_KEY || '').trim();
  if (key) headers['x-cbi-hub-key'] = key;
  // Each app sees only its own cookies.
  const cookies = String(req.headers.cookie || '').split(';').map((c) => c.trim()).filter((c) => COOKIES.includes(cookieName(c)));
  if (cookies.length) headers.cookie = cookies.join('; '); else delete headers.cookie;

  const upstream = (target.protocol === 'http:' ? http : https).request({
    protocol: target.protocol, hostname: target.hostname, port: target.port || undefined,
    method: req.method, path: req.originalUrl, headers, agent: agents[target.protocol], timeout: 180000,
  }, (answer) => {
    const out = { ...answer.headers };
    for (const name of HOP) delete out[name];
    if (out['set-cookie']) {
      out['set-cookie'] = out['set-cookie'].filter((c) => COOKIES.includes(cookieName(c)));
      if (!out['set-cookie'].length) delete out['set-cookie'];
    }
    if (out.location) {
      if (/^https?:\/\//i.test(out.location)) {
        const to = new URL(out.location);
        if (to.host === target.host) out.location = to.pathname + to.search + to.hash;
      }
      if (req.path === '/sso' && answer.statusCode === 303 && req.session && req.session.transcriptsReturn) {
        // Signed in on the way to a particular page, so carry on to it.
        out.location = req.session.transcriptsReturn;
        delete req.session.transcriptsReturn;
      } else if (out.location === '/' && req.method === 'GET') {
        // Its own login page: sign in again rather than land on the forms.
        out.location = '/transcripts';
      }
    }
    res.status(answer.statusCode);
    for (const [name, value] of Object.entries(out)) res.setHeader(name, value);
    answer.pipe(res);
    answer.on('error', () => res.destroy());
  });
  upstream.on('timeout', () => upstream.destroy(new Error('timed out')));
  upstream.on('error', (e) => {
    if (res.headersSent) return res.destroy();
    console.error('transcripts service:', req.method, req.path, e.message);
    res.status(502);
    if (wantsPage(req)) return res.type('html').send('<h1>This page is not available right now</h1><p>Call Transcripts and Carrier Connect did not answer. Please try again in a minute.</p><p><a href="/">Back to E&amp;O Forms</a></p>');
    res.json({ error: 'This is not available right now. Please try again in a minute.', detail: 'This is not available right now. Please try again in a minute.' });
  });
  res.on('close', () => { if (!res.writableFinished) upstream.destroy(); });
  req.pipe(upstream);
}

/* Stylesheets, scripts and pictures need no session. Named by type because the
   same folder on the service also holds saved call recordings, which are only
   to be had through the signed-in audio page. */
const ASSET = /^\/static\/[\w./-]+\.(css|js|png|jpe?g|svg|ico|webp|woff2?)$/i;
const assets = (req, res, next) =>
  (ASSET.test(req.path) && !/audio_cache|\.\./i.test(req.path) && ['GET', 'HEAD'].includes(req.method) ? forward(req, res) : next());

/* Mounted after the session and before the body parsers, which would otherwise
   consume the request before it could be passed on. */
const pages = (requireAuth) => (req, res, next) => {
  if (!isPage(req.path)) return next();
  if (wantsPage(req) && req.path !== '/sso' && !(req.session && req.session.agentId)) req.session.returnTo = req.originalUrl;
  requireAuth(req, res, () => {
    if (wantsPage(req) && req.path !== '/sso' && !hasSignIn(req)) {
      // It keeps its own hour-long sign-in. Renew it, then come back here.
      req.session.transcriptsReturn = req.originalUrl;
      return res.redirect('/transcripts');
    }
    forward(req, res);
  });
};

module.exports = { assets, pages, isPage };
