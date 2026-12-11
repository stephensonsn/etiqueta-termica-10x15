Instaladores para **macOS 12+** (`EtiquetaTermica-<versão>.dmg`) e **Windows 10 (1809+) e 11, 64 bits** (`EtiquetaTermica-Setup-<versão>.exe`).

## O que vem no instalador
- **Ponte de etiquetas e painel.** Instala só para o seu usuário, sem pedir administrador. Já traz Node.js, Python com ReportLab (separação do dia) e, no Windows, o SumatraPDF e o programa nativo (cabo USB direto e Bluetooth 4.0).
- **Extensão do Chrome**, para a impressão automática do Mercado Livre e do TikTok. O instalador abre o Chrome em `chrome://extensions` e a pasta da extensão. Falta só ligar o "Modo do desenvolvedor", clicar em "Carregar sem compactação", escolher a pasta `extensao-chrome` e, em Detalhes, liberar o "Acesso ao site: Em todos os sites".
- **Opcionais, já marcados.** Quem não quer, desmarca no Windows ou responde "n" no Mac:
  - **Driver do fabricante da impressora.** Só instala se ainda não estiver no computador. Ele baixa do site do fabricante, confere a soma e abre o instalador oficial; o sistema pede a senha ou a permissão de administrador. As etiquetas imprimem sem ele: o driver serve para imprimir de outros programas.
  - **Bancada de vídeo da embalagem (câmera).** Baixa cerca de 300 MB (OpenCV, MediaPipe, leitor de código e modelo das mãos) e usa o Python que já vem no instalador.
- **Atualizar** é rodar o instalador novo.
  - A configuração, o histórico e os dados da bancada (ambiente, vídeos, login do Drive) ficam.
  - A versão anterior vai para backup e volta sozinha se a nova não responder.

## Novidades desde a 0.4.0
- **Separação do dia:**
  - vendas canceladas em vermelho ("Não separe, não envie");
  - atrasado em vermelho, com a data do prazo;
  - "envio até", com data e hora;
  - pedidos esperando etiqueta num quadro à parte;
  - etiqueta impressa fora da planilha entra no lote;
  - "Já despachado" vem só da planilha.
- **Impressão:**
  - pausa da impressão automática por canal;
  - envio Full do Mercado Livre;
  - selo FRÁGIL;
  - tela Padrões de impressão.
- **Bancada de vídeo da embalagem:** grava cada pacote ligado à etiqueta lida.
- **Embalagem sugerida** por pacote (envelope P/M/G ou caixa).

## Aviso no Windows
O instalador não tem assinatura digital. Na primeira vez o Windows mostra "O Windows protegeu o computador": clique em **Mais informações → Executar assim mesmo**. Confira a soma em `SHA256-windows.txt` (no Mac, em `SHA256-mac.txt`).

Ainda só no Mac: leitor de texto local do endereço do TikTok (a extensão já resolve), Bluetooth clássico por porta serial e o driver de sistema próprio.
