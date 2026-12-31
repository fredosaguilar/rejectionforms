'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const {config,beginFlow,checkFlow,verifyIdToken,activeAgent,dashboard,loginPage,registerCentralPortal}=require('./cbi_google_portal');
const base={CBI_CENTRAL_PORTAL_ENABLED:'true',CBI_PORTAL_BASE_URL:'https://portal.example.com',CBI_GOOGLE_WORKSPACE_DOMAIN:'example.com',CBI_GOOGLE_CLIENT_ID:'demo.apps.googleusercontent.com',CBI_GOOGLE_CLIENT_SECRET:'fake-secret-for-testing',SESSION_SECRET:'x'.repeat(40),CBI_CENTRAL_CARRIER_ENABLED:'true'};
const cfg=config(base), now=Date.now(), flow=beginFlow(cfg,now).flow;
const {privateKey,publicKey}=crypto.generateKeyPairSync('rsa',{modulusLength:2048});
const jwk={...publicKey.export({format:'jwk'}),kid:'test-key',alg:'RS256',use:'sig'}, keys={keys:[jwk]};
const claims={iss:'https://accounts.google.com',aud:cfg.client,sub:'demo-user',email:'employee@example.com',email_verified:true,hd:'example.com',nonce:flow.nonce,iat:Math.floor(now/1000),exp:Math.floor(now/1000)+300};
function sign(overrides={},header={}){const enc=x=>Buffer.from(JSON.stringify(x)).toString('base64url');const msg=enc({alg:'RS256',kid:'test-key',...header})+'.'+enc({...claims,...overrides});return msg+'.'+crypto.sign('RSA-SHA256',Buffer.from(msg),privateKey).toString('base64url');}
test('disabled by default',()=>{assert.equal(config({}).enabled,false);assert.equal(config({}).google,false)});
test('requires strong session secret, HTTPS and domain',()=>{for(const change of [{SESSION_SECRET:'bad'},{CBI_PORTAL_BASE_URL:'http://portal.example.com'},{CBI_GOOGLE_WORKSPACE_DOMAIN:''},{CBI_PORTAL_BASE_URL:'https://portal.example.com/extra'}])assert.equal(config({...base,...change}).google,false)});
test('Google request contains nonce, state, PKCE and minimal scopes',()=>{const {url,flow}=beginFlow(cfg);const u=new URL(url);assert.equal(u.origin,'https://accounts.google.com');assert.equal(u.searchParams.get('state'),flow.state);assert.equal(u.searchParams.get('nonce'),flow.nonce);assert.equal(u.searchParams.get('code_challenge_method'),'S256');assert.equal(u.searchParams.get('scope'),'openid email profile');assert.ok(!url.includes(flow.verifier));assert.doesNotThrow(()=>checkFlow(flow,flow.state))});
test('reject mismatched, expired and future state',()=>{assert.throws(()=>checkFlow(flow,'x'.repeat(43),now));assert.throws(()=>checkFlow(flow,flow.state,now+301000));assert.throws(()=>checkFlow(flow,flow.state,now-1))});
test('valid signed identity',()=>assert.deepEqual(verifyIdToken(sign(),keys,cfg,flow.nonce,now),{email:'employee@example.com',sub:'demo-user'}));
for(const [name,patch] of Object.entries({wrong_audience:{aud:'other'},wrong_issuer:{iss:'https://invalid.example.com'},wrong_domain:{hd:'other.com'},personal_account:{hd:undefined},wrong_email:{email:'user@other.com'},unverified:{email_verified:false},expired:{exp:Math.floor(now/1000)-1},future:{iat:Math.floor(now/1000)+200},wrong_nonce:{nonce:'bad'},wrong_azp:{azp:'other'}}))test('reject '+name,()=>assert.throws(()=>verifyIdToken(sign(patch),keys,cfg,flow.nonce,now)));
test('reject unsupported algorithms and bad signatures',()=>{assert.throws(()=>verifyIdToken(sign({}, {alg:'none'}),keys,cfg,flow.nonce,now));assert.throws(()=>verifyIdToken(sign(),{keys:[{...jwk,n:jwk.n.slice(0,-5)+'ABCDE'}]},cfg,flow.nonce,now))});
test('existing active role only, ambiguous users rejected',async()=>{let args;const agent={id:7,email:'employee@example.com',name:'Employee',role:'agent'};const db={query:async(...a)=>{args=a;return{rows:[agent]}}};assert.deepEqual(await activeAgent(db,agent.email),agent);assert.match(args[0],/active = TRUE/);assert.deepEqual(args[1],[agent.email]);assert.equal(await activeAgent({query:async()=>({rows:[]})},agent.email),null);assert.equal(await activeAgent({query:async()=>({rows:[agent,agent]})},agent.email),null);assert.equal(await activeAgent({query:async()=>({rows:[{...agent,role:'owner'}]})},agent.email),null)});
test('carrier admin-only, escaped dashboard output',()=>{const html=dashboard(cfg,{name:'<script>alert(1)</script>',role:'agent'},'fake');assert.match(html,/&lt;script&gt;/);assert.ok(!html.includes('href="/portal/launch/carrier"'));assert.match(dashboard(cfg,{role:'admin'},'fake'),/href="\/portal\/launch\/carrier"/);assert.match(loginPage(cfg),/Sign in with Google/);assert.ok(!loginPage(config({})).includes('href="/portal/google"'))});
test('feature-off gate never queries DB or changes sessions',()=>{const calls=[];const app={get:(...args)=>calls.push(args),post:(...args)=>calls.push(args)};registerCentralPortal(app,{query:()=>assert.fail('DB touched')},{});const [path,gate]=calls[0];assert.equal(path,'/portal');let status;gate({}, {set(){},sendStatus(x){status=x}},()=>assert.fail('next called'));assert.equal(status,404)});
test('custom domain alias uses exact configured host and preserves temporary callback',()=>{
  const env={...base,CBI_PORTAL_EXTRA_URL:'https://portal.acme.test',CBI_PORTAL_WORKSPACE_TOOLS_URL:'https://tools.portal.acme.test',CBI_PORTAL_WORKSPACE_ENABLED:'true'};
  assert.equal(config(env,'portal.acme.test').callback,'https://portal.acme.test/portal/google/callback');
  assert.equal(config(env,'malicious.test').callback,'https://portal.example.com/portal/google/callback');
  assert.equal(config(env,'portal.acme.test').workspace,true);
  assert.equal(config(env,'portal.example.com').workspace,false);
  assert.equal(config({...env,CBI_PORTAL_WORKSPACE_TOOLS_URL:'https://portal.acme.test.evil.test'},'portal.acme.test').workspace,false);
});
test('workspace autoloads all three admin tools and restricts carrier for agents',()=>{
  const {workspacePage}=require('./cbi_google_portal');
  const html=workspacePage({...cfg,workspace:true},{role:'admin',name:'<script>'},'csrf');
  assert.match(html,/iframe title="E&amp;O Forms" src="\/"/);
  assert.match(html,/iframe title="CBI Transcripts" src="\/portal\/launch\/transcripts"/);
  assert.match(html,/iframe title="Carrier Connect" data-src="\/portal\/launch\/carrier"/);
  assert.match(html,/&lt;script&gt;/);
  assert.doesNotMatch(workspacePage(cfg,{role:'agent'},'csrf'),/iframe title="Carrier Connect"/);
});
test('sign out works without a session, and still rejects a cross-site request with one',()=>{
  const posts={},app={get(){},post:(p,...h)=>{posts[p]=h[h.length-1]}};
  registerCentralPortal(app,{},{...base,TRANSCRIPTS_BASE_URL:'https://tools.example.com',CBI_CENTRAL_LOGOUT_ENABLED:'true'});
  const run=(session,body={},site='cross-site')=>{let out;
    posts['/portal/logout']({session:{...session,destroy:cb=>cb()},body,hostname:'portal.example.com',get:()=>site},
      {sendStatus:s=>{out=s},clearCookie(){},redirect:(s,u)=>{out=u}});return out;};
  const done='https://tools.example.com/portal/logout',token='a'.repeat(43);
  assert.equal(run({}),done);
  assert.equal(run({agentId:1,cbiPortalCsrf:token}),403);
  assert.equal(run({agentId:1,cbiPortalCsrf:token},{csrf:token}),done);
  assert.equal(run({agentId:1},{csrf:token},'same-origin'),done);
});
