# Visão da bancada: treino no Mac

A bancada reconhece os produtos em tempo real com dois modelos de licença livre (Apache-2.0):

- **Detector** YOLOX-Nano: acha "produto" e "embalagem" no quadro (8 a 10 ms por quadro em 2 núcleos do M4).
- **Identificador** DINOv2-S: diz qual produto é, comparando com as fotos de cada produto (40 ms por produto).

Na bancada eles rodam só com o OpenCV (nada de PyTorch lá). Sem os modelos, a visão fica desligada e o resto segue igual.
Os avisos de contagem e de produto errado começam **desligados** (`visao.avisar_contagem` e `visao.avisar_errado` no
`config.json` da bancada). Só ligue depois de medir: contagem certa em 95% dos pacotes e produto certo em 90%.

Modelos, fotos de produto e vídeos **nunca vão para o git** (o repositório é público): `dados/` e `saida/` ficam fora.

## Preparar (uma vez)

```bash
cd visao-treino
python3.12 -m venv .venv && .venv/bin/pip install -r requirements-treino.txt
```

O YOLOX é baixado pelo próprio `treinar_detector.py` (o pip install dele falha no Mac; o treinador oficial dele
exige placa NVIDIA, por isso o treino usa `treino_mac.py`, no processador).

## Passo a passo

1. **Identificador** (não precisa de treino): `.venv/bin/python exportar_identificador.py`
2. **Fotos de cada produto**:
   - `buscar_referencias.py`: fotos dos anúncios do Mercado Livre pela ponte (API oficial; precisa de uma conta
     conectada no painel da ponte, em Mercado Livre). A página pública do anúncio recusa robôs.
   - A bancada guarda sozinha até 30 recortes por produto nos pedidos de um produto só (`bancada-video/dados-visao/recortes/`).
     Copie para `dados/recortes/`.
3. **Catálogo**: `.venv/bin/python gerar_catalogo.py` (mostra o acerto deixando uma foto de fora).
4. **Rótulos do detector**: copie uns 20 vídeos da bancada para `dados/videos/` e rode
   `.venv/bin/python rotular_auto.py` (OWLv2 marca sozinho).
5. **Revisar**: `.venv/bin/python revisar.py` e abra http://127.0.0.1:8770. Clique no quadrado para trocar
   produto, embalagem ou apagar; arraste para criar. Só imagem aprovada entra no treino (mínimo 150).
6. **Treinar**: `.venv/bin/python treinar_detector.py` (`--continuar` retoma; `--teste` só prova o caminho).
   Grava `saida/medida.json` com o acerto no conjunto de teste.
7. **Publicar na bancada**: `bash publicar_modelos.sh` (mesmo computador) ou
   `bash publicar_modelos.sh usuario@IP:/caminho/bancada-video`. Faz backup, confere que a bancada carrega e volta
   sozinho se falhar.

Todos os scripts gravam log com data e hora em `logs/`, têm prazo pelo volume e podem rodar de novo sem duplicar.
