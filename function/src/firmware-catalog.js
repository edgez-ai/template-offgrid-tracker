import { Account, Client, Query, Teams } from 'node-appwrite';

/** Project-user read bridge. The native catalog's administration stays server-side. */
export async function firmwareCatalog({ req, res, body, endpoint, project, request = fetch, authenticate, memberships }) {
  const reply = (payload, status = 200) => res.json(payload, status, { 'cache-control': 'no-store' });
  const jwt = req.headers['x-appwrite-user-jwt'];
  if (!jwt || req.headers['x-appwrite-trigger'] === 'event' || req.headers['x-appwrite-trigger'] === 'schedule')
    return reply({ error: 'Sign in to access firmware.' }, 401);
  const teamId = 'tracker-flash-operators';
  let account, client;
  try {
    client = new Client().setEndpoint(endpoint).setProject(project).setJWT(jwt);
    account = authenticate ? await authenticate(jwt) : await new Account(client).get();
  } catch { return reply({ error: 'Sign in to access firmware.' }, 401); }
  const denied = () => reply({ error: 'Join Tracker Flash Operators to use the flash station.' }, 403);
  if (!account?.status || !account.$id) return denied();
  try {
    // Use only the invoking session. Never use the Function key for membership.
    const options = {teamId, queries:[Query.equal('userId', [account.$id])]};
    const result = memberships ? await memberships(options) : await new Teams(client).listMemberships(options);
    if (!result.memberships.some(m => m.teamId === teamId && m.userId === account.$id && m.confirm === true))
      return denied();
  } catch { return denied(); }
  if (body.action === 'firmware.enroll') {
    const {serial, firmwareId, digest} = body;
    if (typeof serial !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,31}$/.test(serial) ||
        typeof firmwareId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,35}$/.test(firmwareId) ||
        typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest))
      return reply({error:'Invalid enrollment.'},400);
    try {
      const response = await request(endpoint.replace(/\/$/, '') + '/devices', {
        method:'POST', redirect:'error', signal:AbortSignal.timeout(12000),
        headers:{'x-appwrite-project':project,'x-appwrite-key':req.headers['x-appwrite-key'],'content-type':'application/json'},
        body: JSON.stringify({serial,name:serial,protocol:'mqtt',permissions:[],
          metadata:{firmwareId,_trackerClaim:{digest,owner:"",revision:"initial"}}})
      });
      if (response.status === 409) return reply({error:'Serial already exists. Do not reflash. Contact a project administrator.'},409);
      if (response.status === 201) {
        const device = await response.json();
        if (device.serial === serial && typeof device.$id === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,35}$/.test(device.$id))
          return reply({deviceId:device.$id,project,serial});
      }
    } catch { /* Suppress upstream errors and request data. */ }
    return reply({error:'Device enrollment could not be confirmed.'},502);
  }
  let path;
  let method;
  if (body.action === 'firmware.list') { path = '/devices/firmwares'; method = 'GET'; }
  else if (body.action === 'firmware.downloads' && typeof body.firmwareId === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,35}$/.test(body.firmwareId)) {
    path = `/devices/firmwares/${encodeURIComponent(body.firmwareId)}/downloads`; method = 'POST';
  } else return reply({ error: 'Invalid firmware request.' }, 400);
  try {
    const response = await request(endpoint.replace(/\/$/, '') + path, { method,
      headers: { 'x-appwrite-project': project, 'x-appwrite-key': req.headers['x-appwrite-key'], 'content-type': 'application/json' },
      redirect: 'error', signal: AbortSignal.timeout(12000), ...(method === 'POST' ? { body: '{}' } : {}) });
    if (!response.ok) return reply({ error: 'Private firmware catalog unavailable.' }, response.status === 404 ? 404 : 502);
    const payload = await response.json();
    if (method === 'GET') return reply({ firmwares: payload.firmwares.map(({ $id, target, variant, version, notes, manifest }) => ({ $id, target, variant, version, notes, manifest })) });
    return reply({ urls: payload.urls });
  } catch { return reply({ error: 'Private firmware request failed.' }, 502); }
}
