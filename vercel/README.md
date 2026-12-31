# Transmissão de tela por link

Abra o site, clique em **Transmitir minha tela** e mande o link. Quem receber assiste pelo navegador e, no computador, também pode transmitir a própria tela. As telas aparecem divididas, e cada pessoa clica na que quer ver grande. Não há login.

## Como funciona

- O vídeo e o som vão direto do navegador de quem transmite para o de cada pessoa (WebRTC). Nada passa pelo Vercel nem fica gravado.
- A sala vive na aba de quem abriu (`public/hub.js`): ela guarda a lista de pessoas e repassa os recados. Se essa aba fecha, a sala fecha.
- `public/media.js` abre uma conexão por tela e por pessoa. Quem assiste diz em que tamanho está vendo cada tela, e as pequenas chegam com menos qualidade para gastar menos internet.
- `api/ws.js` e `lib/signaling.js` só apresentam quem chega a quem abriu, com uma oferta e uma resposta por WebSocket. O convidado fecha esse socket assim que entra.
- No Vercel, cada socket vive no máximo 5 minutos e duas pessoas podem cair em instâncias diferentes. O navegador de quem abriu troca de socket sozinho, e o Runtime Cache leva a troca de uma instância para a outra.
- O código da sala é derivado de uma chave que só existe na aba de quem abriu. Encerrar gera uma chave nova, então o link antigo deixa de valer.

## Limites

- Até 10 pessoas por sala, contando quem abriu. Qualquer uma pode transmitir, várias ao mesmo tempo.
- Quem transmite envia uma cópia para cada pessoa. Por cópia: 2, 4 ou 8 Mbps com a tela grande, conforme a qualidade, até 1,5 Mbps com a tela dividida e 0,3 Mbps em miniatura.
- Como a conexão é direta, os navegadores conhecem o endereço IP um do outro.
- Redes muito fechadas bloqueiam conexão direta. Para elas é preciso um servidor TURN, em `TURN_URL`, `TURN_USERNAME` e `TURN_CREDENTIAL`.
- O plano Hobby inclui 360 GB-hora de memória por mês, cerca de 180 horas de sala aberta com 2 GB, divididas com os outros projetos da conta.

## Rodar e testar

```bash
npm install
npm run dev        # http://localhost:3000
npm test
npm run test:e2e   # precisa do Playwright com Chromium
```

## Publicar no Vercel

Importe o repositório, escolha `vercel` em **Root Directory** e publique. Não precisa de nenhuma variável.
