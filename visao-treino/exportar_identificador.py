"""Exporta o identificador de produtos (DINOv2-S, Apache-2.0) para ONNX: saida/visao-ident.onnx.

Não precisa de treino: o modelo já sabe "parecer" imagens. Cada SKU entra pelo catálogo (gerar_catalogo.py).
Saída do ONNX: o vetor CLS (384 números) de uma imagem 224x224 normalizada como no ImageNet.
Idempotente: se o arquivo já existe e confere com o modelo, não refaz. Uso: .venv/bin/python exportar_identificador.py
"""
import os
import sys

import numpy as np

from comum_treino import SAIDA, Prazo, iniciar_log, tentar

MODELO = "facebook/dinov2-small"
DESTINO = os.path.join(SAIDA, "visao-ident.onnx")


def main():
    log = iniciar_log("exportar_identificador")
    import torch
    from transformers import AutoModel

    os.makedirs(SAIDA, exist_ok=True)
    with Prazo(900, log, "exportar DINOv2-S"):
        modelo = tentar(lambda: AutoModel.from_pretrained(MODELO), log, f"baixar {MODELO}").eval()

        class SoCLS(torch.nn.Module):
            def __init__(self, m):
                super().__init__()
                self.m = m

            def forward(self, x):
                return self.m(pixel_values=x).last_hidden_state[:, 0]

        rede = SoCLS(modelo).eval()
        x = torch.rand(1, 3, 224, 224)
        with torch.no_grad():
            ref = rede(x).numpy()
        if os.path.exists(DESTINO) and _confere(DESTINO, x.numpy(), ref):
            log.info("já exportado e conferido: %s", DESTINO)
            return 0
        tmp = DESTINO + ".tmp"
        torch.onnx.export(rede, x, tmp, input_names=["imagem"], output_names=["vetor"], opset_version=17, dynamo=False)
        if not _confere(tmp, x.numpy(), ref):
            os.remove(tmp)
            log.error("ONNX não bate com o PyTorch; nada foi trocado")
            return 1
        os.replace(tmp, DESTINO)
        log.info("exportado: %s (%.1f MB)", DESTINO, os.path.getsize(DESTINO) / 1e6)
    return 0


def _confere(caminho, x, ref):
    import onnxruntime as ort
    s = ort.InferenceSession(caminho, providers=["CPUExecutionProvider"])
    out = s.run(None, {s.get_inputs()[0].name: x})[0]
    return out.shape == ref.shape and float(np.abs(out - ref).max()) < 1e-3


if __name__ == "__main__":
    sys.exit(main())
