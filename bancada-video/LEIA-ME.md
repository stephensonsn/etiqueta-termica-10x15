# Bancada de vídeo da embalagem

Grava cada pacote sendo embalado, ligado à etiqueta lida. A tela da bancada é o **checklist do dia**: ela substitui o papel da separação. O vídeo é a prova para reclamações como "veio faltando", "chegou outro" ou "chegou vazio" no Mercado Livre, na Shopee e no TikTok.

**O que aparece na tela e fica gravado no vídeo** (vindo da separação do Mac):
- final, pedido, canal (com Flex/Turbo), rastreio e comprador;
- **tamanho do pacote**: envelope ou caixa, medidas, peso e volumes. "Sem medida" em laranja quando falta cadastrar o produto;
- os itens com quantidade e variação;
- quem embalou, data e hora, e as marcas "Mãos vazias" e "Caixa à direita".

**Bipe:** o mesmo do leitor de código de barras, um bipe só quando a etiqueta é lida (arquivo `sons/bipe-leitor.mp3`; sem ele, um tom igual). Zumbido grave = etiqueta fora do lote de hoje ou erro.

## Como funciona na bancada

A bancada tem três áreas: **esquerda** (separado), **meio** (embalando) e **direita** (pronto).

1. Mostre a **etiqueta** para a câmera.
   - Apita, e o **final** aparece grande na tela e no vídeo.
   - A gravação começa.
2. Mostre as **duas mãos abertas e vazias**. O vídeo marca "Mãos vazias".
3. Mostre o **produto e a quantidade**, embale e feche a caixa no meio.
4. Ponha a caixa à **direita**. O vídeo marca "Caixa à direita".
5. A gravação termina de dois jeitos:
   - **Próxima etiqueta:** o vídeo anterior é salvo e o novo começa.
   - **Bancada vazia:** sem mãos na mesa por 8 s depois da caixa ir para a direita, o vídeo é salvo sozinho.

**Travas**
- A mesma etiqueta de novo não reinicia o vídeo.
- A etiqueta que acabou de ser gravada é ignorada por 60 s.
- O código de barras da caixa do produto (EAN) nunca dispara gravação. Só valem as etiquetas de envio:
  - Mercado Livre: 11 dígitos começando com 4, ou o QR;
  - TikTok: 13 dígitos começando com 33.

  Para mudar, edite `etiquetas` no `config.json`.
- Vídeo interrompido por queda de energia é recuperado na próxima vez que a bancada abrir.

## Computador da bancada

| Onde | Funciona? |
|---|---|
| Notebook ou mini PC com Windows 10/11 | Sim: `instalar.bat` |
| Linux, inclusive TV box com Armbian | Sim: `bash instalar.sh` |
| Mac | Sim: `bash instalar.sh` |
| TV box com Android de fábrica | Não nesta versão. Instale o Armbian no TV box ou use um mini PC simples |

- **Mínimo:**
  - 4 GB de RAM;
  - 2 portas USB (uma por webcam). Se for usar hub, que seja com fonte;
  - 20 GB livres.
- **Espaço:** cada minuto de vídeo ocupa uns 0,6 MB. A cópia local é apagada 3 dias depois de chegar à nuvem.
- **Câmera 1:** presa acima da bancada, vendo as três áreas.
- **Câmera 2 (opcional):** de lado, perto da etiqueta e do produto. Aparece no canto do vídeo. Funciona com uma câmera só.

## Instalar e rodar

```
bash instalar.sh          (Windows: dar dois cliques em instalar.bat)
.venv/bin/python bancada.py cameras     mostra os números das webcams
```

1. Ponha os números das webcams em `"cameras"` no `config.json`. O primeiro número é a câmera de cima.
2. Rode a bancada:

   ```
   .venv/bin/python bancada.py
   ```

3. Abra a página em tela cheia no navegador do próprio computador: `http://127.0.0.1:8765` (no Chrome, `--kiosk`). Telas: Entrar, Conectar o Google Drive, Lote de hoje, Embalando e Vídeos e reclamações.

A página só abre no próprio computador da bancada. Nenhuma porta é aberta para a rede.

## Ligar ao Mac (Bancada na rede)

Dois jeitos, escolhidos no painel da ponte em **Configurações → Bancada na rede**:

- **Neste computador:** ponte e bancada no mesmo computador. A porta 9180 escuta só em `127.0.0.1`; nada fica aberto na rede.
- **Em outro computador da rede:** a porta escuta só no IP da rede local. A bancada acha a ponte sozinha: procura em
  `127.0.0.1` e depois na própria rede (/24) na porta 9180, e reconhece a ponte pela resposta de `/bancada/saude`.
  Se achar mais de uma, a tela **Entrar** lista as encontradas para escolher. O endereço escolhido fica em
  `logs/mac-endereco.json`; se o Mac trocar de IP, a bancada procura de novo.

Passos:
1. No painel: cadastre um usuário por pessoa (a senha fica guardada só como hash) e ligue a chave
   "Deixar a bancada buscar o lote". Desligada, nenhuma porta fica aberta.
2. Na bancada, o `config.json` já vem com `"mac": {"endereco": "auto"}`. Para fixar um endereço, ponha-o ali;
   `"nenhum"` desliga o Mac.
3. Na tela **Entrar**, cada pessoa entra com o usuário e a senha dela. O vídeo registra quem embalou.

Sem rede, a bancada continua gravando com a última cópia do lote e avisa o Mac quando a rede voltar, sem duplicar.

## Onde guardar os vídeos (menu Armazenamento)

**Google Drive (recomendado).** Os vídeos vão para a pasta `Bancada - Embalagens/AAAA-MM` do Drive da loja. Só o app
enxerga o que ele mesmo criou (permissão `drive.file`).

1. Uma vez, no `console.cloud.google.com`, com a conta da loja: ative a **Google Drive API**; na **tela de consentimento**,
   tipo Externo, escopo só `drive.file`, e **Publicar o app (Em produção)**, porque em Teste o login cai a cada 7 dias;
   em **Credenciais → ID do cliente OAuth**, escolha **App para computador** e baixe o JSON.
2. No painel da ponte: **Configurações → Bancada na rede → Conta do Google → Enviar arquivo da credencial**. As
   bancadas recebem a credencial sozinhas, depois do login (fica em `logs/google-cliente.json`, fora do git).
3. Na bancada, menu **Armazenamento → Fazer login com o Google**: o navegador abre a conta do Google e volta para a
   bancada (`http://127.0.0.1:8765/`). O token fica só neste computador (`token-drive.json`, fora do git).
   **Desconectar** apaga o token; os vídeos já enviados continuam no Drive.

**Só neste computador (não recomendado).** Os vídeos não saem do computador e são apagados sozinhos depois de
**30 dias** (`local_guardar_dias` no `config.json`). Vídeo protegido (reclamação) nunca é apagado. Se o computador
estragar ou for formatado, os vídeos se perdem.

A troca entre os dois vale na hora, sem reiniciar, e fica bloqueada enquanto um pacote está sendo gravado.

**Espaço:** cada minuto de vídeo ocupa uns 0,6 MB. A cópia local é apagada 3 dias depois de chegar à nuvem.
- **Câmera 1:** presa acima da bancada, vendo as três áreas.
- **Câmera 2 (opcional):** de lado, perto da etiqueta e do produto. Aparece no canto do vídeo. Funciona com uma câmera só.

## Instalar e rodar

```
bash instalar.sh          (Windows: dar dois cliques em instalar.bat)
.venv/bin/python bancada.py cameras     mostra os números das webcams
```

1. Ponha os números das webcams em `"cameras"` no `config.json`. O primeiro número é a câmera de cima.
2. Rode a bancada:

   ```
   .venv/bin/python bancada.py
   ```

3. Abra a página em tela cheia no navegador do próprio computador: `http://127.0.0.1:8765` (no Chrome, `--kiosk`). Telas: Entrar, Conectar o Google Drive, Lote de hoje, Embalando e Vídeos e reclamações.

A página só abre no próprio computador da bancada. Nenhuma porta é aberta para a rede.

## Ligar ao Mac (Bancada na rede)

A bancada roda em outro computador da rede e busca o lote do dia no Mac a cada 30 s.

1. No painel da ponte do Mac: **Configurações → Bancada na rede**.
   - Cadastre um usuário por pessoa (a senha você digita ali; fica guardada só como hash).
   - Ligue a chave. O painel mostra o endereço, ex.: `http://192.168.15.18:9180`.
   - A porta escuta só no IP da rede local, só com login e fica desligada até você ligar.
2. No `config.json` da bancada, em `"mac"`, ponha esse endereço em `"endereco"`.
3. Na tela **Entrar** da bancada, cada pessoa entra com o usuário e a senha dela. O vídeo registra quem embalou.

Sem rede, a bancada continua gravando com a última cópia do lote e avisa o Mac quando a rede voltar, sem duplicar.

## Google Drive (login pelo QR, como na TV)

Os vídeos vão para a pasta `Bancada - Embalagens/AAAA-MM` do Drive. Só o app enxerga o que ele mesmo criou (permissão `drive.file`).

1. No `console.cloud.google.com`, com a conta do Drive: ative a **Google Drive API** e crie **Credenciais → ID do cliente OAuth → TVs e dispositivos de entrada limitada**. Baixe o JSON e salve como `client_secret_tv.json` nesta pasta.
2. Na bancada, a tela **Conectar o Google Drive** mostra um QR e um código. Abra `google.com/device` no celular, digite o código e escolha a conta.
3. O token fica só neste computador (`token-drive.json`, fora do git).

**Espaço:** acima de 80% da conta a tela avisa; acima de 95% para de enviar e guarda no computador. Vídeo com mais de 90 dias é apagado, menos os da pasta **Protegidos**. Um minuto de vídeo ocupa uns 0,6 MB (960x540, 10 quadros por segundo).

| Plano Google One (Brasil, 07/12/2026) | Espaço | Preço |
|---|---|---|
| Grátis | 15 GB (dividido com Gmail e Fotos) | R$ 0 |
| Lite | 30 GB | R$ 4,50/mês |
| Basic | 100 GB | R$ 9,99/mês |

## Reclamação: vídeo, link e prova

Na tela **Vídeos e reclamações**, busque pelo **número do pedido** (como aparece na reclamação), pelo final ou pelo rastreio:
- **Copiar link:** só aí o vídeo fica aberto para quem tiver o link;
- **Baixar vídeo:** para subir na Shopee ou no TikTok;
- **Baixar prova:** JPG de até 5 MB para o Mercado Livre (que só aceita JPG, PNG ou PDF), com 4 quadros do vídeo, pedido, embalagem, itens, link e SHA-256;
- **Proteger:** o vídeo nunca é apagado.

## Ligar o YouTube (opção antiga; o padrão agora é o Drive)

Para usar, troque `"nuvem": "drive"` por `"nuvem": "youtube"` no `config.json`.

Até este passo a bancada fica em **modo de teste**: grava tudo, mas não envia nada. A página mostra "Teste, não enviado".

1. Entre em `console.cloud.google.com` com a conta do canal e crie um projeto (ex.: "Bancada").
2. **APIs e serviços → Biblioteca:** ative a **YouTube Data API v3**.
3. **Tela de consentimento OAuth:**
   - tipo **Externo**;
   - preencha nome e e-mail;
   - em **Status de publicação**, clique **Publicar app** (fica "Em produção").

   No modo "Teste", o login cai a cada 7 dias. Não precisa mandar o app para verificação: é para uso próprio, e o Google só mostra o aviso "app não verificado", que você aceita no login.
4. **Credenciais → Criar credenciais → ID do cliente OAuth:**
   - tipo **App para computador**;
   - baixe o JSON e salve como `client_secret.json` nesta pasta.
5. No computador da bancada, rode:

   ```
   .venv/bin/python bancada.py login
   ```

   Abre o navegador para você entrar na conta do canal e autorizar.
6. No `config.json`, troque `"ligado": false` por `"ligado": true` dentro de `"youtube"` e reinicie a bancada.

O `client_secret.json` e o `token-youtube.json` ficam só neste computador e não vão para o git (estão no `.gitignore`).

**Limites do YouTube**
- Até **100 envios por dia** por canal. A bancada para em 95; o resto vai no dia seguinte.
- O vídeo vai sempre **privado**.
- **Título:** `Embalagem <final> | <rastreio> | <data hora>`. Sem nome nem endereço de cliente.
- **Descrição:**
  - as marcas de tempo;
  - o SHA-256 do arquivo original.

## Reclamação: achar e proteger o vídeo

1. Na página, digite o **final** ou o rastreio e clique **Buscar**.
2. Clique em **YouTube** e mande o link para a plataforma. Cada marca ("Mãos vazias", "Caixa à direita") abre o vídeo naquele segundo.
3. Clique **Proteger**. O vídeo entra na playlist "Protegidos (reclamação)" e não é apagado nunca. Também dá para pôr o vídeo nessa playlist direto no YouTube Studio: a bancada respeita.

Pela linha de comando:

```
.venv/bin/python bancada.py proteger 82641
```

## Limpeza automática (todo dia)

- **YouTube:** apaga os vídeos com mais de **90 dias**, menos os protegidos.

  90 dias cobrem os prazos de reclamação:
  - Mercado Livre: 30 dias depois de receber;
  - TikTok: 30 dias depois de entregue, ou 90 se for defeito;
  - CDC: 90 dias.
- **Local:** apaga a cópia 3 dias depois de confirmado o envio, menos os protegidos.

## Onde ver o que aconteceu

- `logs/bancada.log`: cada passo com data e hora (gravou, salvou, enviou, apagou, erro).
- `videos/indice.jsonl`: um registro por vídeo.
- `logs/simulado.jsonl`: no modo de teste, o que teria sido enviado.

## Comandos

```
python bancada.py                 roda a bancada
python bancada.py --fonte v.mp4   testa com um vídeo no lugar da câmera
python bancada.py enviar          manda agora o que está na fila
python bancada.py limpar          roda a limpeza agora
python bancada.py proteger 82641  protege pelo final ou rastreio
python -m pytest -q tests         testes
```
