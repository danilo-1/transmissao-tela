// Transmissão de verdade entre navegadores. Quem transmite e quem assiste usam instâncias diferentes
// do servidor, como pode acontecer no Vercel.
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
  p.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await p.goto(url);
  return p;
}
const playing = (p) =>
  p.waitForFunction(
    async () => {
      const v = document.getElementById('video');
      if (!v.srcObject || !v.videoWidth) return false;
      const t = v.currentTime;
      await new Promise((r) => setTimeout(r, 300));
      return v.currentTime > t && document.getElementById('cover').classList.contains('hidden');
    },
    null,
    { timeout: 30_000 },
  );
const text = (p, id, value) =>
  p.waitForFunction(([i, v]) => document.getElementById(i).textContent.includes(v), [id, value], { timeout: 30_000 });
const shot = (p, name) => process.env.SHOTS && p.screenshot({ path: `${process.env.SHOTS}/${name}.png` });
const ok = (msg) => console.log('ok -', msg);

try {
  const host = await page(a, { width: 1280, height: 760 });
  await shot(host, 'inicio');
  await host.click('#start');
  await host.waitForFunction(() => document.getElementById('link').value.includes('/s/'));
  const link = await host.inputValue('#link');
  const path = new URL(link).pathname;

  const one = await page(b + path, { width: 1100, height: 700 });
  await playing(one);
  ok('assiste estando em outra instância');
  await one.fill('#name', 'Ana');
  await one.press('#name', 'Enter');
  await text(host, 'viewers', 'Ana');

  const two = await page(a + path, { width: 390, height: 780 });
  await playing(two);
  await text(host, 'count', '2');
  ok('segunda pessoa assiste, na mesma instância');
  await shot(host, 'transmitindo');
  await shot(one, 'assistindo');
  await shot(two, 'celular');

  await two.click('#sound');
  assert.equal(await two.evaluate(() => document.getElementById('video').muted), false);
  assert.equal(await two.evaluate(() => document.getElementById('video').srcObject.getAudioTracks().length), 1);
  ok('som liberado');

  await host.selectOption('#quality-live', 'leve');
  await host.click('#swap');
  await host.waitForTimeout(500);
  await playing(one);
  ok('trocar de tela mantém quem assiste');

  for (const { wss } of instances) wss.clients.forEach((c) => c.terminate());
  await host.waitForTimeout(300);
  await playing(one);
  const three = await page(b + path, { width: 900, height: 600 });
  await playing(three);
  ok('servidor caiu: quem assistia continua e gente nova entra depois');

  await one.reload();
  await playing(one);
  await text(host, 'count', '3');
  ok('recarregar não ocupa duas vagas');

  await host.click('li:has-text("Ana") button');
  await text(one, 'title', 'Você saiu da transmissão');
  await one.reload();
  await text(one, 'title', 'Você não pode entrar');
  ok('pessoa removida não volta');

  await host.click('#stop');
  await text(two, 'title', 'A transmissão terminou');
  const late = await page(b + path, { width: 900, height: 600 });
  await text(late, 'title', 'ainda não está no ar');
  ok('encerrar avisa quem assiste e o link para de funcionar');
  await shot(late, 'espera');
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  for (const { server, wss } of instances) {
    wss.clients.forEach((c) => c.terminate());
    server.close();
  }
}
process.exit();
