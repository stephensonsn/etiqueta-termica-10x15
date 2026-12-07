"""Treina o detector da bancada (YOLOX-Nano, Apache-2.0) com 2 classes: produto e embalagem.

Usa só as imagens APROVADAS na revisão (revisar.py). Começa dos pesos COCO do YOLOX-Nano (transferência),
então umas centenas de imagens já bastam para começar.
Saída: saida/visao-detector.onnx (sem decodificação na rede: a bancada decodifica em visao.decodificar_yolox).
Ao fim, mede no conjunto de teste (20% das aprovadas, separado por sorteio fixo) e grava saida/medida.json.

Regras: log datado (logs/treinar_detector.log), prazo pelo volume (base + por imagem x época, com teto),
reprocesso idempotente (pasta de treino com checkpoint: continua de onde parou com --continuar).
Uso: .venv/bin/python treinar_detector.py [--epocas 60] [--continuar]
"""
import argparse
import json
import os
import random
import shutil
import subprocess
import sys

from comum_treino import BANCADA, DADOS, QUADROS, ROTULOS, SAIDA, iniciar_log, prazo, tentar

PESOS_COCO = os.path.join(SAIDA, "yolox_nano_coco.pth")
URL_PESOS = "https://github.com/Megvii-BaseDetection/YOLOX/releases/download/0.1.1rc0/yolox_nano.pth"
TREINO = os.path.join(DADOS, "yolox")
CODIGO_YOLOX = os.path.join(DADOS, "YOLOX")              # git clone do YOLOX (Apache-2.0), usado pelo caminho
MINIMO = 150

EXP = '''import os
from yolox.exp import Exp as Base
class Exp(Base):
    def __init__(self):
        super().__init__()
        self.depth, self.width = 0.33, 0.25
        self.input_size = self.test_size = (416, 416)
        self.random_size = (10, 20)
        self.mosaic_scale = (0.5, 1.5)
        self.enable_mixup = False
        self.num_classes = 2
        self.max_epoch = {epocas}
        self.no_aug_epochs = max(2, {epocas} // 10)
        self.eval_interval = 5
        self.data_num_workers = 2
        self.data_dir = "{dados}"
        self.train_ann, self.val_ann = "treino.json", "teste.json"
        self.exp_name = "bancada"
        self.output_dir = "{saida}"
    def get_model(self, sublinear=False):
        import torch.nn as nn
        from yolox.models import YOLOX, YOLOPAFPN, YOLOXHead
        if getattr(self, "model", None) is None:
            inn = [256, 512, 1024]
            backbone = YOLOPAFPN(self.depth, self.width, in_channels=inn, depthwise=True)
            head = YOLOXHead(self.num_classes, self.width, in_channels=inn, depthwise=True)
            self.model = YOLOX(backbone, head)
        return self.model
'''


def separar(log, teste=False):
    with open(ROTULOS, encoding="utf-8") as f:
        coco = json.load(f)
    aprovadas = [im for im in coco["images"] if im.get("revisado") or teste]
    if len(aprovadas) < (2 if teste else MINIMO):
        log.error("só %d imagens aprovadas; o mínimo para treinar é %d (grave mais pacotes e revise em revisar.py)", len(aprovadas), MINIMO)
        return None
    random.Random(42).shuffle(aprovadas)
    corte = int(len(aprovadas) * 0.8)
    pastas = {"treino": os.path.join(TREINO, "train2017"), "teste": os.path.join(TREINO, "val2017")}
    os.makedirs(os.path.join(TREINO, "annotations"), exist_ok=True)
    for nome, ims in (("treino", aprovadas[:corte]), ("teste", aprovadas[corte:])):
        os.makedirs(pastas[nome], exist_ok=True)
        ids = {im["id"] for im in ims}
        for im in ims:
            destino = os.path.join(pastas[nome], im["file_name"])
            if not os.path.exists(destino):
                shutil.copy(os.path.join(QUADROS, im["file_name"]), destino)
        parte = {"images": ims, "annotations": [a for a in coco["annotations"] if a["image_id"] in ids], "categories": coco["categories"]}
        with open(os.path.join(TREINO, "annotations", f"{nome}.json"), "w", encoding="utf-8") as f:
            json.dump(parte, f)
    log.info("treino %d imagens, teste %d", corte, len(aprovadas) - corte)
    return len(aprovadas)


def rodar(cmd, log, segundos):
    log.info("rodando: %s (prazo %d s)", " ".join(cmd[:6]), segundos)
    env = {**os.environ, "PYTHONPATH": CODIGO_YOLOX}
    r = subprocess.run(cmd, cwd=TREINO, timeout=segundos, capture_output=True, text=True, env=env)
    with open(os.path.join(TREINO, "ultimo-comando.log"), "w", encoding="utf-8") as f:
        f.write(r.stdout + "\n" + r.stderr)
    if r.returncode != 0:
        raise RuntimeError(f"saiu com {r.returncode}; veja {os.path.join(TREINO, 'ultimo-comando.log')}")
    return r.stdout + r.stderr


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--epocas", type=int, default=60)
    ap.add_argument("--continuar", action="store_true")
    ap.add_argument("--teste", action="store_true", help="prova o caminho (1 época, sem revisão); saída em saida/teste-detector.onnx")
    args = ap.parse_args()
    log = iniciar_log("treinar_detector")
    if args.teste:
        args.epocas = 1
    n = separar(log, args.teste)
    if not n:
        return 1
    if not os.path.isdir(CODIGO_YOLOX):
        tentar(lambda: subprocess.run(["git", "clone", "-q", "--depth", "1", "https://github.com/Megvii-BaseDetection/YOLOX.git", CODIGO_YOLOX],
                                      check=True, timeout=300), log, "baixar o código do YOLOX")
    os.makedirs(SAIDA, exist_ok=True)
    if not os.path.exists(PESOS_COCO):
        import urllib.request

        def baixar():
            urllib.request.urlretrieve(URL_PESOS, PESOS_COCO + ".tmp")
            os.replace(PESOS_COCO + ".tmp", PESOS_COCO)
        tentar(baixar, log, "baixar pesos COCO do YOLOX-Nano")
    exp = os.path.join(TREINO, "exp_bancada.py")
    with open(exp, "w", encoding="utf-8") as f:
        f.write(EXP.format(epocas=args.epocas, dados=TREINO, saida=os.path.join(TREINO, "saida")))
    py = sys.executable
    ultimo = os.path.join(TREINO, "saida", "bancada", "latest_ckpt.pth")
    # o treinador oficial do YOLOX exige placa NVIDIA; no Mac usamos treino_mac.py (MPS ou processador)
    import importlib.util
    import time as _t
    sys.path.insert(0, CODIGO_YOLOX)
    import treino_mac
    spec = importlib.util.spec_from_file_location("exp_bancada", exp)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    fim = _t.time() + prazo(n * args.epocas, base=600, por_unidade=0.6, teto=12 * 3600)
    treino_mac.treinar(mod.Exp(), TREINO, PESOS_COCO, args.epocas, 4 if args.teste else 16, os.path.join(TREINO, "saida", "bancada"),
                       log, fim, ultimo if args.continuar else None)
    melhor = os.path.join(TREINO, "saida", "bancada", "best_ckpt.pth")
    tmp = os.path.join(SAIDA, "visao-detector.tmp.onnx")
    treino_mac.exportar(mod.Exp(), melhor, tmp, log)
    medida = medir(tmp, log)
    with open(os.path.join(SAIDA, "medida.json"), "w", encoding="utf-8") as f:
        json.dump(medida, f, ensure_ascii=False, indent=1)
    final = "teste-detector.onnx" if args.teste else "visao-detector.onnx"
    os.replace(tmp, os.path.join(SAIDA, final))
    log.info("pronto: saida/%s; acerto no teste %s", final, medida)
    return 0


def medir(onnx, log):
    """Quadrados certos no teste (IoU >= 0,5 com o rótulo da mesma classe): acerto e falsos."""
    sys.path.insert(0, BANCADA)
    import cv2
    import visao
    d = visao.Detector(onnx, limiar=0.35)
    with open(os.path.join(TREINO, "annotations", "teste.json"), encoding="utf-8") as f:
        teste = json.load(f)
    achados = esperados = falsos = 0
    for im in teste["images"]:
        img = cv2.imread(os.path.join(TREINO, "val2017", im["file_name"]))
        dets = d.detectar(img)
        verdade = [(a["category_id"], (a["bbox"][0], a["bbox"][1], a["bbox"][0] + a["bbox"][2], a["bbox"][1] + a["bbox"][3]))
                   for a in teste["annotations"] if a["image_id"] == im["id"]]
        esperados += len(verdade)
        usados = set()
        for x in dets:
            cls = visao.CLASSES.index(x["classe"]) + 1
            par = next((i for i, (c, b) in enumerate(verdade) if c == cls and i not in usados and visao.iou(b, x["caixa"]) >= 0.5), None)
            if par is None:
                falsos += 1
            else:
                usados.add(par)
                achados += 1
    r = {"imagens": len(teste["images"]), "achou": achados, "esperados": esperados, "falsos": falsos,
         "acerto": round(achados / esperados, 3) if esperados else None}
    log.info("medida no teste: %s", r)
    return r


if __name__ == "__main__":
    sys.exit(main())
