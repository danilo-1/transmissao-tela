// Entrada de um convidado: acha a sala pelo servidor e depois fala direto com quem abriu.
import { openSocket, randomId, localDescription } from './shared.js';

const WAIT_LIMIT = 10 * 60_000; // sala fechada por 10 minutos: para de gastar servidor

export class Guest {
  // on: { message(msg), lost(), cover(titulo, detalhe, podeTentar), hello() -> nome }
  constructor(room, iceServers, on) {
    Object.assign(this, { room, iceServers, on, current: null, fails: 0, since: Date.now() });
    this.vid = localStorage.getItem('visitante');
    if (!this.vid) localStorage.setItem('visitante', (this.vid = randomId(12)));
  }

  send(msg) {
    const channel = this.current?.channel;
    if (channel?.readyState === 'open') channel.send(JSON.stringify(msg));
  }

  close() {
    const s = this.current;
    this.current = null;
    if (!s) return;
    s.done = true;
    s.timers.forEach(clearTimeout);
    s.pc.close();
    s.ws?.close();
    this.on.lost();
  }

  finish(title, detail, again) {
    this.close();
    this.on.cover(title, detail, again);
  }

  retry() {
    this.fails = 0;
    this.since = Date.now();
    this.join();
  }

  again(ms) {
    const s = this.current;
    if (!s || s.done) return;
    s.done = true;
    setTimeout(() => this.current === s && this.join(), ms);
  }

  async join() {
    this.close();
    const pc = new RTCPeerConnection({ iceServers: this.iceServers });
    const s = { pc, ws: null, channel: pc.createDataChannel('sala'), done: false, timers: [], lost: null };
    this.current = s;
    const peer = randomId(12);
    const { room, vid } = this;
    let answered = false;

    s.channel.onopen = () => this.send({ t: 'hello', name: this.on.hello() });
    s.channel.onmessage = (e) => {
      if (s.done) return;
      const msg = JSON.parse(e.data);
      if (msg.t === 'ended') this.finish('A sala foi encerrada', 'Peça um link novo quando abrirem outra.');
      else if (msg.t === 'blocked') this.finish('Você saiu da sala', 'Quem abriu a sala removeu você.');
      else if (msg.t === 'full') this.finish('A sala está cheia', 'Tente de novo quando alguém sair.', true);
      else this.on.message(msg);
    };
    s.channel.onclose = () => this.again(1500);
    pc.onconnectionstatechange = () => {
      if (s.done) return;
      if (pc.connectionState === 'connected') {
        clearTimeout(s.lost);
        this.fails = 0;
        s.ws?.close(); // daqui em diante o servidor não participa mais
        s.ws = null;
      } else if (pc.connectionState === 'disconnected') {
        s.lost = setTimeout(() => this.again(0), 8000);
        s.timers.push(s.lost);
      } else if (pc.connectionState === 'failed') {
        if (++this.fails < 3) return this.again(1000);
        this.finish(
          'Não deu para conectar',
          'A sua rede ou a de quem abriu a sala bloqueia conexão direta. Tente em outra rede, como o 4G no lugar do Wi-Fi.',
          true,
        );
      }
    };

    await pc.setLocalDescription();
    const offer = await localDescription(pc);
    if (s.done) return;
    const ws = (s.ws = openSocket());
    const knock = () => ws.readyState === 1 && ws.send(JSON.stringify({ t: 'knock', room, peer, vid, offer }));
    const insist = () => {
      if (s.done || answered) return;
      if (Date.now() - this.since > WAIT_LIMIT) {
        return this.finish('A sala ainda não abriu', 'Clique quando a transmissão estiver no ar.', true);
      }
      knock();
      s.timers.push(setTimeout(insist, 5000 + Math.random() * 3000));
    };
    s.timers.push(
      setTimeout(() => {
        if (!answered) {
          this.on.cover('Está demorando para achar a sala', 'Continuo tentando. Se não abrir, tente em outra rede.');
        }
      }, 20_000),
    );
    ws.onopen = insist;
    ws.onmessage = async (e) => {
      const msg = JSON.parse(e.data);
      if (s.done || answered) return;
      if (msg.t === 'no-host') {
        this.on.cover('A transmissão ainda não está no ar', 'Ela aparece aqui sozinha quando começar.');
        s.timers.splice(0).forEach(clearTimeout);
        s.timers.push(setTimeout(insist, 5000 + Math.random() * 3000));
      } else if (msg.t === 'host-online') knock();
      else if (msg.t === 'renew') this.again(0);
      else if (msg.t === 'answer' && msg.peer === peer) {
        answered = true;
        this.since = Date.now();
        if (msg.refused === 'full') return this.finish('A sala está cheia', 'Tente de novo quando alguém sair.', true);
        if (msg.refused) return this.finish('Você não pode entrar', 'Quem abriu a sala removeu você.');
        this.on.cover('Conectando', '');
        await pc.setRemoteDescription({ type: 'answer', sdp: msg.sdp }).catch(() => this.again(1000));
      }
    };
    ws.onclose = (e) => {
      if (s.done || answered) return;
      if (e.code === 4400) this.finish('Este link não funciona', 'Confira se ele veio inteiro.');
      else this.again(2000);
    };
  }
}
