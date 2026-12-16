# Roteiro de teste no PC Windows (com a OIA-8370-B)

Quem testa: você, no PC Windows 10/11 64 bits com a térmica. Leva uns 30 minutos.
No fim, compacte a pasta `%LOCALAPPDATA%\EtiquetaTermica\logs` e mande o .zip (tem só registros da ponte; não tem senha).

Antes: baixe `EtiquetaTermica-Setup-<versão>.exe` da release (ou dos artefatos do Actions) e confira a soma:

```
Get-FileHash .\EtiquetaTermica-Setup-<versão>.exe -Algorithm SHA256
```

Tem que bater com `SHA256-windows.txt`.

| # | O que fazer | O que tem que acontecer | Deu certo? |
|---|---|---|---|
| 1 | Dois cliques no instalador | Aviso azul do SmartScreen → **Mais informações → Executar assim mesmo**. Não pede senha de administrador. No fim abre o painel `http://127.0.0.1:9100/painel`, o Chrome em `chrome://extensions` e a pasta `extensao-chrome` | |
| 2 | Carregar a extensão: Modo do desenvolvedor → Carregar sem compactação → pasta `extensao-chrome` | Ícone da Etiqueta Térmica aparece no Chrome | |
| 3 | Cabo USB ligado, impressora ligada. No painel: escolher o cabo e **Imprimir etiqueta de teste** | Sai em ~2 s, sem fila do Windows e sem instalar driver | |
| 4 | Mandar 5 etiquetas seguidas (reimprimir do histórico) | Saem uma atrás da outra, sem buraco | |
| 5 | Abrir a tampa (ou tirar o papel) e mandar 1 etiqueta | Painel avisa "impressora com erro / sem papel" e a etiqueta **não** sai; fechando a tampa ela sai sozinha | |
| 6 | Tirar o cabo USB. Painel: Bluetooth, nome `OIA-8370-B` | Conecta sozinho (sem parear no Windows) e imprime a etiqueta de teste (~10 s) | |
| 7 | Desligar e religar a impressora com o Bluetooth em uso | Reconecta sozinho em até ~30 s e imprime de novo | |
| 8 | Mercado Livre: botão **Imprimir** de uma venda | Etiqueta sai pela ponte (o site acha a "impressora Zebra") | |
| 9 | Baixar o .zip/.txt da etiqueta para Downloads (ML e TikTok) | Entra sozinho e imprime uma vez só (sem duplicar com o item 8). Se a sua Downloads está no OneDrive, testar também | |
| 10 | TikTok Shop e Mercado Livre no grupo **Automação** do Chrome | Emite NF-e e manda as etiquetas novas para a ponte | |
| 11 | Separação: importar os XLSX do ML e do TikTok; **Imprimir** na impressora de folha | Checklist A4 sai em frente e verso, sem abrir janela | |
| 12 | Reiniciar o Windows e entrar | A ponte volta sozinha (painel abre em `127.0.0.1:9100/painel`) | |
| 13 | Gerenciador de Tarefas → encerrar `node.exe` | Em ~10 s a ponte volta (o supervisor sobe de novo) | |
| 14 | Rodar o mesmo instalador de novo (atualização) | Configuração continua (impressora, contas); aparece uma pasta `backup-<data>` | |
| 15 | Configurações → Aplicativos → Etiqueta Térmica 10x15 → Desinstalar → "Não" para apagar dados | Ponte para, some da inicialização; a pasta fica só com `config.json`, `logs`, `recebidos`, `previa` | |

Se algo falhar: anote o número do item, a hora e mande os logs.
Comandos úteis (PowerShell):

```
& "$env:LOCALAPPDATA\EtiquetaTermica\nativo\etiqueta-nativo.exe" usb --listar
& "$env:LOCALAPPDATA\EtiquetaTermica\nativo\etiqueta-nativo.exe" usb --estado
Get-Content "$env:LOCALAPPDATA\EtiquetaTermica\logs\supervisor.log" -Tail 30
```

## Problemas achados em PCs reais

| Data | Computador | O que aconteceu | Correção |
|---|---|---|---|
| 16/12/2026 | Windows 11, conta "Administrador", sem Bluetooth | Instalador parou em 3 s com "A ponte não ligou (código 1)" e sem nenhuma linha em `logs\instalar.log`: a pasta Inicialização não existia e `GetFolderPath('Startup')` voltou vazio, derrubando o `Join-Path` antes do primeiro log | `instalar.ps1` e `desinstalar.ps1` usam o caminho padrão (`%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup`) e criam a pasta. Para diagnosticar: rodar `app-nova\windows\instalar.ps1` à mão no PowerShell, que mostra o erro na tela |
