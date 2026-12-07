"""Catálogo de produtos: um vetor por foto de cada SKU -> saida/catalogo.npz + saida/catalogo-nomes.json.

Fotos de cada SKU (o que houver):
  dados/referencias/<sku>/*.jpg   fotos do anúncio (buscar_referencias.py)
  dados/recortes/<sku>/*.jpg      recortes que a bancada guardou em pedidos de um SKU só
Nomes: dados/referencias/nomes.json {sku: "Copo azul"} (opcional; buscar_referencias.py grava).

Usa o mesmo código da bancada (visao.Identificador) para o vetor sair igual nos dois lados.
Mede também a confusão: para cada foto, o SKU mais parecido (sem contar ela mesma) é o certo?
Reprocesso idempotente: guarda os vetores por arquivo em dados/vetores-cache.npz e só calcula foto nova.
Uso: .venv/bin/python gerar_catalogo.py
"""
import json
import os
import sys

import cv2
import numpy as np

from comum_treino import BANCADA, DADOS, RECORTES, REFERENCIAS, SAIDA, Prazo, imagens, iniciar_log, prazo

sys.path.insert(0, BANCADA)
import visao  # noqa: E402

CACHE = os.path.join(DADOS, "vetores-cache.npz")


def fotos_por_sku():
    saida = {}
    for raiz in (REFERENCIAS, RECORTES):
        if not os.path.isdir(raiz):
            continue
        for sku in sorted(os.listdir(raiz)):
            fs = imagens(os.path.join(raiz, sku))
            if fs:
                saida.setdefault(sku, []).extend(fs)
    return saida


def main():
    log = iniciar_log("gerar_catalogo")
    modelo = os.path.join(SAIDA, "visao-ident.onnx")
    if not os.path.exists(modelo):
        log.error("falta %s: rode exportar_identificador.py antes", modelo)
        return 1
    ident = visao.Identificador(modelo, catalogo=None)
    fotos = fotos_por_sku()
    total = sum(len(v) for v in fotos.values())
    if not total:
        log.error("nenhuma foto em %s nem em %s", REFERENCIAS, RECORTES)
        return 1
    cache = {}
    if os.path.exists(CACHE):
        d = np.load(CACHE, allow_pickle=False)
        cache = {str(k): v for k, v in zip(d["arquivos"], d["vetores"])}
    skus, vetores, arquivos = [], [], []
    with Prazo(prazo(total, base=60, por_unidade=1.0), log, f"vetores de {total} fotos ({len(fotos)} SKUs)") as p:
        novos = 0
        for sku, fs in fotos.items():
            for f in fs:
                p.conferir()
                chave = f"{f}|{os.path.getmtime(f):.0f}"
                v = cache.get(chave)
                if v is None:
                    img = cv2.imread(f)
                    if img is None:
                        log.warning("foto ilegível, pulei: %s", f)
                        continue
                    v = ident.vetor(img)
                    cache[chave] = v
                    novos += 1
                skus.append(sku)
                vetores.append(v)
                arquivos.append(chave)
        log.info("%d vetores novos, %d do cache", novos, len(vetores) - novos)
    os.makedirs(SAIDA, exist_ok=True)
    np.savez(CACHE, arquivos=np.array(list(cache)), vetores=np.stack(list(cache.values())))
    V = np.stack(vetores).astype(np.float32)
    tmp = os.path.join(SAIDA, "catalogo.tmp.npz")
    np.savez(tmp, skus=np.array(skus), vetores=V)
    os.replace(tmp, os.path.join(SAIDA, "catalogo.npz"))
    nomes = {}
    arq_nomes = os.path.join(REFERENCIAS, "nomes.json")
    if os.path.exists(arq_nomes):
        with open(arq_nomes, encoding="utf-8") as f:
            nomes = json.load(f)
    with open(os.path.join(SAIDA, "catalogo-nomes.json"), "w", encoding="utf-8") as f:
        json.dump({s: nomes.get(s, s) for s in set(skus)}, f, ensure_ascii=False, indent=1)
    acerto = medir(skus, V)
    log.info("catálogo: %d SKUs, %d fotos; acerto deixando uma de fora: %s", len(set(skus)), len(skus),
             f"{acerto:.0%}" if acerto is not None else "sem SKU com 2 fotos ou mais")
    return 0


def medir(skus, V):
    """Para cada foto de SKU com 2+ fotos: o vizinho mais parecido (fora ela) é do mesmo SKU?"""
    sims = V @ V.T
    np.fill_diagonal(sims, -1)
    contagem = {s: skus.count(s) for s in set(skus)}
    certos = total = 0
    for i, s in enumerate(skus):
        if contagem[s] < 2:
            continue
        total += 1
        certos += skus[int(sims[i].argmax())] == s
    return certos / total if total else None


if __name__ == "__main__":
    sys.exit(main())
