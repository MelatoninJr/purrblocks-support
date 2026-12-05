/* The dashboard's side of player grants (see api/_lib/grants.js). Every call needs
   Authorization: Bearer <GRANTS_ADMIN_TOKEN> (an env var on Vercel, never in git). Same origin as /admin, so no CORS.
   GET  /api/admin                                         -> { players: [{ code, grants: [{..., state}] }], types }
   POST /api/admin {"action":"create", code, type, amount?, cat?, message?, note?}  -> { ok, grant }
   POST /api/admin {"action":"revoke", code, id}           -> { ok } */
import { normCode, prettyCode, storeReady, loadAll, loadCode, saveCode, makeGrant, stateOf, prune, adminOk, json, TYPES } from './_lib/grants.js';

const view = g => Object.assign({}, g, { state: stateOf(g) });

export async function GET(req){
  if (!(await adminOk(req))) return json({ error: 'Wrong or missing admin token.' }, 401);
  if (!storeReady()) return json({ error: 'No store connected yet (see docs in api/_lib/grants.js).' }, 503);
  try {
    const players = (await loadAll())
      .map(p => ({ code: prettyCode(p.code), grants: p.grants.map(view).sort((a, b) => b.createdAt - a.createdAt) }))
      .filter(p => p.grants.length)
      .sort((a, b) => b.grants[0].createdAt - a.grants[0].createdAt);
    return json({ players, types: TYPES });
  } catch(e){ return json({ error: 'The store did not answer.' }, 503); }
}

export async function POST(req){
  if (!(await adminOk(req))) return json({ error: 'Wrong or missing admin token.' }, 401);
  if (!storeReady()) return json({ error: 'No store connected yet.' }, 503);
  let b = null;
  try { b = await req.json(); } catch(e){}
  if (!b) return json({ error: 'Bad request.' }, 400);
  const code = normCode(b.code);
  if (!code) return json({ error: 'A player code is 8 letters and numbers, like K7QM-2XPA.' }, 400);
  try {
    const list = (await loadCode(code));
    if (b.action === 'create'){
      const [g, err] = makeGrant(b);
      if (err) return json({ error: err }, 400);
      if (list.filter(x => stateOf(x) === 'pending').length >= 20) return json({ error: 'This player already has 20 gifts waiting.' }, 400);
      await saveCode(code, prune(list).concat(g));
      return json({ ok: true, grant: view(g), code: prettyCode(code) });
    }
    if (b.action === 'revoke'){
      const g = list.find(x => x.id === b.id);
      if (!g) return json({ error: 'No such gift.' }, 404);
      const s = stateOf(g);
      if (s !== 'pending' && s !== 'active') return json({ error: s === 'delivered' ? 'Already delivered; it cannot be taken back.' : 'Nothing to revoke.' }, 400);
      g.revokedAt = Date.now();
      await saveCode(code, list);
      return json({ ok: true });
    }
    return json({ error: 'Unknown action.' }, 400);
  } catch(e){ return json({ error: 'The store did not answer.' }, 503); }
}
