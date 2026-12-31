// O vídeo: quem transmite abre uma conexão direta com cada pessoa da sala. Cada pessoa diz em que
// tamanho está vendo aquela tela, e quem transmite manda só a qualidade necessária.
import { randomId, localDescription } from './shared.js';

export const QUALITY = {
  leve: { height: 720, fps: 30, mbps: 2 },
  padrao: { height: 1080, fps: 30, mbps: 4 },
  jogo: { height: 1080, fps: 60, mbps: 8 },
};
const SIZES = {
  grande: (q) => ({ scale: 1, mbps: q.mbps, fps: q.fps }),
  media: (q) => ({ scale: 1.5, mbps: Math.min(q.mbps, 1.5), fps: Math.min(q.fps, 30) }),
  pequena: () => ({ scale: 4, mbps: 0.3, fps: 10 }),
};
const MAX_TRIES = 3;

export class Media {
  // on: { signal(to, data), screen(from, stream), state(from, texto), load() }
  constructor(iceServers, on) {
    this.iceServers = iceServers;
    this.on = on;
    this.stream = null;
    this.quality = 'padrao';
    this.people = [];
    this.out = new Map(); // pessoa -> conexão por onde mando a minha tela
    this.in = new Map(); // pessoa -> conexão por onde recebo a tela dela
    this.sizes = new Map(); // pessoa -> tamanho em que estou vendo a tela dela
  }

  setStream(stream) {
    this.stream = stream;
    if (!stream) for (const id of [...this.out.keys()]) this.closeOut(id);
    else for (const c of this.out.values()) this.putTracks(c);
    this.sync(this.people);
  }

  setQuality(name) {
    this.quality = name;
    for (const c of this.out.values()) this.tune(c);
    this.on.load();
  }

  // people: as outras pessoas da sala, com quem está transmitindo
  sync(people) {
    this.people = people;
    const ids = new Set(people.map((p) => p.id));
    for (const id of [...this.out.keys()]) if (!ids.has(id)) this.closeOut(id);
    for (const id of [...this.in.keys()]) if (!people.find((p) => p.id === id)?.sharing) this.closeIn(id);
    if (this.stream) for (const id of ids) if (!this.out.has(id)) this.offer(id, 1);
    this.on.load();
  }

  async offer(id, attempt) {
    const pc = new RTCPeerConnection({ iceServers: this.iceServers });
    const c = { k: randomId(6), pc, attempt, size: 'grande', timer: null };
    this.out.set(id, c);
    const [video, audio] = ['video', 'audio'].map((kind) => pc.addTransceiver(kind, { direction: 'sendonly' }));
    c.senders = { video: video.sender, audio: audio.sender };
    pc.createDataChannel('tamanho').onmessage = (e) => {
      if (!Object.hasOwn(SIZES, e.data)) return;
      c.size = e.data;
      this.tune(c);
      this.on.load();
    };
    const again = () => {
      if (this.out.get(id) !== c) return;
      this.closeOut(id);
      if (attempt < MAX_TRIES && this.stream && this.people.some((p) => p.id === id)) this.offer(id, attempt + 1);
      else {
        this.out.set(id, { ...c, dead: true }); // não insiste: só volta se a pessoa entrar de novo
        this.on.signal(id, { failed: true });
      }
    };
    c.timer = setTimeout(again, 20_000);
    pc.onconnectionstatechange = () => {
      clearTimeout(c.timer);
      if (pc.connectionState === 'connected') {
        c.attempt = attempt = 1;
        this.tune(c);
        this.on.load();
      } else if (pc.connectionState === 'failed') again();
      else c.timer = setTimeout(again, pc.connectionState === 'disconnected' ? 8000 : 20_000);
    };
    try {
      await this.putTracks(c);
      await pc.setLocalDescription();
      const offer = await localDescription(pc);
      if (this.out.get(id) === c) this.on.signal(id, { k: c.k, offer });
    } catch (err) {
      if (this.out.get(id) === c) console.error(err);
    }
  }

  putTracks(c) {
    if (c.dead) return null;
    return Promise.all(
      ['video', 'audio'].map((kind) =>
        c.senders[kind].replaceTrack(this.stream.getTracks().find((t) => t.kind === kind) ?? null),
      ),
    );
  }

  async receive(from, data) {
    if (data.answer) {
      const c = this.out.get(from);
      if (c?.k === data.k && c.pc.signalingState === 'have-local-offer') {
        await c.pc.setRemoteDescription({ type: 'answer', sdp: data.answer }).catch(console.error);
      }
    } else if (data.failed) this.on.state(from, 'Não deu para receber esta tela. Tente em outra rede.');
    else if (data.offer) await this.accept(from, data);
  }

  async accept(from, { k, offer }) {
    this.in.get(from)?.pc.close();
    const pc = new RTCPeerConnection({ iceServers: this.iceServers });
    const c = { pc, channel: null };
    this.in.set(from, c);
    const stream = new MediaStream();
    pc.ontrack = (e) => stream.addTrack(e.track);
    pc.ondatachannel = (e) => {
      c.channel = e.channel;
      c.channel.onopen = () => c.channel.send(this.sizes.get(from) ?? 'grande');
    };
    pc.onconnectionstatechange = () => {
      if (this.in.get(from) !== c) return;
      if (pc.connectionState === 'connected') this.on.state(from, '');
      else if (pc.connectionState === 'disconnected') this.on.state(from, 'A conexão caiu. Tentando voltar.');
    };
    this.on.screen(from, stream);
    this.on.state(from, 'Conectando');
    try {
      await pc.setRemoteDescription({ type: 'offer', sdp: offer });
      await pc.setLocalDescription();
      const answer = await localDescription(pc);
      if (this.in.get(from) === c) this.on.signal(from, { k, answer });
    } catch (err) {
      if (this.in.get(from) === c) console.error(err);
    }
  }

  view(from, size) {
    if (this.sizes.get(from) === size) return;
    this.sizes.set(from, size);
    const channel = this.in.get(from)?.channel;
    if (channel?.readyState === 'open') channel.send(size);
  }

  // Um ajuste por vez: dois ao mesmo tempo fazem o navegador recusar um deles.
  async tune(c) {
    c.stale = true;
    if (c.tuning) return;
    c.tuning = true;
    while (c.stale && !c.dead && c.pc.connectionState === 'connected') {
      c.stale = false;
      const { scale, mbps, fps } = SIZES[c.size](QUALITY[this.quality]);
      const params = c.senders.video.getParameters();
      if (!params.encodings?.length) break;
      Object.assign(params.encodings[0], {
        scaleResolutionDownBy: scale,
        maxBitrate: mbps * 1_000_000,
        maxFramerate: fps,
      });
      await c.senders.video.setParameters(params).catch((err) => console.warn('ajuste de qualidade', err));
    }
    c.tuning = false;
  }

  // Quanto envio de internet a minha transmissão pode usar agora, em Mbps.
  load() {
    let total = 0;
    for (const c of this.out.values()) if (!c.dead) total += SIZES[c.size](QUALITY[this.quality]).mbps;
    return total;
  }

  closeOut(id) {
    const c = this.out.get(id);
    this.out.delete(id);
    clearTimeout(c?.timer);
    c?.pc.close();
  }

  closeIn(id) {
    this.in.get(id)?.pc.close();
    this.in.delete(id);
    this.sizes.delete(id);
    this.on.screen(id, null);
  }

  // Esquece as conexões, mas guarda a minha captura para continuar quando a sala voltar.
  reset() {
    for (const id of [...this.out.keys()]) this.closeOut(id);
    for (const id of [...this.in.keys()]) this.closeIn(id);
    this.people = [];
  }
}
