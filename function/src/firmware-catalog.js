import { Account, Client } from 'node-appwrite';

/** Project-user read bridge. The native catalog's administration stays server-side. */
export async function firmwareCatalog({ req, res, body, endpoint, project, request = fetch, authenticate }) {
  const reply = (payload, status = 200) => res.json(payload, status, { 'cache-control': 'no-store' });
  const jwt = req.headers['x-appwrite-user-jwt'];
  if (!jwt || req.headers['x-appwrite-trigger'] === 'event' || req.headers['x-appwrite-trigger'] === 'schedule')
    return reply({ error: 'Sign in to access firmware.' }, 401);
  try {
    // Verify JWT with Auth; never trust a caller-supplied user-id or project-id.
    if (authenticate) await authenticate(jwt);
    else await new Account(new Client().setEndpoint(endpoint).setProject(project).setJWT(jwt)).get();
  } catch { return reply({ error: 'Sign in to access firmware.' }, 401); }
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
