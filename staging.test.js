'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const staging=require('./staging');
test('test mode is off unless explicitly enabled',()=>{assert.equal(staging.enabled({}),false);assert.equal(staging.enabled({CBI_ISOLATED_TEST:'true'}),true)});
test('test roster supports roles and inactive accounts, and rejects mistakes',()=>{
  const list=staging.testAgents({CBI_PORTAL_TEST_AGENTS:'A@x.com:admin, b@x.com:agent,c@x.com:agent:inactive'});
  assert.deepEqual(list.map(a=>[a.email,a.role,a.active]),[['a@x.com','admin',true],['b@x.com','agent',true],['c@x.com','agent',false]]);
  for(const bad of ['a@x.com','a@x.com:owner','nobody:agent','a@x.com:agent:off','a@x.com:agent,a@x.com:admin'])assert.throws(()=>staging.testAgents({CBI_PORTAL_TEST_AGENTS:bad}));
});
test('refuses a database that holds records',async()=>{
  const db=n=>({query:async q=>({rows:q.includes('to_regclass')?[{present:true}]:Array(n).fill({})})});
  await assert.rejects(staging.assertTestDatabase(db(1)),/already holds records/);
  await staging.assertTestDatabase(db(0));
});
test('startup retries, then gives up',async()=>{
  let n=0;assert.equal(await staging.withRetries(async()=>{if(++n<3)throw Error('down');return 'up'},{attempts:3,delayMs:0}),'up');
  await assert.rejects(staging.withRetries(async()=>{throw Error('down')},{attempts:2,delayMs:0}),/down/);
});

test('the portal address forwards to the live hub', () => {
  const go = (hostname, path) => {
    let to = null, passed = false;
    staging.toLiveHub({ hostname, path }, { set() {}, redirect: (code, url) => { to = `${code} ${url}`; } }, () => { passed = true; });
    return passed ? 'passed' : to;
  };
  const hub = '303 https://sign.columbiabasininsurance.com';
  assert.equal(go('portal.columbiabasininsurance.com', '/'), hub + '/');
  assert.equal(go('portal.columbiabasininsurance.com', '/payments'), hub + '/payments');
  assert.equal(go('PORTAL.columbiabasininsurance.com', '/portal/launch/carrier'), hub + '/');
  assert.equal(go('portal.columbiabasininsurance.com', '//evil.example'), hub + '/');
  assert.equal(go('portal.columbiabasininsurance.com', '/health'), 'passed');
  assert.equal(go('other.up.railway.app', '/'), 'passed');
});
