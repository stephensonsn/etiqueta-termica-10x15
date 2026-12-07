# Análise REA: por que a térmica trava depois de reiniciar o Mac (06/12/2026)

## O que aconteceu
- 05/12 19:27: o conector Bluetooth liga na OIA-8370-B e a ligação fica aberta.
- 06/12 21:47: o Mac reinicia. O conector morre sem desconectar: não havia tratamento de SIGTERM, nem de dormir ou desligar.
- 06/12 21:48: a impressora passa a anunciar "aceita conexão: não" e recusa tudo até ser desligada no botão (22:40).

O mesmo aconteceu em 02/12, das 13:09 às 13:24.

O módulo BLE da impressora identifica-se assim:
- modelo `HS6602M-1212-0229`
- firmware `GTW V2.2 / 20200815-V3.1`

Pelo comportamento visto, ele não percebe que o computador sumiu sem avisar. Continua se achando conectado, e só destrava quando é desligado.

## Software do fabricante (só leitura)
- **`dist/fabricante/LabelPrinter2.3.3.dmg` (Mac):** só tem o filtro CUPS `rastertodlabel_n` / `rastertodlabel_o` e os PPDs. Nenhum código de Bluetooth: 0 ocorrências de CoreBluetooth, CBPeripheral ou do serviço ISSC `49535343`.
- **`Label Printer Driver software for Windows-72.exe`:** usa o Bluetooth clássico pareado:
  - `BluetoothAuthenticateDevice`
  - `BluetoothFindFirstDevice`
  - `BluetoothSetServiceState`

  Não usa BLE.
- **Conclusão:** o fabricante não tem comando de "soltar a ligação" nem de reset por BLE. Não há o que copiar.

## Correção adotada
O conector encerra a ligação do jeito certo:
- **SIGTERM ou SIGINT**, que o launchd manda ao desligar, reiniciar ou fazer `kickstart`:
  - termina o envio em curso;
  - chama `cancelPeripheralConnection`;
  - espera o `didDisconnect`;
  - só então sai.
- **Ao dormir ou desligar** (`NSWorkspace` willSleep / willPowerOff): desconecta.
- **Ao acordar:** reconecta.
- **`ExitTimeOut` de 20 s no launchd:** dá tempo para isso tudo.

Se ainda assim aparecer travada, o watchdog avisa para desligar e ligar no botão. Não existe destravar por software.

## Outros defeitos corrigidos juntos
- **Loop ao conectar:** "envio parado" derrubava a conexão em andamento (commit 1ec23f9).
- **Janela de reimpressão:** a ponte só reimprimia sozinha o que falhou há menos de 30 min. Passou para 24 h, TikTok e Mercado Livre, assim que o Bluetooth voltar.
- **Robô do TikTok:** não reenvia com a térmica fora; a ponte imprime quando ela voltar.
