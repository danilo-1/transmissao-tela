import { $, show, say, randomId, openSocket, getIceServers, localDescription } from './shared.js';

const MAX_VIEWERS = 10;
const QUALITY = {
  leve: { height: 720, fps: 30, mbps: 2 },
  padrao: { height: 1080, fps: 30, mbps: 4 },
  jogo: { height: 1080, fps: 60, mbps: 8 },
};

let stream = null;
let ws = null;
let iceServers = null;
let retry = 0;
const viewers = new Map(); // pessoa -> { pc, vid, name, dc, on, timer }
const blocked = new Set();

const quality = () => QUALITY[$('quality').value];

// A chave fica só nesta aba: recarregar a página mantém o link, abrir outra aba cria um novo.
let key = sessionStorage.getItem('chave');
if (!key) newKey();
function newKey() {
  key = randomId(24);
  sessionStorage.setItem('chave', key);
}

if (!navigator.mediaDevices?.getDisplayMedia) {
  $('start').disabled = true;
  say('start-error', 'Este navegador não deixa transmitir a tela. Abra no Chrome, Edge ou Firefox de um computador.');
}

function captureOptions() {
  const q = quality();
  return {
    video: { frameRate: { ideal: q.fps, max: q.fps }, height: { ideal: q.height, max: q.height } },
    audio: $('audio').checked && { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    systemAudio: 'include',
    surfaceSwitching: 'include',
    selfBrowserSurface: 'exclude',
  };
}

async function capture() {
  const s = await navigator.mediaDevices.getDisplayMedia(captureOptions());
  const [video] = s.getVideoTracks();
  video.contentHint = $('quality').value === 'jogo' ? 'motion' : 'detail';
  video.onended = () => stream === s && end();
  return s;
}

$('start').onclick = async () => {
  say('start-error', '');
  $('start').disabled = true;
  try {
    stream = await capture();
    iceServers = await getIceServers();
    $('preview').srcObject = stream;
    show('home', false);
    show('live');
    audioNote();
    connect();
  } catch (err) {
    if (err.name !== 'NotAllowedError') say('start-error', 'Não consegui capturar a tela. Tente de novo.');
    else say('start-error', 'Você fechou a escolha de tela. Clique de novo quando quiser transmitir.');
  }
  $('start').disabled = false;
};

$('swap').onclick = async () => {
  let next;
  try {
    next = await capture();
  } catch {
    return;
  }
  const old = stream;
  stream = next;
  old?.getTracks().forEach((t) => t.stop());
  $('preview').srcObject = stream;
  audioNote();
  for (const v of viewers.values()) sendTracks(v);
};

$('quality').onchange = $('quality-live').onchange = async (e) => {
  $('quality').value = $('quality-live').value = e.target.value;
  if (!stream) return;
  const [video] = stream.getVideoTracks();
  video.contentHint = e.target.value === 'jogo' ? 'motion' : 'detail';
  await video.applyConstraints(captureOptions().video).catch(() => {});
  for (const v of viewers.values()) limitBitrate(v);
  render();
};

function audioNote() {
  const has = stream.getAudioTracks().length > 0;
  say('audio-note', has ? 'Com som' : 'Sem som');
}

function connect() {
  const sock = openSocket();
  const previous = ws;
  ws = sock;
  sock.onopen = () => sock.send(JSON.stringify({ t: 'host', key }));
  sock.onmessage = (e) => {
    const msg = JSON.parse(e.data);
    if (msg.t === 'ready') {
      retry = 0;
      previous?.close();
      $('link').value = `${location.origin}/s/${msg.room}`;
      $('copy').disabled = false;
      say('badge', 'Ao vivo');
      say('live-status', '');
    } else if (msg.t === 'knock') admit(msg);
    else if (msg.t === 'renew' && ws === sock) connect();
  };
  sock.onclose = (e) => {
    if (ws !== sock || !stream) return;
    if (e.code === 4409) {
      say('live-status', 'Esta transmissão foi aberta em outra aba, então ninguém novo entra por esta aqui.');
      return;
    }
    // Quem já assiste continua vendo. Só a entrada de gente nova espera a reconexão.
    say('live-status', 'Reconectando. Quem já está assistindo continua vendo.');
    setTimeout(() => stream && ws === sock && connect(), Math.min(500 * 2 ** retry++, 15_000));
  };
}

const reply = (msg) => ws?.readyState === 1 && ws.send(JSON.stringify({ t: 'answer', ...msg }));

async function admit({ peer, vid, offer }) {
  const known = viewers.get(peer);
  if (known) return known.answer && reply({ peer, sdp: known.answer });
  if (blocked.has(vid)) return reply({ peer, refused: 'blocked' });
  // A mesma pessoa voltando depois de uma queda troca de conexão, não ocupa outra vaga.
  for (const [id, v] of viewers) if (v.vid === vid) drop(id);
  if (viewers.size >= MAX_VIEWERS) return reply({ peer, refused: 'full' });

  const pc = new RTCPeerConnection({ iceServers });
  const v = { pc, vid, name: 'Convidado', on: false, dc: null, answer: null, timer: null };
  viewers.set(peer, v);
  v.timer = setTimeout(() => !v.on && drop(peer), 30_000);
  pc.ondatachannel = (e) => {
    v.dc = e.channel;
    v.dc.onmessage = (m) => {
      v.name = String(m.data).slice(0, 30) || 'Convidado';
      render();
    };
    v.dc.onclose = () => drop(peer);
  };
  pc.onconnectionstatechange = () => {
    clearTimeout(v.timer);
    if (pc.connectionState === 'connected') {
      v.on = true;
      limitBitrate(v);
      render();
    } else if (pc.connectionState === 'failed') drop(peer);
    else if (pc.connectionState === 'disconnected') v.timer = setTimeout(() => drop(peer), 15_000);
    else v.timer = setTimeout(() => !v.on && drop(peer), 30_000);
  };
  try {
    await pc.setRemoteDescription({ type: 'offer', sdp: offer });
    for (const t of pc.getTransceivers()) t.direction = 'sendonly';
    await sendTracks(v);
    await pc.setLocalDescription();
    v.answer = await localDescription(pc);
    if (viewers.get(peer) === v) reply({ peer, sdp: v.answer });
  } catch (err) {
    console.error(err);
    drop(peer);
  }
}

// Trocar de tela troca só as faixas: quem assiste não precisa reconectar.
function sendTracks(v) {
  return Promise.all(
    v.pc.getTransceivers().map((t) => {
      const [track] = stream.getTracks().filter((x) => x.kind === t.receiver.track.kind);
      return t.sender.replaceTrack(track ?? null);
    }),
  );
}

async function limitBitrate(v) {
  const sender = v.pc.getSenders().find((s) => s.track?.kind === 'video');
  const params = sender?.getParameters();
  if (!params?.encodings?.length) return;
  params.encodings[0].maxBitrate = quality().mbps * 1_000_000;
  params.encodings[0].maxFramerate = quality().fps;
  await sender.setParameters(params).catch(() => {});
}

function drop(peer, reason) {
  const v = viewers.get(peer);
  if (!v) return;
  viewers.delete(peer);
  clearTimeout(v.timer);
  tell(v, reason);
  render();
}

// Dá tempo de o aviso sair antes de fechar.
function tell(v, reason) {
  if (reason && v.dc?.readyState === 'open') {
    v.dc.send(reason);
    setTimeout(() => v.pc.close(), 300);
  } else v.pc.close();
}

function render() {
  const on = [...viewers].filter(([, v]) => v.on);
  say('count', on.length);
  show('empty', !on.length);
  say(
    'upload',
    on.length ? `Sua internet precisa de até ${on.length * quality().mbps} Mbps de envio para essa quantidade.` : '',
  );
  $('viewers').replaceChildren(
    ...on.map(([peer, v]) => {
      const li = document.createElement('li');
      const name = Object.assign(document.createElement('span'), { textContent: v.name });
      const out = Object.assign(document.createElement('button'), { textContent: 'Remover', className: 'quiet' });
      out.setAttribute('aria-label', `Remover ${v.name}`);
      out.onclick = () => {
        blocked.add(v.vid);
        drop(peer, 'blocked');
      };
      li.append(name, out);
      return li;
    }),
  );
}

$('copy').onclick = async () => {
  try {
    await navigator.clipboard.writeText($('link').value);
    say('copy', 'Copiado');
  } catch {
    $('link').select();
    say('copy', 'Aperte Ctrl+C');
  }
  setTimeout(() => say('copy', 'Copiar link'), 2000);
};
$('link').onfocus = () => $('link').select();

function end() {
  if (!stream) return;
  const s = stream;
  stream = null;
  for (const [peer] of [...viewers]) drop(peer, 'ended');
  s.getTracks().forEach((t) => t.stop());
  ws?.close();
  ws = null;
  blocked.clear();
  newKey(); // o link antigo deixa de valer
  $('preview').srcObject = null;
  $('link').value = '';
  $('copy').disabled = true;
  say('badge', 'Conectando');
  show('live', false);
  show('home');
  say('start-error', 'Transmissão encerrada. O link antigo não funciona mais.');
}
$('stop').onclick = end;

addEventListener('beforeunload', (e) => {
  if (stream && [...viewers.values()].some((v) => v.on)) e.preventDefault();
});
