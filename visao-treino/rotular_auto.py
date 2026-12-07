"""Rotulagem automática para treinar o detector (no Mac): OWLv2 (Apache-2.0) acha "produto" e "embalagem".

Entrada: vídeos da bancada em dados/videos/*.mp4 (copie da pasta videos/ da bancada) e/ou fotos em
dados/fotos/*.png|jpg. De cada vídeo tira 1 quadro a cada --cada segundos.
Saída: dados/quadros/<id>.jpg e dados/rotulos.json (COCO; cada imagem com "revisado": false até a revisão).
Depois: revisar.py mostra uma amostra para aprovar ou corrigir.

Regras: log datado (logs/rotular_auto.log), prazo pelo volume, reprocesso idempotente (quadro já rotulado
não é refeito). Uso: .venv/bin/python rotular_auto.py [--cada 2] [--limiar 0.25]
"""
import argparse
import hashlib
import json
import os
import sys

import cv2

from comum_treino import CLASSES, DADOS, QUADROS, ROTULOS, Prazo, imagens, iniciar_log, prazo

MODELO = "google/owlv2-base-patch16-ensemble"
# frases que o OWLv2 entende -> nossa classe (1 = produto, 2 = embalagem)
FRASES = {"a product held in a hand": 1, "a small product item": 1, "a toy": 1, "a button pin badge": 1,
          "an object held in hands": 1, "a cup": 1, "a small gift item": 1,
          "a cardboard box": 2, "a shipping envelope": 2, "a plastic mailer bag": 2}


def quadros_dos_videos(cada, log):
    pasta = os.path.join(DADOS, "videos")
    saida = []
    for v in sorted(os.listdir(pasta)) if os.path.isdir(pasta) else []:
        if not v.lower().endswith(".mp4"):
            continue
        cap = cv2.VideoCapture(os.path.join(pasta, v))
        fps = cap.get(cv2.CAP_PROP_FPS) or 10
        n = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
        for i in range(0, n, max(int(fps * cada), 1)):
            ident = hashlib.sha1(f"{v}|{i}".encode()).hexdigest()[:12]
            destino = os.path.join(QUADROS, ident + ".jpg")
            if not os.path.exists(destino):
                cap.set(cv2.CAP_PROP_POS_FRAMES, i)
                ok, q = cap.read()
                if not ok:
                    continue
                cv2.imwrite(destino, q, [cv2.IMWRITE_JPEG_QUALITY, 90])
            saida.append((ident, destino, f"{v}#{i}"))
        cap.release()
    for f in imagens(os.path.join(DADOS, "fotos")):
        ident = hashlib.sha1(f.encode()).hexdigest()[:12]
        destino = os.path.join(QUADROS, ident + ".jpg")
        if not os.path.exists(destino):
            cv2.imwrite(destino, cv2.imread(f), [cv2.IMWRITE_JPEG_QUALITY, 90])
        saida.append((ident, destino, os.path.basename(f)))
    log.info("%d quadros para rotular", len(saida))
    return saida


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--cada", type=float, default=2.0)
    ap.add_argument("--limiar", type=float, default=0.25, help="embalagem")
    ap.add_argument("--limiar-produto", type=float, default=0.15)
    args = ap.parse_args()
    log = iniciar_log("rotular_auto")
    os.makedirs(QUADROS, exist_ok=True)
    coco = {"images": [], "annotations": [], "categories": [{"id": i + 1, "name": c} for i, c in enumerate(CLASSES)]}
    if os.path.exists(ROTULOS):
        with open(ROTULOS, encoding="utf-8") as f:
            coco = json.load(f)
    feitos = {im["id_texto"] for im in coco["images"]}
    lista = [q for q in quadros_dos_videos(args.cada, log) if q[0] not in feitos]
    if not lista:
        log.info("nada novo para rotular")
        return 0
    import torch
    from PIL import Image
    from transformers import Owlv2ForObjectDetection, Owlv2Processor
    proc = Owlv2Processor.from_pretrained(MODELO)
    modelo = Owlv2ForObjectDetection.from_pretrained(MODELO).eval()
    frases = list(FRASES)
    prox_img = max([im["id"] for im in coco["images"]], default=0) + 1
    prox_ann = max([a["id"] for a in coco["annotations"]], default=0) + 1
    with Prazo(prazo(len(lista), base=120, por_unidade=8), log, f"OWLv2 em {len(lista)} quadros") as p:
        for ident, arq, origem in lista:
            p.conferir()
            img = Image.open(arq).convert("RGB")
            ent = proc(text=[frases], images=img, return_tensors="pt")
            with torch.no_grad():
                sai = modelo(**ent)
            lado = max(img.size)               # OWLv2 trabalha num quadrado com o lado maior
            res = proc.post_process_grounded_object_detection(sai, threshold=min(args.limiar, args.limiar_produto), target_sizes=[(lado, lado)])[0]
            caixas = []
            for caixa, nota, rot in zip(res["boxes"].tolist(), res["scores"].tolist(), res["labels"].tolist()):
                if nota < (args.limiar_produto if FRASES[frases[rot]] == 1 else args.limiar):
                    continue
                x1, y1, x2, y2 = [max(0.0, v) for v in caixa]
                x2, y2 = min(x2, img.width), min(y2, img.height)
                if (x2 - x1) * (y2 - y1) > 0.8 * img.width * img.height or x2 - x1 < 8 or y2 - y1 < 8:
                    continue                     # quadro inteiro ou ponto: lixo
                caixas.append((FRASES[frases[rot]], [x1, y1, x2, y2], nota))
            caixas = _nms(caixas)
            coco["images"].append({"id": prox_img, "id_texto": ident, "file_name": os.path.basename(arq), "width": img.width,
                                   "height": img.height, "origem": origem, "revisado": False})
            for cls, (x1, y1, x2, y2), nota in caixas:
                coco["annotations"].append({"id": prox_ann, "image_id": prox_img, "category_id": cls, "bbox": [x1, y1, x2 - x1, y2 - y1],
                                            "area": (x2 - x1) * (y2 - y1), "iscrowd": 0, "nota": round(nota, 3)})
                prox_ann += 1
            prox_img += 1
            if prox_img % 20 == 0:
                _gravar(coco)
    _gravar(coco)
    log.info("rotulados: %d imagens, %d quadrados no total", len(coco["images"]), len(coco["annotations"]))
    return 0


def _nms(caixas, limite=0.5):
    """Tira quadrados repetidos da mesma classe (frases diferentes acham o mesmo objeto)."""
    def iou(a, b):
        x1, y1, x2, y2 = max(a[0], b[0]), max(a[1], b[1]), min(a[2], b[2]), min(a[3], b[3])
        i = max(0, x2 - x1) * max(0, y2 - y1)
        return i / ((a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - i + 1e-9)
    saida = []
    for c in sorted(caixas, key=lambda c: -c[2]):
        if all(c[0] != s[0] or iou(c[1], s[1]) < limite for s in saida):
            saida.append(c)
    return saida


def _gravar(coco):
    tmp = ROTULOS + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(coco, f)
    os.replace(tmp, ROTULOS)


if __name__ == "__main__":
    sys.exit(main())
