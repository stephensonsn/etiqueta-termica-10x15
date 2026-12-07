"""Laço de treino do YOLOX-Nano que roda no Mac (GPU Apple/MPS ou processador).

O treinador oficial do YOLOX só funciona com placa NVIDIA (CUDA). Aqui usamos (no processador) o modelo e a perda do próprio
YOLOX (que não dependem de CUDA) com um laço simples: letterbox 416 igual ao da bancada, espelhamento e cor
como aumento de dados, SGD com cosseno. Salva saida/bancada/{latest,best}_ckpt.pth no formato do YOLOX
(chave "model"), então o export_onnx oficial funciona igual.
"""
import json
import math
import os
import random
import time

import cv2
import numpy as np
import torch


def letterbox(img, lado=416):
    h, w = img.shape[:2]
    r = min(lado / h, lado / w)
    peq = cv2.resize(img, (int(w * r), int(h * r)), interpolation=cv2.INTER_LINEAR)
    fundo = np.full((lado, lado, 3), 114, dtype=np.uint8)
    fundo[:peq.shape[0], :peq.shape[1]] = peq
    return fundo, r


class Conjunto(torch.utils.data.Dataset):
    def __init__(self, pasta_img, anotacoes, lado=416, aumentar=True, max_rotulos=60):
        with open(anotacoes, encoding="utf-8") as f:
            coco = json.load(f)
        self.pasta, self.lado, self.aumentar, self.max = pasta_img, lado, aumentar, max_rotulos
        self.imagens = coco["images"]
        self.por_img = {}
        for a in coco["annotations"]:
            self.por_img.setdefault(a["image_id"], []).append(a)

    def __len__(self):
        return len(self.imagens)

    def __getitem__(self, i):
        im = self.imagens[i]
        img = cv2.imread(os.path.join(self.pasta, im["file_name"]))
        caixas = np.array([[a["category_id"] - 1, *a["bbox"]] for a in self.por_img.get(im["id"], [])], dtype=np.float32).reshape(-1, 5)
        if self.aumentar:
            if random.random() < 0.5:
                img = img[:, ::-1].copy()
                caixas[:, 1] = img.shape[1] - caixas[:, 1] - caixas[:, 3]
            hsv = cv2.cvtColor(img, cv2.COLOR_BGR2HSV).astype(np.float32)
            hsv[..., 1] *= random.uniform(0.7, 1.3)
            hsv[..., 2] *= random.uniform(0.7, 1.3)
            img = cv2.cvtColor(np.clip(hsv, 0, 255).astype(np.uint8), cv2.COLOR_HSV2BGR)
        img, r = letterbox(img, self.lado)
        alvo = np.zeros((self.max, 5), dtype=np.float32)
        if len(caixas):
            c = caixas[: self.max].copy()
            c[:, 1:] *= r
            alvo[: len(c), 0] = c[:, 0]
            alvo[: len(c), 1] = c[:, 1] + c[:, 3] / 2          # cx
            alvo[: len(c), 2] = c[:, 2] + c[:, 4] / 2          # cy
            alvo[: len(c), 3] = c[:, 3]
            alvo[: len(c), 4] = c[:, 4]
        return torch.from_numpy(img.transpose(2, 0, 1).astype(np.float32)), torch.from_numpy(alvo)


def carregar_pesos(modelo, caminho, log):
    """Pesos COCO, menos as camadas que mudam de tamanho (80 classes -> 2)."""
    ck = torch.load(caminho, map_location="cpu", weights_only=False)
    ck = ck.get("model", ck)
    meu = modelo.state_dict()
    bons = {k: v for k, v in ck.items() if k in meu and meu[k].shape == v.shape}
    modelo.load_state_dict(bons, strict=False)
    log.info("pesos COCO: %d de %d camadas aproveitadas", len(bons), len(meu))


def treinar(exp, pasta_treino, pesos, epocas, lote, saida, log, prazo_fim, continuar=None):
    # processador: o YOLOX usa .type("torch.mps.FloatTensor"), que o PyTorch recusa no GPU da Apple (MPS)
    disp = torch.device("cpu")
    torch.set_num_threads(max(os.cpu_count() - 1, 1))
    log.info("treinando no dispositivo %s", disp)
    modelo = exp.get_model()
    if continuar and os.path.exists(continuar):
        ck = torch.load(continuar, map_location="cpu", weights_only=False)
        modelo.load_state_dict(ck["model"])
        inicio = ck.get("start_epoch", 0)
        melhor = ck.get("melhor", float("inf"))
    else:
        carregar_pesos(modelo, pesos, log)
        inicio, melhor = 0, float("inf")
    modelo.to(disp).train()
    dados = Conjunto(os.path.join(pasta_treino, "train2017"), os.path.join(pasta_treino, "annotations", "treino.json"))
    carga = torch.utils.data.DataLoader(dados, batch_size=lote, shuffle=True, num_workers=0, drop_last=len(dados) > lote)
    lr0 = 0.01 * lote / 64
    otim = torch.optim.SGD(modelo.parameters(), lr=lr0, momentum=0.9, weight_decay=5e-4, nesterov=True)
    passos = max(len(carga), 1) * epocas
    os.makedirs(saida, exist_ok=True)
    n = inicio * max(len(carga), 1)
    for ep in range(inicio, epocas):
        soma, cont, t0 = 0.0, 0, time.time()
        for img, alvo in carga:
            if time.time() > prazo_fim:
                raise TimeoutError("o treino passou do prazo; rode de novo com --continuar")
            lr = lr0 * 0.5 * (1 + math.cos(math.pi * n / passos)) if n > 30 else lr0 * n / 30
            for g in otim.param_groups:
                g["lr"] = lr
            perdas = modelo(img.to(disp), alvo.to(disp))
            perda = perdas["total_loss"]
            otim.zero_grad()
            perda.backward()
            otim.step()
            soma, cont, n = soma + float(perda), cont + 1, n + 1
        media = soma / max(cont, 1)
        log.info("época %d/%d: perda %.3f (%.0f s)", ep + 1, epocas, media, time.time() - t0)
        estado = {"model": {k: v.cpu() for k, v in modelo.state_dict().items()}, "start_epoch": ep + 1, "melhor": min(melhor, media)}
        torch.save(estado, os.path.join(saida, "latest_ckpt.pth"))
        if media < melhor:
            melhor = media
            torch.save(estado, os.path.join(saida, "best_ckpt.pth"))
    return melhor


def exportar(exp, ckpt, destino, log, lado=416):
    """ONNX sem decodificação (a bancada decodifica em visao.decodificar_yolox). Confere contra o PyTorch."""
    modelo = exp.get_model()
    modelo.load_state_dict(torch.load(ckpt, map_location="cpu", weights_only=False)["model"])
    modelo.head.decode_in_inference = False
    modelo.eval()
    x = torch.rand(1, 3, lado, lado) * 255
    with torch.no_grad():
        ref = modelo(x).numpy()
    torch.onnx.export(modelo, x, destino, input_names=["images"], output_names=["output"], opset_version=17, dynamo=False)
    import onnxruntime as ort
    s = ort.InferenceSession(destino, providers=["CPUExecutionProvider"])
    out = s.run(None, {"images": x.numpy()})[0]
    dif = float(np.abs(out - ref).max())
    if out.shape != ref.shape or dif > 1e-2:
        raise RuntimeError(f"ONNX não bate com o PyTorch (diferença {dif:.4f})")
    log.info("exportado %s (%.1f MB, saída %s, diferença %.5f)", os.path.basename(destino), os.path.getsize(destino) / 1e6, out.shape, dif)
