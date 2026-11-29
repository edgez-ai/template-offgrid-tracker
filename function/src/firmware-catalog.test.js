import assert from 'node:assert/strict';
import { test } from 'node:test';
import { firmwareCatalog } from './firmware-catalog.js';
function fixture() {
  let calls = 0;
  return { get calls() { return calls; }, args: { req: { headers: { 'x-appwrite-user-jwt': 'user-jwt', 'x-appwrite-key': 'server-key' } }, res: { json: (body, status, headers) => ({ body, status, headers }) }, body: { action: 'firmware.list' }, endpoint: 'https://api.example/v1', project: 'tracker', authenticate: async jwt => assert.equal(jwt, 'user-jwt'), request: async (url, options) => { calls++; assert.equal(options.headers['x-appwrite-project'], 'tracker'); assert.equal(options.headers['x-appwrite-key'], 'server-key'); assert.ok(url.startsWith('https://api.example/v1/devices/firmwares')); return Response.json({ firmwares: [{ $id: 'r', target: 'ez-dev54', variant: 'a', version: '1', manifest: {}, $permissions: ['private'], internal: 'hidden' }], urls: { f: 'opaque' } }); } } };
}
test('signed-in catalog read strips administrative fields and stays project-scoped', async () => {
  const f=fixture(); const r=await firmwareCatalog(f.args); assert.equal(r.status,200); assert.equal(r.headers['cache-control'],'no-store'); assert.equal(r.body.firmwares[0].$permissions,undefined); assert.equal(r.body.firmwares[0].internal,undefined); assert.equal(f.calls,1);
});
test('missing or invalid JWT cannot read metadata or mint file capabilities', async () => {
  for (const mode of ['missing','invalid']) { const f=fixture(); if(mode==='missing')delete f.args.req.headers['x-appwrite-user-jwt']; else f.args.authenticate=async()=>{throw Error('invalid');}; const r=await firmwareCatalog(f.args); assert.equal(r.status,401); assert.equal(f.calls,0); }
});
test('download bridge accepts release IDs only and never arbitrary project/URL/action', async () => {
  const f=fixture(); f.args.body={action:'firmware.downloads',firmwareId:'release-1',project:'other',url:'https://evil.test'}; assert.equal((await firmwareCatalog(f.args)).status,200);
  f.args.body={action:'firmware.downloads',firmwareId:'../other'}; assert.equal((await firmwareCatalog(f.args)).status,400);
  f.args.body={action:'firmware.delete'}; assert.equal((await firmwareCatalog(f.args)).status,400); assert.equal(f.calls,1);
});
test('upstream errors and keys are never reflected into the client response', async () => {
  const f=fixture(); f.args.request=async()=>{throw Error('server-key');}; const r=await firmwareCatalog(f.args); assert.equal(r.status,502); assert.ok(!JSON.stringify(r).includes('server-key'));
});
