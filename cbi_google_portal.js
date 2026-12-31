'use strict';
// Opt-in central portal. No customer records, workflow changes, or extra dependencies.
const crypto = require('node:crypto');
const GOOGLE_AUTH = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN = 'https://oauth2.googleapis.com/token';
const GOOGLE_KEYS = 'https://www.googleapis.com/oauth2/v3/certs';
const MAX_FLOW_MS = 5 * 60 * 1000;
const random = () => crypto.randomBytes(32).toString('base64url');
const hash = value => crypto.createHash('sha256').update(value).digest('base64url');
const tokenOK = x => typeof x === 'string' && /^[A-Za-z0-9_-]{43}$/.test(x);
function equal(a,b) {
  return typeof a === 'string' && typeof b === 'string' && a.length === b.length &&
    crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
}
function httpsOrigin(raw) {
  try { const u = new URL(raw); return u.protocol === 'https:' && !u.username && !u.password &&
      u.pathname === '/' && !u.search && !u.hash ? u.origin : null; } catch { return null; }
}
function config(env = process.env, requestHostname = '') {
  const primary = httpsOrigin(env.CBI_PORTAL_BASE_URL);
  const extra = httpsOrigin(env.CBI_PORTAL_EXTRA_URL);
  // Never construct an OAuth redirect from an untrusted request hostname.
  const origin = extra && requestHostname === new URL(extra).hostname ? extra : primary;
  const toolsOrigin = httpsOrigin(env.CBI_PORTAL_WORKSPACE_TOOLS_URL);
  const workspace = env.CBI_PORTAL_WORKSPACE_ENABLED === 'true' && !!origin &&
    !!toolsOrigin && new URL(toolsOrigin).hostname.endsWith('.'+new URL(origin).hostname);
  const domain = String(env.CBI_GOOGLE_WORKSPACE_DOMAIN || '').toLowerCase();
  const client = env.CBI_GOOGLE_CLIENT_ID || '';
  const secret = env.CBI_GOOGLE_CLIENT_SECRET || '';
  const sessionSecret = env.SESSION_SECRET || '';
  const enabled = env.CBI_CENTRAL_PORTAL_ENABLED === 'true';
  const google = enabled && origin && /^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain) &&
    client.endsWith('.apps.googleusercontent.com') && secret.length >= 16 && sessionSecret.length >= 32;
  return { enabled, google:!!google, origin, domain, client, secret,
    callback: origin ? origin+'/portal/google/callback' : null,
    workspace: !!workspace,
    transcripts: workspace ? toolsOrigin : httpsOrigin(env.TRANSCRIPTS_BASE_URL || 'https://cbitranscripts.up.railway.app'),
    carrier: env.CBI_CENTRAL_CARRIER_ENABLED === 'true' };
}
function beginFlow(cfg, now=Date.now()) {
  if (!cfg.google) throw Error('Google sign-in unavailable');
  const flow = { state:random(), nonce:random(), verifier:random(), started:now };
  const u = new URL(GOOGLE_AUTH);
  u.search = new URLSearchParams({client_id:cfg.client, redirect_uri:cfg.callback,
    response_type:'code', scope:'openid email profile', state:flow.state, nonce:flow.nonce,
    code_challenge:hash(flow.verifier), code_challenge_method:'S256', hd:cfg.domain,
    prompt:'select_account'}).toString();
  return { flow, url:u.toString() };
}
function checkFlow(flow,state,now=Date.now()) {
  if (!flow || !tokenOK(flow.state) || !tokenOK(flow.nonce) || !tokenOK(flow.verifier) ||
      !Number.isSafeInteger(flow.started) || now < flow.started || now-flow.started > MAX_FLOW_MS ||
      !tokenOK(state) || !equal(flow.state,state)) throw Error('Sign-in expired');
}
function decodeSegment(seg) {
  if (!/^[A-Za-z0-9_-]+$/.test(seg)) throw Error('Invalid ID token');
  return JSON.parse(Buffer.from(seg,'base64url').toString('utf8'));
}
function verifyIdToken(idToken,keys,cfg,nonce,now=Date.now()) {
  if(typeof idToken!=='string' || idToken.length>16000) throw Error('Invalid ID token');
  const parts=idToken.split('.');
  if(parts.length!==3) throw Error('Invalid ID token');
  const header=decodeSegment(parts[0]), claims=decodeSegment(parts[1]);
  if(header.alg!=='RS256' || typeof header.kid!=='string' || !/^[A-Za-z0-9_-]+$/.test(parts[2])) throw Error('Invalid signing algorithm');
  const matches=(Array.isArray(keys?.keys)?keys.keys:[]).filter(k=>k.kid===header.kid && k.kty==='RSA' && (!k.alg||k.alg==='RS256') && (!k.use||k.use==='sig'));
  if(matches.length!==1 || !crypto.verify('RSA-SHA256',Buffer.from(parts[0]+'.'+parts[1]),crypto.createPublicKey({key:matches[0],format:'jwk'}),Buffer.from(parts[2],'base64url'))) throw Error('Invalid signature');
  const t=Math.floor(now/1000);
  const aud=claims.aud;
  const audienceOK=typeof aud==='string' ? aud===cfg.client : Array.isArray(aud)&&aud.length>0&&aud.includes(cfg.client)&&claims.azp===cfg.client;
  if(!['accounts.google.com','https://accounts.google.com'].includes(claims.iss) ||
     !audienceOK || (claims.azp!==undefined && claims.azp!==cfg.client) ||
     !Number.isSafeInteger(claims.exp) || claims.exp<=t || !Number.isSafeInteger(claims.iat) || claims.iat>t+60 ||
     claims.iat<t-600 || (claims.nbf!==undefined && (!Number.isSafeInteger(claims.nbf)||claims.nbf>t)) ||
     !equal(claims.nonce,nonce) || claims.email_verified!==true || claims.hd!==cfg.domain ||
     typeof claims.sub!=='string' || !claims.sub || typeof claims.email!=='string') throw Error('Invalid identity');
  const email=claims.email.toLowerCase();
  if(!/^[^\s@]+@[^\s@]+$/.test(email)||email.split('@')[1]!==cfg.domain) throw Error('Wrong workspace');
  return {email,sub:claims.sub};
}
async function requestJson(url,options={},fetcher=fetch) {
  const r=await fetcher(url,{...options,redirect:'error',signal:AbortSignal.timeout(10000)});
  if(!r.ok) throw Error('Identity provider unavailable');
  return r.json();
}
async function exchangeGoogle(cfg,flow,code,fetcher=fetch) {
  if(typeof code!=='string'||code.length<10||code.length>2048) throw Error('Invalid authorization code');
  const t=await requestJson(GOOGLE_TOKEN,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},
    body:new URLSearchParams({code,client_id:cfg.client,client_secret:cfg.secret,redirect_uri:cfg.callback,grant_type:'authorization_code',code_verifier:flow.verifier})},fetcher);
  const keys=await requestJson(GOOGLE_KEYS,{},fetcher);
  return verifyIdToken(t.id_token,keys,cfg,flow.nonce);
}
async function activeAgent(db,email) {
  if(typeof email!=='string'||email.length>254) return null;
  const {rows}=await db.query('SELECT id, name, email, role FROM agents WHERE LOWER(email) = $1 AND active = TRUE LIMIT 2',[email.toLowerCase()]);
  if(rows.length!==1||!['admin','agent'].includes(rows[0].role)) return null;
  return rows[0];
}
const esc=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const CSS=`*{box-sizing:border-box}body{margin:0;background:#f4f2ee;color:#18273a;font:15px system-ui,-apple-system,sans-serif}header{background:#0f2644;color:#fff;padding:20px max(24px,calc((100% - 1080px)/2));display:flex;align-items:center;justify-content:space-between;gap:18px}header strong{font-size:17px;white-space:nowrap}header a,header button{color:white;background:none;border:1px solid #7790a7;padding:8px 12px;border-radius:7px;font:inherit;text-decoration:none;cursor:pointer}main{max-width:1080px;margin:0 auto;padding:52px 24px}h1{font-size:34px;margin:6px 0 12px;letter-spacing:-.8px}p{line-height:1.5;color:#526174}small{color:#687484}section{display:grid;grid-template-columns:repeat(3,1fr);gap:18px;margin-top:30px}.card{display:flex;flex-direction:column;background:white;border:1px solid #dedbd5;border-radius:12px;padding:24px;min-height:200px;box-shadow:0 1px 3px #1a294008}h2{font-size:20px;margin:0 0 10px}.card p{margin:0 0 24px;flex:1}.button{background:#0f2644;color:white;padding:11px 14px;border-radius:7px;display:inline-block;text-decoration:none;text-align:center;font-weight:600}.button.secondary{color:#0f2644;background:white;border:1px solid #9eaebd}.disabled{color:#66717d;border:1px solid #dce1e5;border-radius:6px;padding:10px;text-align:center}.login{max-width:460px;margin:95px auto 0;background:white;border:1px solid #dedbd5;border-top:4px solid #0f2644;border-radius:12px;padding:32px}.login .button{width:100%;margin-top:12px}.error{background:#fff2f1;padding:12px;border-radius:6px;color:#861a1a}@media(max-width:750px){section{grid-template-columns:1fr}header{flex-wrap:wrap}main{padding-top:28px}.login{margin:40px auto 0}}`;
function page(title,body) {return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)} — CBI Portal</title><style>${CSS}</style></head><body>${body}</body></html>`;}
function loginPage(cfg,failed=false) {
  return page('Sign in',`<main><div class="login"><h1>CBI Portal</h1><p>Columbia Basin Insurance</p><p>Use your authorized agency Google Workspace account.</p>${failed?'<p class="error">Could not sign in. Confirm your account is active and try again.</p>':''}${cfg.google?'<a class="button" href="/portal/google">Sign in with Google</a>':'<p>Google sign-in is not configured yet.</p>'}<a class="button secondary" href="/login">Existing agency sign-in</a></div></main>`);
}
function dashboard(cfg,agent,csrf) {
  return page('Dashboard',`<header><strong>Columbia Basin Insurance</strong><form method="post" action="/portal/logout"><input type="hidden" name="csrf" value="${esc(csrf)}"><button type="submit">Sign out</button></form></header><main><small>Agency workspace</small><h1>Welcome, ${esc(agent.name||agent.email)}</h1><p>Open an agency tool using your existing account.</p><section><article class="card"><h2>E&amp;O Forms</h2><p>Manage forms, signed documents and requests.</p><a class="button" href="/">Open E&amp;O Forms</a></article><article class="card"><h2>CBI Transcripts</h2><p>Review calls and complete agency CRM notes.</p>${cfg.transcripts?'<a class="button" href="/portal/launch/transcripts">Open CBI Transcripts</a>':'<span class="disabled">Not configured</span>'}</article><article class="card"><h2>Carrier Connect</h2><p>Navigate carrier IVRs and transfer to your RingCentral line.</p>${cfg.carrier&&cfg.transcripts&&agent.role==='admin'?'<a class="button" href="/portal/launch/carrier">Open Carrier Connect</a>':'<span class="disabled">Restricted pilot · Not enabled</span>'}</article></section>${agent.role==='admin'?'<p><a href="/admin/agents">Manage agency users</a></p>':''}</main>`);
}
/* Both tools sign in to the same transcripts app, which creates the user on a
   first visit. Opened together they can each try to create it and one fails, so
   Carrier Connect waits for Transcripts, or 15 seconds if that never loads. */
const CARRIER_LOADER=`(function(){var c=document.querySelector('iframe[data-src]'),t=document.querySelector('iframe[title="CBI Transcripts"]');function go(){if(c.dataset.src){c.src=c.dataset.src;delete c.dataset.src;}}t.addEventListener('load',go,{once:true});setTimeout(go,15000);})();`;
function workspacePage(cfg,agent,csrf,nonce='') {
  const iframe = (title,src,attr='src') => `<article class="workspace-panel"><h2>${esc(title)}</h2><iframe title="${esc(title)}" ${attr}="${esc(src)}" loading="eager" referrerpolicy="no-referrer"></iframe></article>`;
  const allowed = cfg.carrier && cfg.transcripts && agent.role === 'admin';
  return page('Workspace',`<style>.workspace{max-width:none;padding:18px 24px 36px}.workspace h1{font-size:24px;margin:0 0 4px}.workspace small{display:block;margin-bottom:14px}.workspace-grid{grid-template-columns:repeat(2,minmax(0,1fr));gap:14px;margin-top:12px}.workspace-panel{border:1px solid #dedbd5;background:white;border-radius:12px;overflow:hidden}.workspace-panel:first-child{grid-column:1/-1}.workspace-panel h2{padding:12px 16px;margin:0;border-bottom:1px solid #dedbd5;font-size:16px}.workspace-panel iframe{display:block;width:100%;height:78vh;min-height:590px;border:0;background:#fff}.workspace-panel:not(:first-child) iframe{height:84vh}@media(max-width:1100px){.workspace-grid{grid-template-columns:1fr}.workspace-panel:first-child{grid-column:auto}}</style><header><strong>Columbia Basin Insurance</strong><form method="post" action="/portal/logout"><input type="hidden" name="csrf" value="${esc(csrf)}"><button type="submit">Sign out of all tools</button></form></header><main class="workspace"><h1>Agency workspace</h1><small>Signed in as ${esc(agent.name||agent.email)} · Isolated read-only pilot</small><section class="workspace-grid">${iframe('E&O Forms','/')}${iframe('CBI Transcripts','/portal/launch/transcripts')}${allowed?iframe('Carrier Connect','/portal/launch/carrier','data-src'):''}</section></main>${allowed?`<script nonce="${esc(nonce)}">${CARRIER_LOADER}</script>`:''}`);
}
function headers(res) {
  res.set('Cache-Control','no-store'); res.set('Referrer-Policy','no-referrer');
  res.set('Content-Security-Policy',"default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
}
const save = session => new Promise((resolve,reject)=>session.save(err=>err?reject(err):resolve()));
const regenerate = req => new Promise((resolve,reject)=>req.session.regenerate(err=>err?reject(err):resolve()));
function registerCentralPortal(app,db,env=process.env) {
  const cfg=(req)=>config(env,req?.hostname);
  async function current(req) {
    if(!req.session?.agentId||!req.session.email) return null;
    const agent=await activeAgent(db,req.session.email);
    return agent&&String(agent.id)===String(req.session.agentId)?agent:null;
  }
  const gate=(req,res,next)=>{headers(res); if(!cfg(req).enabled)return res.sendStatus(404);next();};
  app.get('/portal',gate,async(req,res)=>{
    try {const agent=await current(req);
      if(!agent) return res.status(200).send(loginPage(cfg(req),req.query.error==='1'));
      if(!tokenOK(req.session.cbiPortalCsrf)){req.session.cbiPortalCsrf=random();await save(req.session);}
      const c=cfg(req);
      // The CSRF-protected logout POST redirects only to this configured companion origin.
      const logoutOrigin = env.CBI_CENTRAL_LOGOUT_ENABLED==='true' && c.transcripts ? ' '+c.transcripts : '';
      res.set('Content-Security-Policy', `default-src 'none'; style-src 'unsafe-inline'; form-action 'self'${logoutOrigin}; frame-ancestors 'none'; base-uri 'none'`);
      if(c.workspace) {
        const nonce=random();
        res.set('Content-Security-Policy', `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; form-action 'self'${logoutOrigin}; frame-src 'self' ${c.transcripts}; frame-ancestors 'none'; base-uri 'none'`);
        return res.send(workspacePage(c,agent,req.session.cbiPortalCsrf,nonce));
      }
      res.send(dashboard(c,agent,req.session.cbiPortalCsrf));
    } catch {res.status(503).send('Portal temporarily unavailable');}
  });
  app.get('/portal/google',gate,async(req,res)=>{
    if(!cfg(req).google)return res.redirect(303,'/portal?error=1');
    try {const {flow,url}=beginFlow(cfg(req)); req.session.cbiGoogleFlow=flow;await save(req.session);res.redirect(303,url);}
    catch {res.redirect(303,'/portal?error=1');}
  });
  app.get('/portal/google/callback',gate,async(req,res)=>{
    const flow=req.session?.cbiGoogleFlow;
    try {
      if(req.session){delete req.session.cbiGoogleFlow;await save(req.session);}
      if(!cfg(req).google||req.query.error)throw Error('Google sign-in declined');
      checkFlow(flow,req.query.state);
      const identity=await exchangeGoogle(cfg(req),flow,req.query.code);
      const agent=await activeAgent(db,identity.email);
      if(!agent)throw Error('No active agency account');
      await regenerate(req);
      Object.assign(req.session,{agentId:agent.id,agentName:agent.name,email:agent.email,role:agent.role,cbiPortalCsrf:random()});
      await save(req.session);
      res.redirect(303,'/portal');
    }catch{res.redirect(303,'/portal?error=1');}
  });
  app.get('/portal/launch/:tool',gate,async(req,res)=>{
    try {
      const agent=await current(req), c=cfg(req);
      if(!agent)return res.redirect(303,'/portal');
      const tool=req.params.tool;
      if(!c.transcripts||!['transcripts','carrier'].includes(tool))return res.sendStatus(404);
      if(tool==='carrier'&&(!c.carrier||agent.role!=='admin'))return res.sendStatus(403);
      const code=random(), digest=crypto.createHash('sha256').update(code).digest('hex');
      // Reuse the existing one-time SSO table. Both tools are in the *same* transcript app.
      await db.query('DELETE FROM portal_sso_codes WHERE expires_at < NOW() OR used_at IS NOT NULL');
      await db.query(`INSERT INTO portal_sso_codes (code_hash,agent_id,agent_name,email,role,expires_at) VALUES ($1,$2,$3,$4,$5,NOW() + INTERVAL '60 seconds')`,[digest,agent.id,agent.name,agent.email,agent.role]);
      const u=new URL('/sso',c.transcripts);
      u.searchParams.set('code',code);
      if(tool==='carrier')u.searchParams.set('destination','carrier');
      res.redirect(303,u.toString());
    }catch{res.status(503).send('Could not open the agency tool; try again.');}
  });
  app.post('/portal/logout',gate,(req,res)=>{
    // The E&O panel shares this session and has its own sign-out, so the session
    // may be gone, or replaced by a new one, while this page is still open. With
    // nobody signed in there is nothing here to protect; carry on and clear the
    // other tools. Sec-Fetch-Site is set by the browser, not by the page.
    const tokenMatches=tokenOK(req.session?.cbiPortalCsrf)&&tokenOK(req.body?.csrf)&&equal(req.session.cbiPortalCsrf,req.body.csrf);
    if(req.session?.agentId&&!tokenMatches&&req.get('sec-fetch-site')!=='same-origin')return res.sendStatus(403);
    req.session.destroy(err=>{
      if(err)return res.status(503).send('Could not sign out; try again.');
      res.clearCookie('connect.sid',{path:'/',httpOnly:true,secure:true,sameSite:'none'});
      // The destination app clears its own cookie, then returns to the portal.
      const c=cfg(req);
      res.redirect(303,c.transcripts&&env.CBI_CENTRAL_LOGOUT_ENABLED==='true'?c.transcripts+'/portal/logout':'/portal');
    });
  });
}
module.exports={config,beginFlow,checkFlow,verifyIdToken,exchangeGoogle,activeAgent,registerCentralPortal,dashboard,loginPage,workspacePage};
