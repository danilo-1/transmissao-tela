import { $, show, say, randomId, openSocket, getIceServers, localDescription } from './shared.js';

const room = location.pathname.split('/').pop();
const video = $('video');
const WAIT_LIMIT = 10 * 60_000; // sem transmissão por 10 minutos, para de gastar servidor

let vid = localStorage.getItem('visitante');
if (!vid) localStorage.setItem('visitante', (vid = randomId(12)));
$('name').value = localStorage.getItem('nome') || '';

let session = null; // tentativa atual: { pc, ws, dc, done }
let waitingSince = Date.now();
let fails = 0;
const iceServers = await getIceServers();

function status(title, detail = '') {
  say('title', title);
  say('detail', detail);
  show('cover', Boolean(title));
  show('again', false);
}

function finish(title, detail, again) {
  close();
  status(title, detail);
  show('again', Boolean(again));
}

function close() {
  const s = session;
  session = null;
  if (!s) return;
  s.done = true;
  s.timers.forEach(clearTimeout);
  s.pc?.close();
  s.ws?.close();
  video.srcObject = null;
  show('sound', false);
  show('badge', false);
}

async function join() {
  close();
  const s = (session = { done: false, timers: [], pc: null, ws: null });
  const pc = (s.pc = new RTCPeerConnection({ iceServers }));
  const peer = randomId(12);
  pc.addTransceiver('video', { direction: 'recvonly' });
  pc.addTransceiver('audio', { direction: 'recvonly' });
  const media = new MediaStream();
  pc.ontrack = (e) => media.addTrack(e.track);

  const dc = (s.dc = pc.createDataChannel('controle'));
  dc.onopen = () => sendName();
  dc.onmessage = (e) => {
    if (e.data === 'ended') finish('A transmissão terminou', 'Peça um link novo quando começar outra.');
    else if (e.data === 'blocked') finish('Você saiu da transmissão', 'Quem transmite removeu você.');
  };
  dc.onclose = () => !s.done && again(1500);

  pc.onconnectionstatechange = () => {
    if (s.done) return;
    if (pc.connectionState === 'connected') {
      clearTimeout(s.lost);
      fails = 0;
      s.ws?.close(); // daqui em diante tudo vai direto entre os navegadores
      s.ws = null;
      video.srcObject = media;
      video.play().catch(() => {});
      show('badge');
      show('sound', video.muted);
      status('');
    } else if (pc.connectionState === 'disconnected') {
      status('A conexão caiu', 'Tentando voltar.');
      s.lost = setTimeout(() => !s.done && again(0), 6000);
      s.timers.push(s.lost);
    } else if (pc.connectionState === 'failed') {
      if (++fails >= 3) {
        finish(
          'Não deu para conectar',
          'A sua rede ou a de quem transmite bloqueia conexão direta. Tente em outra rede, como o 4G no lugar do Wi-Fi.',
          true,
        );
      } else again(1000);
    }
  };

  await pc.setLocalDescription();
  const offer = await localDescription(pc);
  if (s.done) return;
  const ws = (s.ws = openSocket());
  let answered = false;
  s.timers.push(
    setTimeout(() => {
      if (!s.done && !answered && $('title').textContent === 'Procurando a transmissão') {
        status('Está demorando para achar a transmissão', 'Continuo tentando. Se não abrir, tente em outra rede.');
      }
    }, 20_000),
  );
  const knock = () => {
    if (s.done || answered) return;
    if (Date.now() - waitingSince > WAIT_LIMIT) {
      return finish('Ainda não começou', 'Clique quando a transmissão estiver no ar.', true);
    }
    if (ws.readyState === 1) ws.send(JSON.stringify({ t: 'knock', room, peer, vid, offer }));
    s.timers.push(setTimeout(knock, 5000 + Math.random() * 3000));
  };
  ws.onopen = knock;
  ws.onmessage = async (e) => {
    const msg = JSON.parse(e.data);
    if (s.done || answered) return;
    if (msg.t === 'no-host') status('A transmissão ainda não está no ar', 'Ela aparece aqui sozinha quando começar.');
    else if (msg.t === 'host-online') ws.send(JSON.stringify({ t: 'knock', room, peer, vid, offer }));
    else if (msg.t === 'renew') again(0);
    else if (msg.t === 'answer' && msg.peer === peer) {
      answered = true;
      waitingSince = Date.now();
      if (msg.refused === 'full') return finish('A transmissão está cheia', 'Tente de novo quando alguém sair.', true);
      if (msg.refused) return finish('Você não pode entrar', 'Quem transmite removeu você.');
      status('Conectando');
      await pc.setRemoteDescription({ type: 'answer', sdp: msg.sdp }).catch(() => again(1000));
    }
  };
  ws.onclose = (e) => {
    if (s.done || answered) return;
    if (e.code === 4400) finish('Este link não funciona', 'Confira se ele veio inteiro.');
    else again(2000);
  };
}

function again(ms) {
  const s = session;
  if (!s || s.done) return;
  s.done = true;
  setTimeout(() => session === s && join(), ms);
}

function sendName() {
  if (session?.dc?.readyState === 'open') session.dc.send($('name').value.trim());
}
$('name').onchange = () => {
  localStorage.setItem('nome', $('name').value.trim());
  sendName();
};

$('sound').onclick = () => {
  video.muted = false;
  video.play();
  show('sound', false);
};
$('again').onclick = () => {
  fails = 0;
  waitingSince = Date.now();
  status('Procurando a transmissão');
  join();
};
$('full').onclick = () => {
  if (document.fullscreenElement) document.exitFullscreen();
  else if ($('stage').requestFullscreen) $('stage').requestFullscreen();
  else video.webkitEnterFullscreen?.(); // iPhone
};
video.ondblclick = () => $('full').click();
addEventListener('pagehide', close);
addEventListener('pageshow', (e) => e.persisted && $('again').click());

if (!window.RTCPeerConnection) {
  finish('Este navegador não abre a transmissão', 'Abra o link no Chrome, Edge, Firefox ou Safari atualizado.');
} else if (/^[\w-]{12}$/.test(room)) join();
else finish('Este link não funciona', 'Confira se ele veio inteiro.');
