# Transmissão de tela por link

Abra o site, clique em **Transmitir minha tela** e mande o link. Quem receber assiste pelo navegador. Não há login, nem para quem transmite nem para quem assiste.

## Como funciona

- O vídeo e o som vão direto do navegador de quem transmite para o de cada pessoa (WebRTC). Nada passa pelo Vercel nem fica gravado.
- `api/ws.js` e `lib/signaling.js` só apresentam os dois lados, com uma oferta e uma resposta por WebSocket. Quem assiste fecha esse socket assim que o vídeo começa.
- No Vercel, cada socket vive no máximo 5 minutos e duas pessoas podem cair em instâncias diferentes. O navegador de quem transmite troca de socket sozinho, e o Runtime Cache leva a troca de uma instância para a outra.
- O código da sala é derivado de uma chave que só existe na aba de quem transmite. Encerrar gera uma chave nova, então o link antigo deixa de valer.

## Limites

- Até 10 pessoas por transmissão. Cada uma usa o envio da internet de quem transmite: 2, 4 ou 8 Mbps por pessoa, conforme a qualidade.
- Como a conexão é direta, os navegadores conhecem o endereço IP um do outro.
- Redes muito fechadas bloqueiam conexão direta. Para elas é preciso um servidor TURN, em `TURN_URL`, `TURN_USERNAME` e `TURN_CREDENTIAL`.
- O plano Hobby inclui 360 GB-hora de memória por mês, cerca de 180 horas de transmissão com 2 GB, divididas com os outros projetos da conta.

## Rodar e testar

```bash
npm install
npm run dev        # http://localhost:3000
npm test
npm run test:e2e   # precisa do Playwright com Chromium
```

## Publicar no Vercel

Importe o repositório, escolha `vercel` em **Root Directory** e publique. Não precisa de nenhuma variável.
