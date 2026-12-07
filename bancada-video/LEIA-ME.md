# Bancada de vídeo da embalagem

Grava cada pacote sendo embalado, ligado ao rastreio lido na etiqueta. O vídeo vai **privado** para o YouTube e fica lá por 90 dias. É a prova para reclamações como "veio faltando", "chegou outro" ou "chegou vazio".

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
- **Espaço:** cada minuto de vídeo ocupa uns 3 a 5 MB. A cópia local é apagada 3 dias depois de chegar ao YouTube.
- **Câmera 1:** presa acima da bancada, vendo as três áreas.
- **Câmera 2:** de lado, perto da etiqueta e do produto. Aparece no canto do vídeo.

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

3. Abra a página no navegador do próprio computador: `http://127.0.0.1:8765`. Ela tem:
   - prévia das câmeras;
   - busca pelo final ou pelo rastreio;
   - botão **Proteger**.

A página só abre no próprio computador da bancada. Nenhuma porta é aberta para a rede.

## Ligar o YouTube (o dono da conta faz, uma vez)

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
