import os
import sys

import numpy as np
import pytest
import zxingcpp

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))


def etiqueta_img(texto, formato="Code128", largura=1280, altura=720, x=380, y=240):
    """Quadro cinza-claro com uma etiqueta branca e o código no meio (simula a câmera)."""
    fmt = getattr(zxingcpp.BarcodeFormat, formato)
    cod = np.array(zxingcpp.create_barcode(texto, fmt).to_image(scale=4, add_quiet_zones=True))
    if cod.ndim == 2:
        cod = np.stack([cod] * 3, axis=-1)
    q = np.full((altura, largura, 3), 150, np.uint8)
    h, w = cod.shape[:2]
    q[y:y + h, x:x + w] = cod[:, :, :3]
    return q


@pytest.fixture
def cfg(tmp_path):
    from comum import carregar_config
    c = carregar_config(os.path.join(str(tmp_path), "nao-existe.json"))
    c["pasta_videos"] = str(tmp_path / "videos")
    c["pasta_logs"] = str(tmp_path / "logs")
    os.makedirs(c["pasta_videos"])
    os.makedirs(c["pasta_logs"])
    c["janela"] = False
    c["som"] = False
    c["nuvem"] = "youtube"      # testes da v1: YouTube desligado = simulado
    return c


@pytest.fixture
def log(cfg):
    import logging
    l = logging.getLogger("teste-bancada")
    l.setLevel(logging.INFO)
    return l
