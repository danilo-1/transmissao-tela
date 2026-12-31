// Transmissão de verdade entre navegadores. Quem transmite e quem assiste usam instâncias diferentes
// do servidor, como pode acontecer no Vercel.
// `node e2e/run.js telas` ou `node e2e/run.js sala` roda só uma das partes.
// CHROMIUM_PATH usa um navegador já instalado. Se ele não capturar tela, o teste usa um desenho animado.
import assert from 'node:assert/strict';
import { createDevServer } from '../dev.js';
import { fakeStore } from '../test/fake-store.js';

const { chromium } = await import(process.env.PLAYWRIGHT || 'playwright');
const store = fakeStore();
const instances = [createDevServer({ getStore: () => store }), createDevServer({ getStore: () => store })];
for (const { server } of instances) await new Promise((r) => server.listen(0, r));
const [a, b] = instances.map(({ server }) => `http://localhost:${server.address().port}`);

const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH,
  args: ['--no-sandbox', '--auto-select-desktop-capture-source=Entire screen', '--use-fake-ui-for-media-stream'],
});
const errors = [];
async function page(url, size) {
  const ctx = await browser.newContext({ viewport: size });
  if (process.env.FAKE_SCREEN) {
    await ctx.addInitScript(() => {
      navigator.mediaDevices.getDisplayMedia = async () => {
        const c = Object.assign(document.createElement('canvas'), { width: 1280, height: 720 });
        const g = c.getContext('2d');
        const hue = (window.cores = (window.cores ?? 0) + 1) * 130;
        let n = 0;
        setInterval(() => {
          g.fillStyle = `hsl(${hue} 60% 35%)`;
          g.fillRect(0, 0, 1280, 720);
          g.fillStyle = '#fff';
          g.font = '80px sans-serif';
          g.fillText(`Tela ${window.cores} quadro ${n++}`, 200, 380);
        }, 33);
        const s = c.captureStream(30);
        const audio = new AudioContext();
        const tone = audio.createOscillator();
        const out = audio.createMediaStreamDestination();
        tone.connect(out);
        tone.start();
        s.addTrack(out.stream.getAudioTracks()[0]);
        return s;
      };
    });
  }
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errors.push(e.message));
  p.on('console', (m) => m.type() === 'warning' && m.text().includes('ajuste') && errors.push(m.text()));
  p.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await p.goto(url);
  return p;
}
// Espera a tela de alguém aparecer e andar.
const sees = (p, name) =>
  p.waitForFunction(
    async (who) => {
      const tile = [...document.querySelectorAll('.tile')].find(
        (t) => t.querySelector('.label').textContent === who && t.querySelector('.note').classList.contains('hidden'),
      );
      const v = tile?.querySelector('video');
      if (!v?.videoWidth || !document.getElementById('cover').classList.contains('hidden')) return false;
      const t = v.currentTime;
      await new Promise((r) => setTimeout(r, 300));
      const c = Object.assign(document.createElement('canvas'), { width: 8, height: 8 });
      const g = c.getContext('2d');
      g.drawImage(v, 0, 0, 8, 8);
      return v.currentTime > t && g.getImageData(1, 6, 1, 1).data[1] > 40; // tem imagem, não só preto
    },
    name,
    { timeout: 40_000 },
  );
const tiles = (p, n) =>
  p.waitForFunction((x) => document.querySelectorAll('.tile').length === x, n, { timeout: 40_000 });
const width = (p, name, test) =>
  p.waitForFunction(
    ([who, min, max]) => {
      const tile = [...document.querySelectorAll('.tile')].find((t) => t.querySelector('.label').textContent === who);
      const w = tile?.querySelector('video').videoWidth;
      return w >= min && w <= max;
    },
    [name, ...test],
    { timeout: 40_000 },
  );
const text = (p, id, value) =>
  p.waitForFunction(([i, v]) => document.getElementById(i).textContent.includes(v), [id, value], { timeout: 40_000 });
const rename = async (p, name) => {
  await p.fill('#name', name);
  await p.press('#name', 'Enter');
};
const shot = (p, name) => process.env.SHOTS && p.screenshot({ path: `${process.env.SHOTS}/${name}.png` });
const ok = (msg) => console.log('ok -', msg);

const only = process.argv[2];

async function openRoom() {
  const owner = await page(a, { width: 1280, height: 760 });
  await shot(owner, 'inicio');
  await owner.click('#start');
  await owner.waitForFunction(() => document.getElementById('link').value.includes('/s/'));
  await rename(owner, 'Danilo');
  return { owner, path: new URL(await owner.inputValue('#link')).pathname };
}

// Quem entra, quem sai, quem transmite e qual tela cada um escolhe.
async function telas() {
  const { owner, path } = await openRoom();
  const ana = await page(b + path, { width: 1280, height: 760 });
  await sees(ana, 'Danilo');
  await rename(ana, 'Ana');
  ok('assiste estando em outra instância do servidor');

  const ana2 = await ana.context().newPage();
  await ana2.goto(b + path);
  await sees(ana2, 'Danilo');
  await text(owner, 'count', '3');
  await owner.waitForTimeout(4000);
  await sees(ana, 'Danilo');
  await text(owner, 'count', '3');
  ok('duas abas do mesmo navegador assistem juntas, sem uma derrubar a outra');

  const beto = await page(a + path, { width: 1100, height: 700 });
  await sees(beto, 'Danilo');
  await rename(beto, 'Beto');
  const cel = await page(a + path, { width: 390, height: 780 });
  await sees(cel, 'Danilo');
  await text(owner, 'count', '5');
  ok('quatro convidados assistem ao mesmo tempo');

  await Promise.all([ana.click('#share'), beto.click('#share')]);
  for (const p of [owner, ana2, cel]) {
    await sees(p, 'Ana');
    await sees(p, 'Beto');
    await tiles(p, 3);
  }
  await sees(ana, 'Beto');
  await sees(beto, 'Ana');
  await sees(ana2, 'Danilo');
  ok('dois convidados começam a transmitir juntos e todos veem as três telas');
  await shot(owner, 'dividida');
  await shot(cel, 'celular');

  const late = await page(b + path, { width: 1280, height: 760 });
  for (const who of ['Danilo', 'Ana', 'Beto']) await sees(late, who);
  ok('quem chega depois recebe as três telas');

  await late.click('.pick[aria-label="Ver Ana grande"]');
  await width(late, 'Ana', [1200, 1280]);
  await width(late, 'Beto', [1, 400]);
  ok('a tela escolhida vem inteira e as outras vêm pequenas');
  await shot(late, 'escolhida');
  await late.click('#sound');
  const muted = () => late.evaluate(() => [...document.querySelectorAll('.tile video')].map((v) => v.muted));
  assert.deepEqual((await muted()).filter((m) => !m).length, 1);
  await late.click('#all');
  await width(late, 'Beto', [700, 900]);
  assert.deepEqual((await muted()).filter((m) => !m).length, 3);
  ok('com uma tela grande só ela toca; com todas, tocam todas');

  await beto.close();
  await tiles(owner, 2);
  await tiles(late, 2);
  await sees(late, 'Ana');
  ok('alguém que transmitia saiu e as outras telas continuam');

  await owner.click('#unshare');
  await tiles(late, 1);
  await sees(late, 'Ana');
  await sees(owner, 'Ana');
  ok('quem abriu para de transmitir e a sala continua');
  await owner.click('#share');
  await sees(late, 'Danilo');

  await ana.selectOption('#quality', 'leve');
  await ana.click('#swap');
  await sees(owner, 'Ana');
  await tiles(owner, 2);
  ok('trocar de tela mantém quem assiste');

  for (const { wss } of instances) wss.clients.forEach((c) => c.terminate());
  await owner.waitForTimeout(500);
  await sees(late, 'Ana');
  await late.reload();
  await sees(late, 'Ana');
  await sees(late, 'Danilo');
  await text(owner, 'count', '5');
  ok('servidor caiu e a página foi recarregada: volta com todas as telas');
}

// Sala cheia, pessoa removida e encerramento.
async function sala() {
  const { owner, path } = await openRoom();
  const ana = await page(b + path, { width: 900, height: 600 });
  await sees(ana, 'Danilo');
  await rename(ana, 'Ana');
  await ana.click('#share');
  const late = await page(a + path, { width: 900, height: 600 });
  await sees(late, 'Ana');

  const crowd = [];
  for (let i = 0; i < 7; i++) crowd.push(await page(a + path, { width: 500, height: 400 }));
  for (const p of crowd) await sees(p, 'Ana');
  await text(owner, 'count', '10');
  const extra = await page(b + path, { width: 500, height: 400 });
  await text(extra, 'title', 'A sala está cheia');
  ok('dez pessoas na sala com duas telas, e a décima primeira é avisada');
  await extra.close();

  await owner.click('li:has-text("Ana") button');
  await text(ana, 'title', 'Você saiu da sala');
  await tiles(late, 1);
  await sees(late, 'Danilo');
  await ana.reload();
  await text(ana, 'title', 'Você não pode entrar');
  ok('pessoa removida não volta');

  await owner.click('#end');
  await text(late, 'title', 'A sala foi encerrada');
  const after = await page(b + path, { width: 900, height: 600 });
  await text(after, 'title', 'ainda não está no ar');
  ok('encerrar avisa todo mundo e o link para de funcionar');
}

try {
  if (only !== 'sala') await telas();
  if (only !== 'telas') await sala();
  assert.deepEqual(errors, []);
} catch (err) {
  for (const p of browser.contexts().flatMap((c) => c.pages())) {
    const sizes = await p.evaluate(() =>
      [...document.querySelectorAll('.tile')].map((t) => [
        t.innerText,
        t.querySelector('video').videoWidth,
        t.className,
      ]),
    );
    console.error(
      '---',
      JSON.stringify(sizes),
      (await p.innerText('body').catch(() => '')).replace(/\s+/g, ' ').slice(0, 300),
    );
  }
  throw err;
} finally {
  await browser.close();
  for (const { server, wss } of instances) {
    wss.clients.forEach((c) => c.terminate());
    server.close();
  }
}
process.exit();
