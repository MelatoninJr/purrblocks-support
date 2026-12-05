/* The app's side of player grants (see api/_lib/grants.js).
   GET  /api/grants?id=<install id>                  -> { code, grants: [...], revoked: [ids] }
   POST /api/grants  {"id": "...", "claimed": [ids]}  -> { ok, claimed: n }   (text/plain body, so no CORS preflight)
   Read-only apart from the claim marks: nothing here can create or change a grant. Any origin may call it (the app's
   web view is capacitor://localhost); there is no cookie or secret involved. */
import { codeOf, idOk, storeReady, loadCode, claim, forPlayer, json } from './_lib/grants.js';

const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Max-Age': '86400' };

export function OPTIONS(){ return new Response(null, { status: 204, headers: CORS }); }

export async function GET(req){
  const id = new URL(req.url).searchParams.get('id');
  if (!idOk(id)) return json({ error: 'bad id' }, 400, CORS);
  const code = codeOf(id);
  if (!storeReady()) return json({ code, grants: [], revoked: [] }, 200, CORS);
  try { return json(Object.assign({ code }, forPlayer(await loadCode(code))), 200, CORS); }
  catch(e){ return json({ error: 'unavailable' }, 503, CORS); }
}

export async function POST(req){
  let b = null;
  try { b = JSON.parse(await req.text()); } catch(e){}
  if (!b || !idOk(b.id) || !Array.isArray(b.claimed)) return json({ error: 'bad request' }, 400, CORS);
  const ids = b.claimed.filter(x => typeof x === 'string' && /^g_[\w-]{4,40}$/.test(x));
  if (!storeReady()) return json({ ok: false }, 503, CORS);
  try { return json({ ok: true, claimed: await claim(codeOf(b.id), ids) }, 200, CORS); }
  catch(e){ return json({ error: 'unavailable' }, 503, CORS); }
}
