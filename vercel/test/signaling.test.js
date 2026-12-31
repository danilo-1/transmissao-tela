import { test } from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { createDevServer } from '../dev.js';
import { roomFromKey } from '../lib/signaling.js';
import { fakeStore } from './fake-store.js';

const KEY = 'chave-secreta-de-teste-123456';
const ROOM = roomFromKey(KEY);
const PEER = 'pessoa-0001';

async function instance(t, options) {
  const { server, wss } = createDevServer({ pollMs: 30, answerPollMs: 20, ...options });
  await new Promise((r) => server.listen(0, r));
  t.after(() => {
    wss.clients.forEach((c) => c.terminate());
    server.close();
  });
  return server.address().port;
}

async function client(port, headers) {
  const ws = new WebSocket(`ws://localhost:${port}/api/ws`, { headers });
  const inbox = [];
  const waiting = [];
  ws.on('message', (raw) => {
    inbox.push(JSON.parse(raw));
    waiting.forEach((check) => check());
  });
  const closed = new Promise((r) => ws.on('close', (code) => r(code)));
  await new Promise((r) => ws.on('open', r));
  return {
    closed,
    inbox,
    close: () => ws.close(),
    send: (m) => ws.send(JSON.stringify(m)),
    next: (type) =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`não chegou ${type}`)), 3000);
        const check = () => {
          const i = inbox.findIndex((m) => m.t === type);
          if (i < 0) return;
          clearTimeout(timer);
          resolve(inbox.splice(i, 1)[0]);
        };
        waiting.push(check);
        check();
      }),
  };
}

const knock = (extra) => ({ t: 'knock', room: ROOM, peer: PEER, vid: 'visitante-1', offer: 'oferta', ...extra });

test('na mesma instância, a oferta e a resposta passam sem usar o cache', async (t) => {
  const store = fakeStore();
  const port = await instance(t, { getStore: () => store });
  const host = await client(port);
  host.send({ t: 'host', key: KEY });
  assert.equal((await host.next('ready')).room, ROOM);
  const viewer = await client(port);
  const before = store.writes;
  viewer.send(knock());
  assert.equal((await host.next('knock')).offer, 'oferta');
  host.send({ t: 'answer', peer: PEER, sdp: 'resposta' });
  assert.equal((await viewer.next('answer')).sdp, 'resposta');
  assert.equal(store.writes, before);
});

test('em instâncias diferentes, a troca passa pelo cache', async (t) => {
  const store = fakeStore();
  const a = await instance(t, { getStore: () => store });
  const b = await instance(t, { getStore: () => store });
  const host = await client(a);
  host.send({ t: 'host', key: KEY });
  await host.next('ready');
  const viewer = await client(b);
  viewer.send(knock());
  const got = await host.next('knock');
  assert.deepEqual([got.peer, got.offer], [PEER, 'oferta']);
  host.send({ t: 'answer', peer: PEER, sdp: 'resposta' });
  assert.equal((await viewer.next('answer')).sdp, 'resposta');
});

test('quem chega antes espera e é avisado quando a transmissão começa', async (t) => {
  const port = await instance(t);
  const viewer = await client(port);
  viewer.send(knock());
  await viewer.next('no-host');
  const host = await client(port);
  host.send({ t: 'host', key: KEY });
  await viewer.next('host-online');
});

test('trocar o socket de quem transmite para outra instância não derruba a sala', async (t) => {
  const store = fakeStore();
  const a = await instance(t, { getStore: () => store, renewAfterMs: 50 });
  const b = await instance(t, { getStore: () => store });
  const first = await client(a);
  first.send({ t: 'host', key: KEY });
  await first.next('ready');
  await first.next('renew');
  const second = await client(b);
  second.send({ t: 'host', key: KEY });
  await second.next('ready');
  first.close();
  await first.closed;
  await new Promise((r) => setTimeout(r, 50));
  const viewer = await client(a);
  viewer.send(knock());
  await second.next('knock');
});

test('quem só tem o link não consegue transmitir na sala nem responder por ela', async (t) => {
  const port = await instance(t);
  const host = await client(port);
  host.send({ t: 'host', key: KEY });
  await host.next('ready');
  const other = await client(port);
  other.send({ t: 'host', key: `${ROOM}-tentando-usar-o-link` });
  assert.notEqual((await other.next('ready')).room, ROOM);
  const viewer = await client(port);
  viewer.send(knock());
  await host.next('knock');
  viewer.send({ t: 'answer', peer: PEER, sdp: 'falsa' });
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(viewer.inbox.length, 0);
});

test('recusa outro site e pedido malformado', async (t) => {
  const port = await instance(t);
  const foreign = await client(port, { origin: 'https://outro.example' });
  assert.equal(await foreign.closed, 4403);
  const bad = await client(port);
  bad.send(knock({ room: '../x' }));
  assert.equal(await bad.closed, 4400);
});
