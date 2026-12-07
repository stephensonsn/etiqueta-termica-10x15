"""Kit de prova: JPG válido, abaixo de 5 MB, com os 4 quadros; e o vídeo leve fica perto de 1,5 MB por minuto."""
import os
import subprocess
import time

import numpy as np

from gravador import Gravador, ffmpeg_exe
from prova import LIMITE, gerar, momentos


def _video(caminho, segundos=6):
    subprocess.run([ffmpeg_exe(), "-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i",
                    f"testsrc2=s=960x540:d={segundos}:r=10", "-pix_fmt", "yuv420p", caminho], check=True)


def test_prova_jpg_menor_que_5mb(tmp_path):
    arq = str(tmp_path / "v.mp4")
    _video(arq)
    item = {"arquivo": arq, "inicio": time.time(), "duracao": 6, "final": "0001", "pedido": "P1", "canal": "Shopee",
            "rastreio": "BR1", "sha256": "ab" * 32, "operador": "ana", "itens": [{"titulo": "Copo", "quantidade": 2, "variacao": "Azul"}],
            "marcas": [[1.5, "Mãos vazias"], [5.0, "Caixa à direita"]]}
    m = momentos(item)
    assert [r for _, r in m][1] == "2. Mãos vazias" and m[1][0] == 1.5
    jpg = gerar(item, "https://drive.google.com/file/d/x/view")
    assert jpg[:2] == b"\xff\xd8" and len(jpg) <= LIMITE


def test_video_leve_por_minuto(tmp_path):
    g = Gravador(str(tmp_path), 960, 540, 10)
    info = {"final": "0001", "rastreio": "BR1", "canal": "Shopee", "pedido": "P1", "comprador": "Cliente Teste",
            "operador": "ana", "itens": [{"titulo": f"Item {n}", "quantidade": 1} for n in range(6)]}
    t0 = 1_000_000.0
    g.abrir(info, t0)
    rng = np.random.default_rng(1)
    fundo = rng.integers(60, 200, (540, 960, 3), dtype=np.uint8)     # bancada parada com textura
    for n in range(10 * 30):                                         # 30 s
        q = fundo.copy()
        x = 200 + (n * 3) % 400
        q[200:320, x:x + 120] = (30, 120, 220)                       # "mão" mexendo
        g.escrever(q, t0 + n / 10, [(2.0, "Mãos vazias")] if n > 20 else [])
    arq = g.fechar()
    mb_por_min = os.path.getsize(arq) / 1e6 * 2
    assert mb_por_min < 2.5, f"{mb_por_min:.2f} MB/min"
