"""Ponta a ponta com câmera de mentira: etiqueta A, mesa vazia, etiqueta B, fim. Gera 2 vídeos de verdade."""
import json
import os
import subprocess
import urllib.request

import numpy as np

from bancada import Bancada
from gravador import ffmpeg_exe
from maquina import Observacao
from conftest import etiqueta_img


class Relogio:
    def __init__(self):
        self.t = 1796612929.0

    def __call__(self):
        return self.t


class Roteiro:
    """Devolve o quadro do momento, conforme o relógio."""
    def __init__(self, relogio, trechos):
        self.r, self.ini, self.trechos = relogio, relogio.t, trechos
        self.ok, self.arquivo = True, False

    def ler(self):
        s = self.r.t - self.ini
        for ate, q in self.trechos:
            if s < ate:
                return q
        return None


class CenaFalsa:
    def __init__(self, relogio, ini):
        self.r, self.ini = relogio, ini

    def analisar(self, q, t):
        s = t - self.ini
        if 1 <= s < 1.5:
            return Observacao(maos=2, maos_abertas=2)
        return Observacao()


def duracao(arq):
    exe = ffmpeg_exe()
    r = subprocess.run([exe, "-i", arq], capture_output=True, text=True)
    linha = [l for l in r.stderr.splitlines() if "Duration" in l][0]
    h, m, s = linha.split("Duration:")[1].split(",")[0].strip().split(":")
    return int(h) * 3600 + int(m) * 60 + float(s)


def test_ponta_a_ponta(cfg, log, tmp_path):
    rel = Relogio()
    vazio = np.full((720, 1280, 3), 150, np.uint8)
    a = etiqueta_img("3300000082641")
    b = etiqueta_img(json.dumps({"id": "48700088166", "t": "lm"}), "QRCode")
    cam1 = Roteiro(rel, [(1, a), (4, vazio), (5, b), (8, vazio)])
    cam2 = Roteiro(rel, [(8, vazio)])
    bc = Bancada(cfg, log, [cam1, cam2], relogio=rel, cena=CenaFalsa(rel, rel.t))
    while bc.passo():
        rel.t += 1 / 24
    bc.encerrar()

    itens = sorted(bc.indice.todos(), key=lambda v: v["inicio"])
    assert [v["final"] for v in itens] == ["82641", "88166"]
    assert [v["motivo"] for v in itens] == ["proximo", "encerrado"]
    assert itens[0]["marcas"] and itens[0]["marcas"][0][1] == "Mãos vazias"
    for v in itens:
        assert os.path.exists(v["arquivo"]) and v["arquivo"].endswith(".mp4") and len(v["sha256"]) == 64
    # o relógio do vídeo bate com o real (taxa fixa)
    assert abs(duracao(itens[0]["arquivo"]) - itens[0]["duracao"]) < 0.5
    assert not [f for f in os.listdir(os.path.dirname(itens[0]["arquivo"])) if f.endswith(".part")]

    # envio simulado e página
    assert bc.envio.processar_fila() == 2
    from pagina import iniciar_pagina
    srv = iniciar_pagina(bc, 0, log)
    porta = srv.server_address[1]
    try:
        achado = json.load(urllib.request.urlopen(f"http://127.0.0.1:{porta}/api/busca?q=82641"))
        assert len(achado) == 1 and achado[0]["rastreio"] == "3300000082641" and achado[0]["local"]
        req = urllib.request.Request(f"http://127.0.0.1:{porta}/api/proteger", method="POST",
                                     data=json.dumps({"id": achado[0]["id"]}).encode(),
                                     headers={"Content-Type": "application/json"})
        assert json.load(urllib.request.urlopen(req))["protegido"] is True
        est = json.load(urllib.request.urlopen(f"http://127.0.0.1:{porta}/api/estado"))
        assert len(est["ultimos"]) == 2 and est["agora"]["gravando"] is False
        assert srv.server_address[0] == "127.0.0.1"
    finally:
        srv.shutdown()


def test_recupera_video_interrompido_sem_duplicar(cfg, log, tmp_path):
    from bancada import recuperar_parciais
    pasta = os.path.join(cfg["pasta_videos"], "2026-12-07")
    os.makedirs(pasta)
    parcial = os.path.join(pasta, "20261207-112003_82641_3300000082641.mp4.part")
    with open(parcial, "wb") as f:
        f.write(b"\0" * 4096)
    bc = Bancada(cfg, log, [], cena=CenaFalsa(Relogio(), 0))
    recuperar_parciais(bc)
    recuperar_parciais(bc)
    itens = bc.indice.todos()
    assert len(itens) == 1 and itens[0]["motivo"] == "recuperado" and itens[0]["canal"] == "TikTok"
    assert os.path.exists(parcial[:-5]) and not os.path.exists(parcial)
