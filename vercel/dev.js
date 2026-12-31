// Roda o site no seu PC, sem o Vercel: node dev.js
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import config from './api/config.js';
import { attachSignaling } from './lib/signaling.js';

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };

export function createDevServer(options = {}) {
  const server = http.createServer(async (req, res) => {
    const { pathname } = new URL(req.url, 'http://x');
    if (pathname === '/api/config') return config(req, res);
    let file = pathname === '/' ? '/index.html' : pathname;
    if (/^\/s\/[\w-]+$/.test(pathname)) file = '/index.html';
    try {
      if (!/^\/[\w-]+\.\w+$/.test(file)) throw new Error('não existe');
      const body = await readFile(new URL(`./public${file}`, import.meta.url));
      res.writeHead(200, { 'Content-Type': `${TYPES[extname(file)] || 'text/plain'}; charset=utf-8` });
      res.end(body);
    } catch {
      res.writeHead(404).end('Não encontrado');
    }
  });
  const wss = attachSignaling(server, options);
  return { server, wss };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = process.env.PORT || 3000;
  createDevServer().server.listen(port, () => console.log(`http://localhost:${port}`));
}
