# Watchdog da impressão

## Por que existe

Em 02/12/2026, um pedido do TikTok das 09:44 só ganhou etiqueta às 13:32. Quatro falhas aconteceram juntas e nenhuma avisou ninguém:

1. O Chrome reteve o acesso da extensão a 127.0.0.1 e o envio dos arquivos caía no CORS.
2. A aba da automação ficou parada numa página de erro.
3. A conferência dizia "Tudo em dia" sem ter conseguido conferir.
4. A térmica travou: aparecia no Bluetooth mas recusava a conexão.

A regra agora é que nenhuma falha passa mais de alguns minutos sem um alerta com instrução. O que dá para consertar sozinho é consertado.

## Como funciona

`src/watchdog.js` roda dentro da ponte a cada 30 s, sem depender do Chrome. Cada check tem nome, limite, alerta e ação.

O alerta funciona com histerese: avisa uma vez ao entrar em falha, repete a cada 15 min enquanto a falha continuar e avisa "voltou ao normal" depois de 2 min estável (se cair de novo antes, segue a mesma falha, sem novo alerta).

Ajustes de 03/12/2026 (fora de casa a notificação aparecia o tempo todo):
- Térmica desconectada sem etiqueta esperando avisa uma vez só; volta a avisar quando chega etiqueta para imprimir.
- Sinal fraco que vai e volta não alterna mais "desconectada" e "voltou ao normal".
- Mac que dormiu (rodadas paradas por mais de 2 min): as contagens recomeçam ao acordar e o conector e a extensão têm 3 min para voltar antes de qualquer alerta ou reinício.

| Check | Falha quando | Ação automática | O que fazer |
|---|---|---|---|
| `impressora.conexao` | Bluetooth sem a térmica há mais de 3 min, com etiqueta na fila ou automação ligada | o conector tenta sozinho | ligar a OIA-8370-B e deixá-la perto do computador |
| `impressora.travada` | 3 achados seguidos com "não aceita conexão" | — | desligar e ligar a térmica no botão |
| `fila.parada` | etiqueta em erro (ou esperando, no modo direto) há mais de 2 min | o reenvio automático já existe | abrir a Fila e reimprimir ou descartar |
| `extensao.pulso` | automação do TikTok ligada e sem pulso da extensão há mais de 5 min, ou aba fixada sem sinal há mais de 6 min | o background recarrega a aba em 3 min | abrir o Chrome ou recarregar a extensão em `chrome://extensions` |
| `tiktok.conferencia` | a extensão informa há mais de 3 min que não conseguiu conferir com a ponte | — | recarregar a extensão e a aba fixada |
| `conector.rodando` | conector Bluetooth sem informar há mais de 60 s | `launchctl kickstart` do serviço, no máximo 1 vez a cada 5 min | se não voltar em 3 min, reiniciar o computador |

## Onde o alerta aparece

O alerta sai por vários canais ao mesmo tempo, para não depender de um só:

- **Notificação do macOS:** com som entre 7h e 22h; fora desse horário, sem som.
- **Faixa vermelha no topo do Início e da Fila:** mostra a instrução e a hora em que a falha começou.
- **Pendências:** aparecem no ícone vermelho da extensão.
- **Arquivo `logs/watchdog.log`:** guarda data e hora de cada passo, para ler depois.

## Pulso da extensão

A cada minuto, o background da extensão faz `POST /api/pulso`, com preflight, como os envios de verdade. Se o CORS ou a permissão quebrarem de novo, o pulso para de chegar e o check `extensao.pulso` dispara.

O pulso leva:

- a automação ligada ou desligada, e quando a pessoa mudou isso;
- o último sinal da aba fixada;
- o resultado da última conferência;
- os pedidos parados por dado fiscal;
- a versão da extensão.

A resposta devolve a escolha feita em Configurações > Impressão automática. Entre o app e o quadrinho, vale a escolha mais recente.

## Consultar

- `GET /api/saude/detalhe`: os checks, quais estão em falha, desde quando e o último pulso.
- `GET /api/pendencias`: inclui as falhas do watchdog (tipo `saude`).

## Limite

Uma térmica travada não se destrava por software. O watchdog detecta o problema e manda a instrução certa, mas desligar e ligar a impressora continua sendo manual.
