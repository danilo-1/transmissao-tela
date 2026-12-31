// Servidores que ajudam os navegadores a se acharem. O TURN é opcional e vem das variáveis do projeto.
export default function handler(req, res) {
  const { TURN_URL, TURN_USERNAME, TURN_CREDENTIAL } = process.env;
  const iceServers = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] }];
  if (TURN_URL) {
    iceServers.push({ urls: TURN_URL.split(','), username: TURN_USERNAME, credential: TURN_CREDENTIAL });
  }
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify({ iceServers }));
}
