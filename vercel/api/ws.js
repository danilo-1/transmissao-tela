import http from 'node:http';
import { getCache } from '@vercel/functions';
import { attachSignaling } from '../lib/signaling.js';

const server = http.createServer((req, res) => {
  res.writeHead(426, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('Este endereço só aceita WebSocket.');
});

attachSignaling(server, { getStore: () => getCache({ namespace: 'transmissao-tela' }) });

export default server;
