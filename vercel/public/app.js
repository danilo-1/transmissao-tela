import { $, show, say, getIceServers } from './shared.js';
import { Hub, OWNER, roomKey } from './hub.js';
import { Guest } from './guest.js';
import { Media } from './media.js';
import { Stage } from './stage.js';

const code = location.pathname.match(/^\/s\/(.*)$/)?.[1];
const canShare = Boolean(navigator.mediaDevices?.getDisplayMedia);
const savedName = () => localStorage.getItem('nome') || '';

let hub = null;
let guest = null;
let media = null;
let myId = null;
let mine = null; // minha captura
let people = [];

const isOwner = () => Boolean(hub);
const send = (msg) => (hub ? hub.receive(OWNER, msg) : guest?.send(msg));
const others = () => people.filter((p) => p.id !== myId);
const nameOf = (id) => people.find((p) => p.id === id)?.name ?? 'Convidado';
const stage = new Stage({ view: (id, size) => media?.view(id, size) });

function newMedia(iceServers) {
  media = new Media(iceServers, {
    signal: (to, data) => send({ t: 'signal', to, data }),
    screen: (from, stream) => stage.set(from, nameOf(from), stream),
    state: (from, text) => stage.note(from, text),
    load: showLoad,
  });
  media.setQuality($('quality').value);
}

function onMessage(msg) {
  if (msg.t === 'welcome') {
    myId = msg.id;
    show('cover', false);
    media.reset();
    setPeople(msg.people);
    if (mine) announceShare();
  } else if (msg.t === 'people') setPeople(msg.people);
  else if (msg.t === 'signal') media.receive(msg.from, msg.data);
}

function setPeople(list) {
  people = list;
  for (const p of people) stage.rename(p.id, p.name);
  media.sync(others());
  say('count', people.length);
  $('people').replaceChildren(
    ...people.map((p) => {
      const li = document.createElement('li');
      const text = p.name + (p.id === myId ? ' (você)' : '');
      const who = Object.assign(document.createElement('span'), { textContent: text, className: 'who' });
      li.append(who);
      if (p.sharing)
        li.append(Object.assign(document.createElement('span'), { textContent: 'Ao vivo', className: 'on' }));
      if (isOwner() && p.id !== myId) {
        const out = Object.assign(document.createElement('button'), { textContent: 'Remover', className: 'quiet' });
        out.setAttribute('aria-label', `Remover ${p.name}`);
        out.onclick = () => hub.block(p.id);
        li.append(out);
      }
      return li;
    }),
  );
}

function showLoad() {
  const mbps = mine ? media.load() : 0;
  say('upload', mbps ? `Sua transmissão usa até ${mbps.toLocaleString('pt-BR')} Mbps de envio agora.` : '');
}

// ---------- minha tela ----------

function videoOptions() {
  const [height, fps] = { leve: [720, 30], padrao: [1080, 30], jogo: [1080, 60] }[$('quality').value];
  return { frameRate: { ideal: fps, max: fps }, height: { ideal: height, max: height } };
}
const hint = () => ($('quality').value === 'jogo' ? 'motion' : 'detail');

async function capture() {
  const stream = await navigator.mediaDevices.getDisplayMedia({
    video: videoOptions(),
    audio: $('audio').checked && { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    systemAudio: 'include',
    surfaceSwitching: 'include',
    selfBrowserSurface: 'exclude',
  });
  const [video] = stream.getVideoTracks();
  video.contentHint = hint();
  video.onended = () => mine === stream && stopSharing();
  return stream;
}

function announceShare() {
  shareButtons();
  if (!myId) return; // ainda entrando: vai ao ar assim que a sala responder
  send({ t: 'share', on: true });
  media.setStream(mine);
  stage.set(myId, '', mine, true);
}

function useStream(stream) {
  const old = mine;
  mine = stream;
  old?.getTracks().forEach((t) => t.stop());
  announceShare();
}

function stopSharing() {
  const old = mine;
  mine = null;
  old?.getTracks().forEach((t) => t.stop());
  media?.setStream(null);
  send({ t: 'share', on: false });
  if (myId) stage.set(myId, '', null);
  shareButtons();
}

function shareButtons() {
  show('share', canShare && !mine);
  show('unshare', Boolean(mine));
  show('swap', Boolean(mine));
  show('settings', canShare);
  say('audio-note', mine ? (mine.getAudioTracks().length ? 'Com som' : 'Sem som') : '');
  showLoad();
}

async function share() {
  try {
    useStream(await capture());
    say('status', '');
  } catch (err) {
    if (err.name !== 'NotAllowedError') say('status', 'Não consegui capturar a tela. Tente de novo.');
  }
}
$('share').onclick = share;
$('swap').onclick = share;
$('unshare').onclick = stopSharing;

$('quality').onchange = $('quality-home').onchange = async (e) => {
  $('quality').value = $('quality-home').value = e.target.value;
  const video = mine?.getVideoTracks()[0];
  if (video) {
    video.contentHint = hint();
    await video.applyConstraints(videoOptions()).catch(() => {});
  }
  media?.setQuality(e.target.value);
};
$('audio').onchange = $('audio-home').onchange = (e) => {
  $('audio').checked = $('audio-home').checked = e.target.checked;
};

// ---------- sala ----------

function openRoom() {
  show('home', false);
  show('room');
  shareButtons();
  stage.layout();
}

$('start').onclick = async () => {
  say('start-error', '');
  $('start').disabled = true;
  try {
    const stream = await capture();
    const iceServers = await getIceServers();
    newMedia(iceServers);
    mine = stream;
    stage.setSound(true);
    show('end');
    show('invite');
    openRoom();
    hub = new Hub(roomKey(), iceServers, savedName() || 'Quem abriu a sala', {
      message: onMessage,
      ready: (room) => {
        $('link').value = `${location.origin}/s/${room}`;
        $('copy').disabled = false;
      },
      status: (text) => say('status', text),
    });
  } catch (err) {
    if (err.name === 'NotAllowedError') {
      say('start-error', 'Você fechou a escolha de tela. Clique de novo quando quiser transmitir.');
    } else {
      console.error(err);
      say('start-error', 'Não consegui capturar a tela. Tente de novo.');
    }
  }
  $('start').disabled = false;
};

$('end').onclick = () => {
  const old = hub;
  old.end();
  mine?.getTracks().forEach((t) => t.stop());
  mine = null;
  media.reset();
  stage.set(myId, '', null);
  myId = null;
  hub = null;
  roomKey(true); // o link antigo deixa de valer
  $('link').value = '';
  $('copy').disabled = true;
  show('room', false);
  show('home');
  say('start-error', 'Sala encerrada. O link antigo não funciona mais.');
};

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

$('name').value = savedName();
$('name').onchange = () => {
  const name = $('name').value.trim();
  localStorage.setItem('nome', name);
  send({ t: 'name', name: name || (isOwner() ? 'Quem abriu a sala' : '') });
};

$('full').onclick = () => {
  if (document.fullscreenElement) document.exitFullscreen();
  else if ($('stage').requestFullscreen) $('stage').requestFullscreen();
  else document.querySelector('.tile.main video, .tile video')?.webkitEnterFullscreen?.(); // iPhone
};

addEventListener('beforeunload', (e) => {
  if (hub && people.length > 1) e.preventDefault();
});
addEventListener('pagehide', () => guest?.close());
addEventListener('pageshow', (e) => e.persisted && guest?.retry());

// ---------- começo ----------

function cover(title, detail = '', again = false) {
  say('title', title);
  say('detail', detail);
  show('again', again);
  show('cover');
}

if (code !== undefined) {
  document.title = 'Assistir à transmissão';
  cover('Procurando a transmissão');
  openRoom();
  if (!window.RTCPeerConnection) {
    cover('Este navegador não abre a transmissão', 'Abra o link no Chrome, Edge, Firefox ou Safari atualizado.');
  } else if (!/^[\w-]{12}$/.test(code)) cover('Este link não funciona', 'Confira se ele veio inteiro.');
  else {
    const iceServers = await getIceServers();
    newMedia(iceServers);
    guest = new Guest(code, iceServers, {
      message: onMessage,
      lost: () => {
        if (myId) stage.set(myId, '', null);
        myId = null;
        media.reset();
        cover('A conexão com a sala caiu', 'Tentando voltar.');
      },
      hello: savedName,
      cover,
    });
    $('again').onclick = () => {
      cover('Procurando a transmissão');
      guest.retry();
    };
    guest.join();
  }
} else {
  show('home');
  if (!canShare) {
    $('start').disabled = true;
    say('start-error', 'Este navegador não deixa transmitir a tela. Abra no Chrome, Edge ou Firefox de um computador.');
  }
}
