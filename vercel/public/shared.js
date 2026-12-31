export const $ = (id) => document.getElementById(id);
export const show = (id, on = true) => $(id).classList.toggle('hidden', !on);
export const say = (id, text) => ($(id).textContent = text);

export function randomId(bytes) {
  const raw = crypto.getRandomValues(new Uint8Array(bytes));
  return btoa(String.fromCharCode(...raw))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');
}

export const openSocket = () => new WebSocket(`${location.origin.replace(/^http/, 'ws')}/api/ws`);

export async function getIceServers() {
  try {
    return (await (await fetch('/api/config')).json()).iceServers;
  } catch {
    return [{ urls: 'stun:stun.l.google.com:19302' }];
  }
}

// A descrição vai inteira, já com os endereços, para bastar uma mensagem em cada sentido.
export async function localDescription(pc, limitMs = 2500) {
  if (pc.iceGatheringState !== 'complete') {
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, limitMs);
      pc.addEventListener('icegatheringstatechange', () => {
        if (pc.iceGatheringState !== 'complete') return;
        clearTimeout(timer);
        resolve();
      });
    });
  }
  return pc.localDescription.sdp;
}
