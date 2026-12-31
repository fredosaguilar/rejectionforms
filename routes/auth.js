const express  = require('express');
const bcrypt   = require('bcryptjs');
const db       = require('../db');
const { requireAuth, requireAdmin } = require('../middleware/auth');
const { clearTranscriptsSignIn } = require('../services/transcriptsSignIn');
const loginLimit = require('../services/loginLimit');
const google   = require('../services/googleSignIn');
const router   = express.Router();

// Compared against when there is no such account, so both answers take as long.
const NOBODY = bcrypt.hashSync(require('crypto').randomBytes(16).toString('hex'), 12);

// GET /login
router.get('/login', (req, res) => {
  if (req.session?.agentId) return res.redirect('/');
  res.send(loginPage(req.query.error, !!google.config(req.hostname)));
});

// POST /login
router.post('/login', async (req, res) => {
  const email = String(req.body.email || '').toLowerCase().trim();
  const password = String(req.body.password || '');
  if (loginLimit.blocked(req.ip, email)) return res.redirect('/login?error=wait');
  try {
    const { rows } = await db.query(
      'SELECT * FROM agents WHERE email = $1 AND active = TRUE', [email]
    );
    const agent = rows[0];
    const ok = await bcrypt.compare(password, agent ? agent.password_hash : NOBODY);
    if (!agent || !ok) {
      loginLimit.failed(req.ip, email);
      return res.redirect('/login?error=invalid');
    }
    loginLimit.succeeded(req.ip, email);
    res.redirect(await signIn(req, agent));
  } catch (err) {
    console.error(err);
    res.redirect('/login?error=server');
  }
});

/* Starts the session for someone who has proved who they are. Returns where to
   send them: the page they were on their way to, if there was one. */
async function signIn(req, agent) {
  const next = req.session.returnTo;
  // A new session id, so one planted before sign-in is worth nothing after.
  await new Promise((resolve, reject) => req.session.regenerate((e) => (e ? reject(e) : resolve())));
  req.session.agentId   = agent.id;
  req.session.agentName = agent.name;
  req.session.email     = agent.email;
  req.session.role      = agent.role;
  return next || '/';
}

// GET /login/google — off to Google
router.get('/login/google', (req, res) => {
  const cfg = google.config(req.hostname);
  if (!cfg) return res.redirect('/login');
  const { flow, url } = google.begin(cfg);
  req.session.googleFlow = flow;
  res.set('Cache-Control', 'no-store');
  // Saved before leaving, or Google could answer first.
  req.session.save((e) => res.redirect(e ? '/login?error=server' : url));
});

// GET /portal/google/callback — and back. The path is registered with Google.
router.get(google.CALLBACK, async (req, res) => {
  const flow = req.session.googleFlow;
  delete req.session.googleFlow; // good for one try
  res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
  const cfg = google.config(req.hostname);
  if (!cfg) return res.redirect('/login');
  try {
    const email = await google.finish(cfg, flow, req.query);
    const { rows } = await db.query('SELECT * FROM agents WHERE LOWER(email) = $1 AND active = TRUE', [email]);
    if (rows.length !== 1) return res.redirect('/login?error=noaccount');
    res.redirect(await signIn(req, rows[0]));
  } catch (e) {
    console.error('Google sign-in:', e.message);
    res.redirect('/login?error=google');
  }
});

// POST /logout
router.post('/logout', (req, res) => {
  clearTranscriptsSignIn(res);
  req.session.destroy(() => res.redirect('/login'));
});

// GET /logout — the menu on the transcripts pages signs out with a link
router.get('/logout', (req, res) => {
  clearTranscriptsSignIn(res);
  req.session.destroy(() => res.redirect('/login'));
});

// GET /admin/agents  — list agents
router.get('/admin/agents', requireAuth, requireAdmin, async (req, res) => {
  // warning_count is the running tally of documents that went a week unsigned
  // under this agent; chasing is how many are being chased right now.
  const { rows } = await db.query(
    `SELECT a.id, a.name, a.email, a.role, a.active, a.created_at,
            a.warning_count, a.warning_last_at,
            (SELECT COUNT(*) FROM envelopes e
              WHERE e.agent_id = a.id AND e.status = 'sent' AND e.archived_at IS NULL
                AND e.agent_nudge_count > 0) AS chasing
       FROM agents a ORDER BY a.created_at DESC`);
  res.send(agentsPage(rows, req.session));
});

// POST /admin/agents — create agent
router.post('/admin/agents', requireAuth, requireAdmin, async (req, res) => {
  const { name, email, password, role } = req.body;
  try {
    const hash = await bcrypt.hash(password, 12);
    await db.query(
      'INSERT INTO agents (name, email, password_hash, role) VALUES ($1, $2, $3, $4)',
      [name, email.toLowerCase().trim(), hash, role || 'agent']
    );
    res.redirect('/admin/agents?success=created');
  } catch (err) {
    res.redirect('/admin/agents?error=' + encodeURIComponent(err.message));
  }
});

// POST /admin/agents/:id/toggle — enable/disable
router.post('/admin/agents/:id/toggle', requireAuth, requireAdmin, async (req, res) => {
  await db.query('UPDATE agents SET active = NOT active WHERE id = $1', [req.params.id]);
  res.redirect('/admin/agents');
});

// POST /admin/agents/:id/reset-password
router.post('/admin/agents/:id/reset-password', requireAuth, requireAdmin, async (req, res) => {
  const { newPassword } = req.body;
  const hash = await bcrypt.hash(newPassword, 12);
  await db.query('UPDATE agents SET password_hash = $1 WHERE id = $2', [hash, req.params.id]);
  res.redirect('/admin/agents?success=reset');
});

// ── HTML Templates ────────────────────────────────────────────────────────────

function loginPage(error, withGoogle) {
  const msg = error === 'invalid' ? 'Invalid email or password.' : error === 'wait' ? 'Too many tries. Wait 15 minutes, then try again.' : error === 'server' ? 'Server error. Try again.'
    : error === 'google' ? 'Google sign-in did not finish. Try again, and choose your agency account.'
    : error === 'noaccount' ? 'That Google account has no active hub account. Ask an admin to add you.' : '';
  return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Sign In — Columbia Basin Insurance</title>
<link rel="icon" href="/cbi-icon.png">
<style>
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;background:#f4f6f4;display:flex;align-items:center;justify-content:center;min-height:100vh;padding:1rem}
.card{background:#fff;border:1px solid #e0dcd4;border-radius:12px;padding:2.5rem 2rem;width:100%;max-width:380px}
.brand{background:#003a36;border-radius:11px 11px 0 0;margin:-2.5rem -2rem 1.75rem;padding:1.75rem;display:flex;justify-content:center}
.brand img{height:100px;width:auto}
h1{font-size:20px;font-weight:500;color:#1a1a1a;margin-bottom:4px}
p{font-size:13px;color:#6b6560;margin-bottom:1.5rem}
label{font-size:12px;font-weight:500;color:#6b6560;display:block;margin-bottom:4px}
input{width:100%;padding:9px 11px;font-size:14px;border:1px solid #d4cfc6;border-radius:8px;outline:none;margin-bottom:14px;font-family:inherit}
input:focus{border-color:#003a36}
button{width:100%;padding:10px;background:#003a36;color:#fff;border:none;border-radius:8px;font-size:14px;font-weight:500;cursor:pointer;font-family:inherit}
button:hover{opacity:0.88}
.google{display:block;padding:10px;border:1px solid #003a36;border-radius:8px;color:#003a36;font-size:14px;font-weight:500;text-align:center;text-decoration:none}
.google:hover{background:#f4f6f4}
.or{font-size:12px;color:#6b6560;text-align:center;margin:14px 0}
.err{background:#fef2f2;color:#991b1b;font-size:13px;padding:9px 12px;border-radius:8px;margin-bottom:14px}
</style></head><body>
<div class="card">
  <div class="brand"><img src="/cbi-logo.png" alt="Columbia Basin Insurance" width="202" height="100"></div>
  <h1>Sign in</h1>
  <p>Agency Hub</p>
  ${msg ? `<div class="err">${msg}</div>` : ''}
  ${withGoogle ? '<a class="google" href="/login/google">Sign in with Google</a><div class="or">or use your password</div>' : ''}
  <form method="POST" action="/login">
    <label>Email</label>
    <input type="email" name="email" required autofocus placeholder="you@agency.com">
    <label>Password</label>
    <input type="password" name="password" required placeholder="••••••••">
    <button type="submit">Sign in</button>
  </form>
</div>
</body></html>`;
}

/* The warning tally, with the two things that tell you whether it still
   matters: when the last one was, and how many documents are being chased now.
   A high count and nothing being chased is a bad month that is over; a high
   count and three in flight is a habit. */
function warningCell(a) {
  const n = Number(a.warning_count || 0);
  const chasing = Number(a.chasing || 0);
  const colour = n === 0 ? '#6b6560' : n < 5 ? '#b45309' : '#dc2626';
  const when = a.warning_last_at
    ? `<div style="font-size:11px;color:#8a837c">last ${new Date(a.warning_last_at).toLocaleDateString()}</div>`
    : '';
  const now = chasing
    ? `<div style="font-size:11px;color:#8a837c">${chasing} being chased</div>` : '';
  return `<span style="font-weight:600;color:${colour}">${n}</span>${when}${now}`;
}

function agentsPage(agents, session) {
  const rows = agents.map(a => `
    <tr>
      <td>${a.name}</td><td>${a.email}</td>
      <td><span style="padding:2px 8px;border-radius:20px;font-size:11px;background:${a.role==='admin'?'#dbeafe':'#f1f0ec'};color:${a.role==='admin'?'#1e40af':'#444'}">${a.role}</span></td>
      <td><span style="color:${a.active?'#16a34a':'#dc2626'}">${a.active?'Active':'Disabled'}</span></td>
      <td>${new Date(a.created_at).toLocaleDateString()}</td>
      <td>${warningCell(a)}</td>
      <td style="display:flex;gap:8px">
        <form method="POST" action="/admin/agents/${a.id}/toggle"><button class="tb">Toggle</button></form>
        <form method="POST" action="/admin/agents/${a.id}/reset-password" style="display:flex;gap:4px">
          <input name="newPassword" placeholder="New password" style="padding:4px 8px;font-size:12px;border:1px solid #d4cfc6;border-radius:6px;width:130px">
          <button class="tb">Reset</button>
        </form>
      </td>
    </tr>`).join('');
  return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><title>Agents — Admin</title>
<style>*{box-sizing:border-box;margin:0;padding:0}body{font-family:-apple-system,sans-serif;background:#f4f2ee;padding:2rem}
.card{background:#fff;border:1px solid #e0dcd4;border-radius:12px;padding:1.5rem;max-width:1100px;margin:0 auto}
h1{font-size:18px;font-weight:500;margin-bottom:1.5rem}
table{width:100%;border-collapse:collapse;font-size:13px}
th{text-align:left;padding:8px 10px;border-bottom:1px solid #e0dcd4;color:#6b6560;font-weight:500}
td{padding:8px 10px;border-bottom:1px solid #f0ece6}
.tb{padding:4px 10px;font-size:12px;border:1px solid #d4cfc6;border-radius:6px;background:#fff;cursor:pointer;font-family:inherit}
.tb:hover{background:#f4f2ee}
h2{font-size:15px;font-weight:500;margin:1.5rem 0 1rem}
.form-row{display:flex;gap:10px;flex-wrap:wrap}
.form-row input,.form-row select{padding:8px 10px;font-size:13px;border:1px solid #d4cfc6;border-radius:8px;font-family:inherit}
.btn-pri{padding:8px 18px;background:#0f2644;color:#fff;border:none;border-radius:8px;font-size:13px;cursor:pointer;font-family:inherit}
a{color:#0f2644;text-decoration:none;font-size:13px}
.panel{border:1px solid #e0dcd4;border-radius:10px;margin:0 0 1.25rem;overflow:hidden}
.panel-h{background:#faf9f7;padding:9px 14px;font-size:13px;font-weight:500;border-bottom:1px solid #e0dcd4}
.panel-b{padding:12px 14px;font-size:12.5px;line-height:1.65}
.ok{color:#16a34a;font-weight:600}.off{color:#dc2626;font-weight:600}
.k{color:#6b6560}
.due{margin:8px 0 0;border-top:1px solid #f0ece6;padding-top:8px}
.due div{padding:2px 0}
.mini{font-size:11.5px;color:#6b6560}
button.lnk{font-family:inherit;font-size:12px;padding:4px 11px;border:1px solid #d4cfc6;
  border-radius:20px;background:#fff;cursor:pointer}
button.lnk:hover{background:#f4f2ee}
</style></head><body>
<div class="card">
  <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:1.5rem">
    <h1>Agent Management</h1>
    <a href="/">← Back to forms</a>
  </div>
  <div id="rem-panel" class="panel"><div class="panel-h">Unsigned-document reminders</div>
    <div id="rem-body" class="panel-b">Checking…</div></div>
  <table><thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Status</th><th>Created</th>
    <th title="Documents that went a week without being signed">Unsigned warnings</th><th>Actions</th></tr></thead>
  <tbody>${rows}</tbody></table>
  <h2>Add new agent</h2>
  <form method="POST" action="/admin/agents">
    <div class="form-row">
      <input name="name" placeholder="Full name" required>
      <input type="email" name="email" placeholder="Email" required>
      <input type="password" name="password" placeholder="Temporary password" required>
      <select name="role"><option value="agent">Agent</option><option value="admin">Admin</option></select>
      <button class="btn-pri" type="submit">Add agent</button>
    </div>
  </form>
</div>
<script>
/* The three things that answer "is it working": whether it is on, when it last
   looked, and what it is about to do. */
function ago(t){
  if(!t) return 'never';
  var s = Math.round((Date.now() - new Date(t).getTime())/1000);
  if(s < 90) return s + 's ago';
  if(s < 5400) return Math.round(s/60) + ' min ago';
  if(s < 172800) return Math.round(s/3600) + ' hr ago';
  return Math.round(s/86400) + ' days ago';
}
function esc(v){ return String(v == null ? '' : v).replace(/[&<>"]/g,
  function(c){ return ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'})[c]; }); }

async function loadReminders(){
  var el = document.getElementById('rem-body');
  try {
    var r = await fetch('/api/esign/reminders/status');
    if(r.status === 401 || r.status === 302) throw new Error('Sign in again to see this.');
    var d = await r.json();
    if(!d.success) throw new Error(d.error || 'Could not read the status');

    var sc = d.schedule;
    var hrs = sc.hours.map(function(h){
      return (h % 12 === 0 ? 12 : h % 12) + (h < 12 ? 'am' : 'pm'); }).join(' and ');
    var html = '';
    html += '<div>' + (d.enabled ? '<span class="ok">On</span>' : '<span class="off">Off</span>') +
      ' \u2014 an agent is emailed at ' + esc(hrs) + ' Pacific once a document has gone ' +
      sc.afterDays + ' days unsigned, and warned every ' + sc.warnEveryDays +
      ' days once it passes ' + sc.warnAtDays + '.</div>';
    var hr12 = (d.hourNow % 12 === 0 ? 12 : d.hourNow % 12) + (d.hourNow < 12 ? 'am' : 'pm');
    html += '<div class="k">Last checked ' + esc(ago(d.lastRunAt)) +
      (d.lastRunAt ? '' : ' \u2014 no pass has been recorded yet') +
      ' \u00b7 ' + (d.startedAt
        ? 'the scheduler has been up ' + esc(ago(d.startedAt).replace(/ ago$/, ''))
        : '<span class="off">the scheduler is not running in this process</span>') +
      ' \u00b7 it is ' + esc(hr12) + ' Pacific now, ' +
      (d.inWindowNow ? 'a sending hour' : 'not a sending hour') + '.</div>';
    html += '<div class="k">Last 7 days: ' + d.sentLast7Days + ' email' +
      (d.sentLast7Days === 1 ? '' : 's') + ' sent' +
      (d.warnedLast7Days ? ', ' + d.warnedLast7Days + ' of them warning' +
        (d.warnedLast7Days === 1 ? '' : 's') : '') +
      ' \u00b7 ' + d.unsignedOverTwoDays +
      ' document' + (d.unsignedOverTwoDays === 1 ? ' is' : 's are') + ' currently over 2 days unsigned.</div>';

    if(d.dueNow.length){
      html += '<div class="due"><strong>Queued for the next pass (' + d.dueNow.length + ')</strong>';
      d.dueNow.forEach(function(x){
        html += '<div>' + esc(x.title) + ' <span class="mini">\u00b7 ' + x.days +
          ' days \u00b7 ' + esc(x.stage) + ' \u00b7 ' + esc(x.agent || 'no agent email') + '</span></div>';
      });
      html += '</div>';
    } else {
      html += '<div class="due">Nothing is due to be chased right now.</div>';
    }
    html += '<div style="margin-top:10px"><button class="lnk" id="rem-prev" type="button">' +
      'Show what would be sent</button> <span id="rem-prev-out" class="mini"></span></div>';
    el.innerHTML = html;

    document.getElementById('rem-prev').addEventListener('click', async function(){
      var out = document.getElementById('rem-prev-out');
      out.textContent = 'checking\u2026';
      try {
        var p = await fetch('/api/esign/reminders/preview', { method: 'POST' });
        var pd = await p.json();
        if(!pd.success) throw new Error(pd.error || 'failed');
        out.innerHTML = pd.wouldSend
          ? pd.wouldSend + ' email' + (pd.wouldSend === 1 ? '' : 's') + ' would go out: ' +
            pd.messages.map(function(m){ return esc(m.to) + ' \u2014 ' + esc(m.subject); }).join('; ') +
            ' (nothing was sent)'
          : 'nothing would be sent right now';
      } catch(e){ out.textContent = e.message; }
    });
  } catch(e){
    el.innerHTML = '<span class="off">' + esc(e.message) + '</span>';
  }
}
loadReminders();
</script>
</body></html>`;
}

module.exports = router;
