// Apresenta quem transmite a quem assiste. O vídeo nunca passa por aqui: depois de uma oferta e uma
// resposta, os navegadores falam direto entre si.
//
// No Vercel, duas pessoas da mesma sala podem cair em instâncias diferentes da função. Quando caem na
// mesma, a troca é feita em memória. Quando não, a oferta e a resposta passam pelo Runtime Cache:
//   <sala>:host    quem transmite está no ar (renovado enquanto o socket vive)
//   <sala>:knock   última pessoa que bateu na porta de outra instância, com a oferta dela
//   ans:<pessoa>   resposta para essa pessoa
// Duas batidas ao mesmo tempo podem se sobrescrever, então quem assiste bate de novo até ter resposta.
import crypto from 'node:crypto';
import { WebSocketServer } from 'ws';

const ROOM = /^[\w-]{12}$/;
const ID = /^[\w-]{8,40}$/;

// O código da sala é derivado da chave secreta de quem transmite. Assim qualquer instância confere
// quem é o dono sem guardar nada.
export function roomFromKey(key) {
  return crypto.createHash('sha256').update(key).digest('base64url').slice(0, 12);
}

export function attachSignaling(server, { getStore, pollMs = 2000, answerPollMs = 700, renewAfterMs = 280_000 } = {}) {
  const rooms = new Map(); // sala -> { host: ws|null, viewers: Map(pessoa -> ws) }
  const wss = new WebSocketServer({ server, maxPayload: 64 * 1024 });

  const send = (ws, msg) => ws?.readyState === 1 && ws.send(JSON.stringify(msg));
  const roomOf = (id) => {
    if (!rooms.has(id)) rooms.set(id, { host: null, viewers: new Map() });
    return rooms.get(id);
  };
  const tidy = (id) => {
    const r = rooms.get(id);
    if (r && !r.host && !r.viewers.size) rooms.delete(id);
  };

  wss.on('connection', (ws, req) => {
    const origin = req.headers.origin;
    const site = req.headers['x-forwarded-host'] || req.headers.host;
    if (origin && URL.parse(origin)?.host !== site) return ws.close(4403, 'origem');

    // O cache só existe dentro do contexto da requisição, então cada socket guarda o seu.
    let store = null;
    try {
      store = getStore?.() ?? null;
    } catch (err) {
      console.error('cache indisponível', err);
    }
    const cache = async (op, ...args) => {
      try {
        return await store?.[op](...args);
      } catch (err) {
        console.error('falha no cache', op, err?.message);
        return null;
      }
    };

    const me = { role: null, room: null, peer: null, id: crypto.randomUUID() };
    let open = true;
    let busy = false;
    let count = 0;
    const timers = [
      setInterval(() => ws.ping(), 25_000),
      // Pede a troca de socket antes de o Vercel encerrar a função aos 5 minutos.
      setTimeout(() => send(ws, { t: 'renew' }), renewAfterMs),
      setTimeout(() => !me.role && ws.close(4408, 'sem apresentação'), 10_000),
      setInterval(() => (count = 0), 10_000),
    ];

    async function startHost(msg) {
      if (typeof msg.key !== 'string' || msg.key.length < 20 || msg.key.length > 100) return ws.close(4400, 'chave');
      me.role = 'host';
      me.room = roomFromKey(msg.key);
      const room = roomOf(me.room);
      const old = room.host;
      room.host = ws;
      old?.close(4409, 'aberta em outro lugar');
      send(ws, { t: 'ready', room: me.room });
      for (const v of room.viewers.values()) send(v, { t: 'host-online' });

      const announce = () => cache('set', `${me.room}:host`, { id: me.id }, { ttl: 90 });
      await announce();
      if (!open) return forget();
      timers.push(setInterval(announce, 30_000));
      const seen = new Set();
      let polling = false;
      timers.push(
        setInterval(async () => {
          if (polling) return;
          polling = true;
          const k = await cache('get', `${me.room}:knock`);
          polling = false;
          // Repassa cada batida (pessoa + tentativa) uma vez só.
          if (!open || !k || seen.has(k.n)) return;
          seen.add(k.n);
          send(ws, { t: 'knock', peer: k.peer, vid: k.vid, offer: k.offer });
        }, pollMs),
      );
    }

    // Só apaga o aviso se ele ainda for deste socket: a pessoa pode já ter reconectado em outra instância.
    async function forget() {
      const rec = await cache('get', `${me.room}:host`);
      if (rec?.id === me.id) await cache('delete', `${me.room}:host`);
    }

    async function knock(msg) {
      if (!ROOM.test(msg.room) || !ID.test(msg.peer) || !ID.test(msg.vid) || typeof msg.offer !== 'string') {
        return ws.close(4400, 'pedido inválido');
      }
      if (me.role && (me.room !== msg.room || me.role !== 'viewer')) return ws.close(4400, 'pedido inválido');
      if (me.peer) rooms.get(me.room)?.viewers.delete(me.peer);
      Object.assign(me, { role: 'viewer', room: msg.room, peer: msg.peer });
      const room = roomOf(me.room);
      room.viewers.set(me.peer, ws);

      const { peer, vid, offer } = msg;
      if (room.host) return send(room.host, { t: 'knock', peer, vid, offer });
      if (busy) return;
      busy = true;
      const live = await cache('get', `${me.room}:host`);
      if (!live) {
        busy = false;
        return send(ws, { t: 'no-host' });
      }
      await cache('set', `${me.room}:knock`, { n: crypto.randomUUID(), peer, vid, offer }, { ttl: 20 });
      for (let waited = 0; open && waited < 8000 && me.peer === peer; waited += answerPollMs) {
        const ans = await cache('get', `ans:${peer}`);
        if (ans) {
          send(ws, ans);
          break;
        }
        await new Promise((r) => setTimeout(r, answerPollMs));
      }
      busy = false;
    }

    function answer(msg) {
      if (me.role !== 'host' || !ID.test(msg.peer)) return;
      const out = { t: 'answer', peer: msg.peer };
      if (typeof msg.sdp === 'string') out.sdp = msg.sdp;
      else out.refused = msg.refused === 'full' ? 'full' : 'blocked';
      const local = rooms.get(me.room)?.viewers.get(msg.peer);
      if (local) send(local, out);
      else return cache('set', `ans:${msg.peer}`, out, { ttl: 60 });
    }

    ws.on('error', () => {});
    ws.on('message', async (raw) => {
      if (++count > 100) return ws.close(4429, 'mensagens demais');
      let msg;
      try {
        msg = JSON.parse(raw);
      } catch {
        return;
      }
      if (msg?.t === 'host' && !me.role) await startHost(msg);
      else if (msg?.t === 'knock') await knock(msg);
      else if (msg?.t === 'answer') await answer(msg);
    });

    ws.on('close', async () => {
      open = false;
      timers.forEach((t) => clearInterval(t));
      const room = rooms.get(me.room);
      if (me.role === 'host') {
        if (room?.host === ws) room.host = null;
        tidy(me.room);
        await forget();
      } else if (me.role === 'viewer') {
        if (room?.viewers.get(me.peer) === ws) room.viewers.delete(me.peer);
        tidy(me.room);
      }
    });
  });

  return wss;
}
