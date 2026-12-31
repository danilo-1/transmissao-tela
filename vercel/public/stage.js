// As telas: divididas em partes iguais, ou uma grande com as outras embaixo.
import { $, show, say } from './shared.js';

export class Stage {
  // on: { view(pessoa, tamanho) }
  constructor(on) {
    this.on = on;
    this.tiles = new Map(); // pessoa -> { box, video, label, note, mute, muted }
    this.focus = null;
    this.sound = false;
    $('all').onclick = () => this.choose(null);
    $('sound').onclick = () => this.setSound(true);
  }

  set(id, name, stream, own) {
    if (!stream) {
      this.tiles.get(id)?.box.remove();
      this.tiles.delete(id);
      if (this.focus === id) this.focus = null;
      return this.layout();
    }
    let t = this.tiles.get(id);
    if (!t) {
      t = this.build(id, own);
      this.tiles.set(id, t);
      $('tiles').append(t.box);
    }
    if (t.video.srcObject !== stream) t.video.srcObject = stream;
    this.rename(id, name);
    this.layout();
  }

  build(id, own) {
    const box = Object.assign(document.createElement('div'), { className: 'tile' });
    box.dataset.id = id;
    const video = Object.assign(document.createElement('video'), { autoplay: true, playsInline: true, muted: true });
    const pick = Object.assign(document.createElement('button'), { className: 'pick', type: 'button' });
    pick.onclick = () => this.choose(this.focus === id ? null : id);
    const label = Object.assign(document.createElement('span'), { className: 'label' });
    const note = Object.assign(document.createElement('p'), { className: 'note hidden' });
    note.setAttribute('role', 'status');
    const mute = Object.assign(document.createElement('button'), { className: 'mute hidden', type: 'button' });
    const t = { box, video, pick, label, note, mute, muted: false, own };
    mute.onclick = () => {
      t.muted = !t.muted;
      this.layout();
    };
    video.onresize = () => this.layout();
    box.append(video, pick, note, label, mute);
    return t;
  }

  rename(id, name) {
    const t = this.tiles.get(id);
    if (!t) return;
    t.name = name;
    t.label.textContent = t.own ? 'Sua tela' : name;
  }

  note(id, text) {
    const t = this.tiles.get(id);
    if (!t) return;
    t.note.textContent = text;
    t.note.classList.toggle('hidden', !text);
  }

  choose(id) {
    this.focus = id;
    this.layout();
  }

  setSound(on) {
    this.sound = on;
    this.layout();
  }

  // Sem um clique na página, o navegador não deixa tocar com som. Aí a imagem segue muda, com o botão de som.
  play(video) {
    video.play().catch((err) => {
      if (err.name === 'NotAllowedError' && !video.muted) this.setSound(false);
    });
  }

  layout() {
    const n = this.tiles.size;
    const focus = n > 1 ? this.focus : null;
    $('tiles').dataset.mode = focus ? 'focus' : 'split';
    $('tiles').dataset.count = Math.min(n, 10);
    $('tiles').style.setProperty('--thumbs', Math.max(n - 1, 1));
    let audible = false;
    for (const [id, t] of this.tiles) {
      const main = focus === id;
      t.box.classList.toggle('main', main);
      t.pick.disabled = n < 2;
      t.pick.setAttribute('aria-label', main ? 'Ver todas as telas' : `Ver ${t.label.textContent} grande`);
      // Com uma tela em destaque, só ela toca.
      const hears = !t.own && (!focus || main);
      const hasAudio = !t.own && Boolean(t.video.srcObject?.getAudioTracks().length);
      audible ||= hasAudio;
      t.video.muted = !this.sound || !hears || t.muted;
      t.mute.classList.toggle('hidden', !this.sound || !hasAudio || !hears);
      t.mute.textContent = t.muted ? 'Ligar som' : 'Tirar som';
      if (t.video.paused && t.video.srcObject) this.play(t.video);
      if (t.own) continue;
      let size = 'grande';
      if (focus) size = main ? 'grande' : 'pequena';
      else if (n > 1) size = n > 4 ? 'pequena' : 'media';
      this.on.view(id, size);
    }
    show('nobody', !n);
    show('all', Boolean(focus));
    show('tip', n > 1 && !focus);
    show('sound', audible && !this.sound);
    say('screens', n === 1 ? '1 tela' : `${n} telas`);
  }
}
