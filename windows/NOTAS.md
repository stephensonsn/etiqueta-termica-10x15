Instaladores para **macOS 12+** (`EtiquetaTermica-<versão>.dmg`) e **Windows 10 (1809+) e 11, 64 bits** (`EtiquetaTermica-Setup-<versão>.exe`).

## O que vem no instalador
- **Ponte de etiquetas e painel.** Instala só para o seu usuário, sem pedir administrador. Já traz Node.js, Python com ReportLab (separação do dia) e, no Windows, o SumatraPDF e o programa nativo (cabo USB direto e Bluetooth 4.0).
- **Extensão do Chrome**, para a impressão automática do Mercado Livre, do TikTok e da Shopee. O instalador abre o Chrome em `chrome://extensions` e a pasta da extensão. Falta só ligar o "Modo do desenvolvedor", clicar em "Carregar sem compactação", escolher a pasta `extensao-chrome` e, em Detalhes, liberar o "Acesso ao site: Em todos os sites".
- **Opcionais, já marcados.** Quem não quer, desmarca no Windows ou responde "n" no Mac:
  - **Driver do fabricante da impressora.** Só instala se ainda não estiver no computador. Ele baixa do site do fabricante, confere a soma e abre o instalador oficial; o sistema pede a senha ou a permissão de administrador. As etiquetas imprimem sem ele: o driver serve para imprimir de outros programas.
  - **Bancada de vídeo da embalagem (câmera).** Baixa cerca de 300 MB (OpenCV, MediaPipe, leitor de código e modelo das mãos) e usa o Python que já vem no instalador.
- **Atualizar** é rodar o instalador novo.
  - A configuração, o histórico e os dados da bancada (ambiente, vídeos, login do Drive) ficam.
  - A versão anterior vai para backup e volta sozinha se a nova não responder.

## Novidade da 0.5.14

- **NF-e do Mercado Livre volta a sair sozinha.** O site trocou o botão "Emitir NF-e" por "Emitir nota fiscal"; a extensão aceita os dois e avisa se não achar o botão.
- **Shopee mais leve.** A leitura passou de 1 para 3 minutos. Se a Shopee recusar, a extensão para, avisa e espera 15, 30 e depois 60 minutos, em vez de insistir.
- **Janelinha da extensão mostra a loja desligada.** Antes, uma loja interrompida ainda aparecia como "Imprime sozinho".
- **Aviso quando o login da loja cai** no Chrome, sem recarregar a página sem parar.

## Novidade da 0.5.13
- **Botão Atualizar no painel.** Em Configurações → Atualização aparecem a versão instalada e a última publicada, com "Atualizar agora" e "Procurar agora". Quando sai uma versão nova, o rodapé da barra lateral avisa "Versão X disponível". O botão baixa, confere a soma, espera a impressão parar (5 minutos sem etiqueta, no máximo 3 horas) e instala; se a nova não responder, a anterior volta sozinha.
- **O Mac também se atualiza sozinho**, todo dia às 8h, igual ao Windows, pela chave "Atualizar o programa sozinho". No Mac, instale o .dmg da 0.5.13 uma vez à mão; a partir dela, a atualização é pelo botão ou sozinha.
- **Imprimir em outro computador da casa** e baixar etiquetas da fila em PDF 10x15.
- **TikTok:** a NF-e mandada separada da etiqueta de envio espera a etiqueta do lote e não sai sozinha em dobro.

## Novidade da 0.5.12
- **Etiqueta da Shopee com espaço para escrever.** Recebedor, Assinatura e Documento ganharam linhas mais altas para o entregador preencher, e o DESTINATÁRIO desce um pouco (no máximo 11 mm), sem apertar o rodapé. Vale para a etiqueta com letra grande e para a que sai no tamanho original.

## Novidade da 0.5.11
- **Bancada de vídeo: "Esqueci a senha".** Na tela Entrar, a pessoa recebe no e-mail um código de 6 dígitos (vale 15 minutos) e cria a senha nova ali mesmo. O envio é pelo Resend: no painel, em Configurações → Bancada na rede, cole a chave e o remetente em **E-mail de recuperação de senha** e cadastre o e-mail de cada pessoa em **Senha e e-mail**. Sem isso, continua como antes: o administrador troca a senha no painel.
- **Passo a passo do Google atualizado:** conta de empresa (Google Workspace) usa a tela de consentimento Interna, sem publicar.

## Novidade da 0.5.9
- **Bancada de vídeo: onde guardar os vídeos.** Novo menu **Armazenamento** com dois cartões:
  - **Google Drive (recomendado):** botão "Fazer login com o Google", que abre a conta e volta para a bancada. Mostra o e-mail e o espaço usado. Não precisa mais de QR nem de copiar arquivo para cada computador: a credencial do Google é enviada uma vez no painel (Configurações → Bancada na rede → Conta do Google).
  - **Só neste computador (não recomendado):** os vídeos ficam no computador e são apagados sozinhos depois de 30 dias, menos os de reclamação.
- **A bancada acha o Mac sozinha.** Não precisa digitar o IP. Se houver mais de um computador com a ponte na rede, a tela Entrar mostra a lista para escolher.
- **Bancada no mesmo computador da ponte.** Em Configurações → Bancada na rede, escolha "Neste computador": nada fica aberto na rede.

## Novidade da 0.5.8
- **Bancada de vídeo: escolha da câmera na tela.** Nova tela **Câmeras**, com um cartão por câmera do computador: prévia ao vivo, nome (ex.: "Webcam Integrada" e a webcam USB) e os botões De cima, De lado e Não usar. A troca vale na hora e fica guardada. Dá para abrir antes do login, pelo botão "Configurar câmeras" da tela Entrar.
- **A bancada liga sozinha com o Windows** e ganha o atalho "Bancada de video" na área de trabalho, que abre a página. A atualização diária fecha a bancada salvando o vídeo, troca a versão e liga de novo; se estiver gravando um pacote, espera.
- **Correções do Windows:** o instalador funciona em conta sem a pasta Inicialização (ex.: "Administrador"), e o `config.json` da bancada editado no Bloco de Notas ou no PowerShell abre normalmente.

## Novidade da 0.5.7
- **Separação com o produto em todo pedido do Mercado Livre.** O pedido que não veio na planilha (etiqueta impressa, envio em trânsito, Flex entregue; até 200 vendas por aba) entra com o produto, a variação, o SKU, a quantidade e o número da venda, lidos na lista de vendas pela extensão. Nada de "Confira o produto na etiqueta" quando a loja já sabe o que foi vendido.
- **Embalagem calculada para esses pedidos.** Com o produto conhecido, a calculadora de embalagem usa a medida já guardada pelo SKU ou pelo anúncio.
- **Medidas do pacote direto do anúncio.** Com a conta do Mercado Livre conectada em Estoque, a ponte lê sozinha, uma vez por dia, as medidas e o peso do pacote cadastrados em cada anúncio. Quando ainda falta a medida, o "?" mostra de qual anúncio ela deveria vir.
- Extensão 1.16.1. No Chrome ela se recarrega sozinha depois de atualizar o programa.

## Novidade da 0.5.6
- **Shopee na impressão automática.** Ligue em Configurações → Impressão automática → Shopee. A aba da Shopee entra no grupo "Automação" e, a cada minuto, manda à térmica a etiqueta dos pacotes que a Shopee já deixa imprimir. Ela não emite NF-e nem organiza o envio: isso continua na Shopee. Um ícone flutuante na Central do Vendedor mostra se está ligada e o que fez.
- **Etiqueta da Shopee maior.** Sai no tamanho original, centralizada, com os 5 últimos dígitos do rastreio grandes para conferir na separação.
- **Separação sem "Atrasado" falso.** Só aparece quando a loja diz que está atrasado; a planilha exportada na véspera com "hoje" fica como hoje.
- Extensão 1.15.0. Ela pede acesso novo ao site da Shopee, então o Chrome a desliga depois de atualizar: abra `chrome://extensions`, ligue a "Etiqueta Térmica" e, em Detalhes, confira o acesso ao site. Até isso, nenhuma loja imprime sozinha.

## Novidade da 0.5.4
- **Chrome bem mais leve com a impressão automática ligada.** A aba do Mercado Livre confere as vendas a cada minuto pela mesma chamada que a tela usa, sem recarregar a página; só recarrega para imprimir, emitir NF-e ou a cada 10 minutos. A aba do TikTok confere a lista pela API e recarrega no máximo a cada 30 minutos.
- **Um grupo só.** Ligar a automação cria só o grupo "Automação". As abas que você abre, duplica ou tira do grupo ficam com você: a automação não fecha, não agrupa e não usa.
- **Aviso na aba da automação.** Clicou nela, aparece a pergunta: abrir uma guia nova para trabalhar, interromper a automação ou só olhar.
- Extensão 1.14.1. No Chrome ela se recarrega sozinha depois de atualizar o programa.

## Novidade da 0.5.3
- **Atualização automática no Windows.** Uma vez por dia o programa procura versão nova aqui no GitHub, confere a soma e instala quando a impressora está parada há 5 minutos. Se a versão nova não subir, a anterior volta sozinha. Para desligar: Configurações → Impressão → Atualizar o programa sozinho.
- Computador com versão anterior à 0.5.3 precisa da linha abaixo uma única vez. No Mac a atualização continua manual.

## Atualizar um computador Windows que já tem o programa
Abra o **PowerShell** (menu Iniciar, sem administrador), cole a linha e aperte Enter. Ela baixa a última versão, confere a soma e instala por cima, mantendo configuração e histórico:

```
irm https://raw.githubusercontent.com/stephensonsn/etiqueta-termica-10x15/main/windows/atualizar.ps1 | iex
```

No Mac, abra o `.dmg` novo e rode o `Instalar.command`.

## Correção da 0.5.2
- **Endereço no lugar do nome.** Quando a etiqueta do Mercado Livre vem com a rua no lugar de quem recebe, sai o nome do comprador. Só essa linha muda. Sem certeza do nome, a etiqueta sai como veio.

## Correções da 0.5.1
- **Duas etiquetas misturadas no papel.** Com o painel do Chrome e o programa de Bluetooth ligados à impressora ao mesmo tempo, cada um mandava uma etiqueta e nenhuma das duas saía certa. Agora só um aparelho escreve, uma etiqueta por vez.
- **TikTok desligado fica desligado.** Só Configurações → Impressão automática liga e desliga. Com a loja desligada, a extensão não abre aba, não cria grupo e não emite nota. Em computador novo, o TikTok começa desligado.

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
