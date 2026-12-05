/* Player grants: shared code for /api/grants (the app) and /api/admin (the dashboard).
   Files under api/_lib are not routes (Vercel skips names that start with "_").

   STORE. Upstash Redis over its REST API (Vercel Marketplace > Upstash for Redis, free tier). No npm packages.
   Env: KV_REST_API_URL + KV_REST_API_TOKEN (what the Vercel integration sets), or UPSTASH_REDIS_REST_URL + _TOKEN.
   Local only: GRANTS_DEV_STORE=1 keeps everything in .data/grants-dev.json instead (scripts/dev-server.mjs sets it).
   Keys:
     pg:grants      hash  player code -> JSON array of grants (only the admin API writes it)
     pg:c:<code>    hash  grant id -> claimed at (ms). The app writes here with HSETNX, so a claim never races the admin.

   PLAYER CODE. The app never sends its code, it sends its install id (the PostHog distinct_id, a random UUID that only
   the device knows). The code is derived from it here and in the game the same way, so knowing a player's code (which
   they share) is not enough to fetch or claim their grants: that needs the id behind it.
     code = Crockford base32 of the first 40 bits of SHA-256("purrblocks.player.v1:" + id), shown as XXXX-XXXX. */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';

const B32 = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
export function codeOf(id){
  const h = createHash('sha256').update('purrblocks.player.v1:' + id).digest();
  let bits = 0n;
  for (let i = 0; i < 5; i++) bits = (bits << 8n) | BigInt(h[i]);
  let s = '';
  for (let i = 7; i >= 0; i--) s += B32[Number((bits >> BigInt(i * 5)) & 31n)];
  return s;
}
/* What the owner types: any case, dashes or spaces, and the usual look-alikes (O for 0, I and L for 1). */
export function normCode(c){
  const s = String(c || '').toUpperCase().replace(/[\s\-_.]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
  return /^[0-9A-HJKMNP-TV-Z]{8}$/.test(s) ? s : '';
}
export const prettyCode = c => c.slice(0, 4) + '-' + c.slice(4);
const idOk = id => typeof id === 'string' && id.length >= 16 && id.length <= 64 && /^[\w-]+$/.test(id);
export { idOk };

/* -- store -- */
const RURL = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || '';
const RTOK = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || '';
const DEV = process.env.GRANTS_DEV_STORE === '1';
export const storeReady = () => DEV || !!(RURL && RTOK);

/* run Redis commands in one round trip; returns their results in order */
async function redis(cmds){
  if (DEV) return devRun(cmds);
  const r = await fetch(RURL.replace(/\/$/, '') + '/pipeline', {
    method: 'POST', headers: { Authorization: 'Bearer ' + RTOK, 'Content-Type': 'application/json' }, body: JSON.stringify(cmds),
  });
  if (!r.ok) throw new Error('store ' + r.status);
  const out = await r.json();
  return out.map(x => { if (x.error) throw new Error('store: ' + x.error); return x.result; });
}
/* the dev store: the same few hash commands, in a JSON file */
const DEV_FILE = path.join(process.cwd(), '.data', 'grants-dev.json');
async function devRun(cmds){
  let db = {};
  try { db = JSON.parse(await fs.readFile(DEV_FILE, 'utf8')); } catch(e){}
  const h = k => (db[k] = db[k] || {});
  const res = cmds.map(([op, k, ...a]) => {
    switch (op){
      case 'HGET': return k in db && a[0] in db[k] ? db[k][a[0]] : null;
      case 'HGETALL': return Object.entries(db[k] || {}).flat();
      case 'HSET': { let n = 0; for (let i = 0; i < a.length; i += 2){ if (!(a[i] in h(k))) n++; h(k)[a[i]] = String(a[i + 1]); } return n; }
      case 'HSETNX': if (a[0] in h(k)) return 0; h(k)[a[0]] = String(a[1]); return 1;
      case 'HDEL': { let n = 0; for (const f of a) if (db[k] && f in db[k]){ delete db[k][f]; n++; } return n; }
      default: throw new Error('dev store: ' + op);
    }
  });
  await fs.mkdir(path.dirname(DEV_FILE), { recursive: true });
  await fs.writeFile(DEV_FILE, JSON.stringify(db, null, 1));
  return res;
}
const pairs = flat => { const o = {}; for (let i = 0; i + 1 < (flat || []).length; i += 2) o[flat[i]] = flat[i + 1]; return o; };
const arr = s => { try { const a = JSON.parse(s || '[]'); return Array.isArray(a) ? a : []; } catch(e){ return []; } };

export async function loadCode(code){
  const [g, c] = await redis([['HGET', 'pg:grants', code], ['HGETALL', 'pg:c:' + code]]);
  return withClaims(arr(g), pairs(c));
}
export async function loadAll(){
  const [all] = await redis([['HGETALL', 'pg:grants']]);
  const by = pairs(all), codes = Object.keys(by);
  const claims = codes.length ? await redis(codes.map(k => ['HGETALL', 'pg:c:' + k])) : [];
  return codes.map((code, i) => ({ code, grants: withClaims(arr(by[code]), pairs(claims[i])) }));
}
function withClaims(list, claims){
  return list.map(g => { const at = +claims[g.id] || 0; return Object.assign({}, g, at ? { claimedAt: at } : {}); });
}
/* admin only: the stored list without the claims (they live in their own hash) */
export async function saveCode(code, list){
  const clean = list.map(({ claimedAt, ...g }) => g);
  await redis([['HSET', 'pg:grants', code, JSON.stringify(clean)]]);
}
export async function claim(code, ids){
  const known = new Set((await loadCode(code)).map(g => g.id)), now = Date.now();
  const mine = [...new Set(ids)].filter(id => known.has(id)).slice(0, 50);
  if (mine.length) await redis(mine.map(id => ['HSETNX', 'pg:c:' + code, id, String(now)]));
  return mine.length;
}

/* -- grants -- */
export const DAY = 864e5;
/* type: what it gives. amount: treats (treats), cats' worth of treats (cats), days (unlimited). cat: a cat key (cat). */
export const TYPES = {
  adfree:    { label: 'Ad-free (for keeps)' },
  treats:    { label: 'Treats', min: 1, max: 100000 },
  cats:      { label: "Treats worth N cats", min: 1, max: 30 },
  unlimited: { label: 'Unlimited treats for N days', min: 1, max: 365 },
  cat:       { label: 'A specific cat' },
};
/* the grant's state as the dashboard shows it */
export function stateOf(g, now = Date.now()){
  if (g.revokedAt) return 'revoked';
  if (!g.claimedAt) return 'pending';
  if (g.type === 'unlimited') return g.claimedAt + g.amount * DAY > now ? 'active' : 'expired';
  return 'delivered';
}
/* what the app gets: pending grants, unlimited ones still running, and running ones that were revoked (so it stops) */
export function forPlayer(list, now = Date.now()){
  const grants = [], revoked = [];
  for (const g of list){
    const running = g.type === 'unlimited' && g.claimedAt && g.claimedAt + g.amount * DAY > now;
    if (g.revokedAt){ if (running) revoked.push(g.id); continue; }
    if (!g.claimedAt || running){
      const o = { id: g.id, type: g.type };
      if (g.amount != null) o.amount = g.amount;
      if (g.cat) o.cat = g.cat;
      if (g.message) o.message = g.message;
      if (running) o.until = g.claimedAt + g.amount * DAY;
      grants.push(o);
    }
  }
  return { grants, revoked };
}
const clip = (s, n) => String(s || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, n);
/* validate a new grant from the dashboard; returns [grant, error] */
export function makeGrant(b){
  const type = String(b.type || '');
  const T = TYPES[type];
  if (!T) return [null, 'Pick a gift type.'];
  const g = { id: 'g_' + randomBytes(9).toString('base64url'), type, createdAt: Date.now() };
  if (T.max){
    const n = Math.floor(+b.amount);
    if (!(n >= T.min && n <= T.max)) return [null, `The number must be ${T.min} to ${T.max}.`];
    g.amount = n;
  }
  if (type === 'cat'){
    const k = clip(b.cat, 24).toLowerCase();
    if (!/^[a-z][a-z0-9_-]*$/.test(k)) return [null, 'Pick a cat.'];
    g.cat = k;
  }
  const message = clip(b.message, 140), note = clip(b.note, 200);
  if (message) g.message = message;
  if (note) g.note = note;
  return [g, ''];
}
/* Old finished grants are dropped when a player's list is written: done one-shots and expired or revoked ones, after 180 days. */
export const prune = (list, now = Date.now()) => list.filter(g => stateOf(g, now) === 'pending' || stateOf(g, now) === 'active' || now - (g.revokedAt || g.claimedAt || g.createdAt) < 180 * DAY);

/* -- http -- */
export const json = (body, status = 200, extra = {}) => new Response(JSON.stringify(body), {
  status, headers: Object.assign({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' }, extra),
});
/* Admin auth: Authorization: Bearer <GRANTS_ADMIN_TOKEN>. Compared in constant time; a wrong token waits a little. */
const sha = s => createHash('sha256').update(String(s)).digest();
export async function adminOk(req){
  const want = process.env.GRANTS_ADMIN_TOKEN || '';
  if (want.length < 24) return false;
  const got = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  const ok = timingSafeEqual(sha(got), sha(want));
  if (!ok) await new Promise(r => setTimeout(r, 600));
  return ok;
}
