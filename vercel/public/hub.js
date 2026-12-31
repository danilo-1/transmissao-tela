// A sala vive na aba de quem abriu: ela guarda a lista de pessoas e repassa os recados entre elas.
// O servidor só participa na hora de alguém novo entrar.
import { openSocket, randomId, localDescription } from './shared.js';

export const MAX_PEOPLE = 10;
export const OWNER = 'dono';

export class Hub {
  // on: { message(msg), ready(sala), status(texto) }
  constructor(key, iceServers, name, on) {
    Object.assign(this, { key, iceServers, on, ws: null, retry: 0, over: false });
    this.people = new Map([[OWNER, { name, sharing: false }]]);
    this.links = new Map(); // pessoa -> { pc, channel, vid, name, sharing, joined, answer, timer }
    this.blocked = new Set();
    this.connect();
    queueMicrotask(() => on.message({ t: 'welcome', id: OWNER, people: this.list() }));
  }

  connect() {
    const sock = openSocket();
    const previous = this.ws;
    this.ws = sock;
    sock.onopen = () => sock.send(JSON.stringify({ t: 'host', key: this.key }));
    sock.onmessage = (e) => {
      const msg = JSON.parse(e.data);
      if (msg.t === 'ready') {
        this.retry = 0;
        previous?.close();
        this.on.ready(msg.room);
        this.on.status('');
      } else if (msg.t === 'knock') this.admit(msg);
      else if (msg.t === 'renew' && this.ws === sock) this.connect();
    };
    sock.onclose = (e) => {
      if (this.ws !== sock || this.over) return;
      if (e.code === 4409)
        return this.on.status('Esta sala foi aberta em outra aba. Ninguém novo entra por esta aqui.');
      this.on.status('Reconectando. Quem já está na sala continua vendo.');
      setTimeout(() => !this.over && this.ws === sock && this.connect(), Math.min(500 * 2 ** this.retry++, 15_000));
    };
  }

  answer(msg) {
    if (this.ws?.readyState === 1) this.ws.send(JSON.stringify({ t: 'answer', ...msg }));
  }

  // Cada aba conta como uma pessoa, mesmo no mesmo navegador. O código do navegador (vid) serve
  // só para quem foi removido não voltar.
  async admit({ peer, vid, offer }) {
    const known = this.links.get(peer);
    if (known) return known.answer && this.answer({ peer, sdp: known.answer });
    if (this.blocked.has(vid)) return this.answer({ peer, refused: 'blocked' });
    if (this.people.size >= MAX_PEOPLE) return this.answer({ peer, refused: 'full' });

    const pc = new RTCPeerConnection({ iceServers: this.iceServers });
    const link = { pc, vid, channel: null, answer: null, timer: null };
    this.links.set(peer, link);
    link.timer = setTimeout(() => this.drop(peer), 30_000);
    pc.ondatachannel = (e) => {
      link.channel = e.channel;
      e.channel.onmessage = (m) => {
        try {
          this.receive(peer, JSON.parse(m.data));
        } catch (err) {
          console.error(err);
        }
      };
      e.channel.onclose = () => this.drop(peer);
    };
    pc.onconnectionstatechange = () => {
      clearTimeout(link.timer);
      if (pc.connectionState === 'failed') this.drop(peer);
      else if (pc.connectionState === 'disconnected') link.timer = setTimeout(() => this.drop(peer), 12_000);
      else if (pc.connectionState !== 'connected') link.timer = setTimeout(() => this.drop(peer), 30_000);
    };
    try {
      await pc.setRemoteDescription({ type: 'offer', sdp: offer });
      await pc.setLocalDescription();
      link.answer = await localDescription(pc);
      if (this.links.get(peer) === link) this.answer({ peer, sdp: link.answer });
    } catch (err) {
      console.error(err);
      this.drop(peer);
    }
  }

  list() {
    return [...this.people].map(([id, p]) => ({ id, name: p.name, sharing: p.sharing }));
  }

  deliver(to, msg) {
    if (to === OWNER) return this.on.message(msg);
    const channel = this.links.get(to)?.channel;
    if (channel?.readyState === 'open') channel.send(JSON.stringify(msg));
  }

  announce() {
    const people = this.list();
    for (const id of this.people.keys()) this.deliver(id, { t: 'people', people });
  }

  // Recado de alguém da sala, inclusive de quem abriu.
  receive(from, msg) {
    const me = this.people.get(from);
    if (msg.t === 'hello' && !me) {
      if (this.people.size >= MAX_PEOPLE) return this.drop(from, 'full');
      this.people.set(from, { name: cleanName(msg.name), sharing: false });
      this.deliver(from, { t: 'welcome', id: from, people: this.list() });
      this.announce();
    } else if (!me) return;
    else if (msg.t === 'name') {
      me.name = cleanName(msg.name);
      this.announce();
    } else if (msg.t === 'share') {
      me.sharing = msg.on === true;
      this.announce();
    } else if (msg.t === 'signal' && msg.to !== from && this.people.has(msg.to)) {
      this.deliver(msg.to, { t: 'signal', from, data: msg.data });
    }
  }

  drop(id, reason) {
    const link = this.links.get(id);
    if (!link) return;
    if (reason) this.deliver(id, { t: reason });
    this.links.delete(id);
    clearTimeout(link.timer);
    setTimeout(() => link.pc.close(), reason ? 300 : 0); // dá tempo de o aviso sair
    if (this.people.delete(id) && !this.over) this.announce();
  }

  block(id) {
    const vid = this.links.get(id)?.vid;
    if (!vid) return;
    this.blocked.add(vid);
    for (const [other, link] of [...this.links]) if (link.vid === vid) this.drop(other, 'blocked');
  }

  end() {
    this.over = true;
    for (const id of [...this.links.keys()]) this.drop(id, 'ended');
    this.ws?.close();
  }
}

function cleanName(name) {
  return (
    String(name ?? '')
      .trim()
      .slice(0, 30) || 'Convidado'
  );
}

// A chave fica só nesta aba: recarregar a página mantém o link, encerrar cria um novo.
export function roomKey(fresh) {
  let key = sessionStorage.getItem('chave');
  if (!key || fresh) sessionStorage.setItem('chave', (key = randomId(24)));
  return key;
}
