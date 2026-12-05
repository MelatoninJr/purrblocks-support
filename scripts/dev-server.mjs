/* Local stand-in for `vercel dev`: serves the static site and runs api/*.js (Web-standard GET/POST/OPTIONS exports)
   the way Vercel does, with a file store in .data/ instead of Redis. Nothing leaves this machine.
     npm run dev            -> http://localhost:3005   (PORT=... to change)
   The admin token is read from .secrets/grants-admin-token (git-ignored). Make one with:
     mkdir -p .secrets && node -e "console.log(require('crypto').randomBytes(24).toString('base64url'))" > .secrets/grants-admin-token */
import http from 'node:http';
import { promises as fs, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
process.chdir(ROOT);
process.env.GRANTS_DEV_STORE = '1';
try { process.env.GRANTS_ADMIN_TOKEN = process.env.GRANTS_ADMIN_TOKEN || readFileSync('.secrets/grants-admin-token', 'utf8').trim(); } catch(e){}
const PORT = +process.env.PORT || 3005;
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.woff2': 'font/woff2', '.txt': 'text/plain' };

http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  try {
    const m = url.pathname.match(/^\/api\/([\w-]+)$/);
    if (m){
      const mod = await import(pathToFileURL(path.join(ROOT, 'api', m[1] + '.js')).href);
      const fn = mod[req.method];
      if (!fn){ res.writeHead(405).end(); return; }
      const chunks = []; for await (const c of req) chunks.push(c);
      const body = ['GET', 'HEAD'].includes(req.method) ? undefined : Buffer.concat(chunks);
      const r = await fn(new Request(url, { method: req.method, headers: req.headers, body }));
      res.writeHead(r.status, Object.fromEntries(r.headers));
      res.end(Buffer.from(await r.arrayBuffer()));
      return;
    }
    /* cleanUrls: /admin -> admin/index.html or admin.html */
    let p = path.join(ROOT, decodeURIComponent(url.pathname));
    if (!p.startsWith(ROOT) || /\/\.|\/api\//.test(p.slice(ROOT.length))){ res.writeHead(404).end(); return; }
    for (const cand of [p, path.join(p, 'index.html'), p + '.html']){
      try { const st = await fs.stat(cand); if (st.isFile()){ res.writeHead(200, { 'Content-Type': TYPES[path.extname(cand)] || 'application/octet-stream', 'Cache-Control': 'no-store' }); res.end(await fs.readFile(cand)); return; } } catch(e){}
    }
    res.writeHead(404).end('Not found');
  } catch(e){ console.error(e); res.writeHead(500).end('Server error'); }
}).listen(PORT, () => console.log(`purrblocks-support dev: http://localhost:${PORT}  (admin token ${process.env.GRANTS_ADMIN_TOKEN ? 'loaded' : 'MISSING'})`));
