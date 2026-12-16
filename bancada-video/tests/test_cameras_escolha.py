"""Escolha da câmera pela página (16/12/2026). Saídas do ffmpeg inventadas."""
import json
import os

import numpy as np
import pytest

from cameras import Previas, ler_avfoundation, ler_dshow, listar_detalhes, nomes_das_cameras
from comum import carregar_config, gravar_no_config

DSHOW_NOVO = '''[dshow @ 000001] "Webcam Integrada" (video)
[dshow @ 000001]   Alternative name "@device_pnp_\\\\?\\usb#vid_0001"
[dshow @ 000001] "Câmera USB Bancada" (video)
[dshow @ 000001]   Alternative name "@device_pnp_\\\\?\\usb#vid_0002"
[dshow @ 000001] "Microfone (Áudio de Alta Definição)" (audio)
dummy: Immediate exit requested'''

DSHOW_ANTIGO = '''[dshow @ 0001] DirectShow video devices (some may be both video and audio devices)
[dshow @ 0001]  "Webcam Integrada"
[dshow @ 0001]     Alternative name "@device_pnp_x"
[dshow @ 0001]  "Câmera USB Bancada"
[dshow @ 0001] DirectShow audio devices
[dshow @ 0001]  "Microfone"'''

AVF = '''[AVFoundation indev @ 0x1] AVFoundation video devices:
[AVFoundation indev @ 0x1] [0] Câmera FaceTime HD
[AVFoundation indev @ 0x1] [1] Webcam USB
[AVFoundation indev @ 0x1] [2] Capture screen 0
[AVFoundation indev @ 0x1] AVFoundation audio devices:
[AVFoundation indev @ 0x1] [0] Microfone do MacBook'''


def test_le_dshow_nos_dois_formatos():
    assert ler_dshow(DSHOW_NOVO) == ["Webcam Integrada", "Câmera USB Bancada"]
    assert ler_dshow(DSHOW_ANTIGO) == ["Webcam Integrada", "Câmera USB Bancada"]
    assert ler_dshow("") == []


def test_le_avfoundation_sem_tela_e_sem_audio():
    assert ler_avfoundation(AVF) == ["Câmera FaceTime HD", "Webcam USB"]


def test_nomes_por_sistema_e_falha_vira_lista_vazia():
    assert nomes_das_cameras(executar=lambda a: DSHOW_NOVO, sistema="Windows")[1] == "Câmera USB Bancada"
    def quebra(a):
        raise OSError("sem ffmpeg")
    assert nomes_das_cameras(executar=quebra, sistema="Windows") == []
    assert nomes_das_cameras(executar=lambda a: "", sistema="Linux") == []


def test_detalhes_junta_nome_e_quem_abre():
    d = listar_detalhes(abre=[1, 2], nomes=["Integrada", "USB"])
    assert [(x["indice"], x["nome"], x["abre"]) for x in d] == [(0, "Integrada", False), (1, "USB", True), (2, "Câmera 3", True)]


def test_config_com_bom_abre_e_grava_sem_bom(tmp_path):
    arq = tmp_path / "config.json"
    arq.write_bytes("﻿".encode("utf-8") + json.dumps({"cameras": [0], "loja": "Teste"}).encode("utf-8"))
    cfg = carregar_config(str(arq))
    assert cfg["cameras"] == [0] and cfg["_arquivo"] == str(arq)
    gravar_no_config(str(arq), "cameras", [1, 0])
    bruto = arq.read_bytes()
    assert not bruto.startswith(b"\xef\xbb\xbf")
    assert json.loads(bruto) == {"cameras": [1, 0], "loja": "Teste"}


class CamFalsa:
    def __init__(self, fonte, ok=True):
        self.fonte, self.ok, self.fechada = fonte, ok, False
    def ler(self):
        return np.full((360, 640, 3), 80, np.uint8) if self.ok and not self.fechada else None
    def fechar(self):
        self.fechada = True


@pytest.fixture
def bancada(cfg, log, tmp_path):
    from bancada import Bancada
    arq = tmp_path / "config.json"
    arq.write_text(json.dumps({"cameras": [0]}), encoding="utf-8")
    cfg["_arquivo"] = str(arq)
    b = Bancada(cfg, log, [CamFalsa(0)])
    b.abrir_camera = lambda i: CamFalsa(i, ok=i != 9)
    b.previas = Previas(abrir=b.abrir_camera)
    return b


def test_troca_reaproveita_grava_config_e_fecha_a_antiga(bancada):
    antiga = bancada.fontes[0]
    assert bancada.trocar_cameras(1, 0) == [1, 0]
    assert [f.fonte for f in bancada.fontes] == [1, 0] and bancada.fontes[1] is antiga
    assert json.loads(open(bancada.cfg["_arquivo"], encoding="utf-8").read())["cameras"] == [1, 0]
    bancada.trocar_cameras(2)
    assert antiga.fechada and [f.fonte for f in bancada.fontes] == [2]


def test_troca_que_falha_volta_para_a_anterior(bancada):
    with pytest.raises(ValueError, match="não abriu"):
        bancada.trocar_cameras(9)
    assert [f.fonte for f in bancada.fontes] == [0] and not bancada.fontes[0].fechada
    assert json.loads(open(bancada.cfg["_arquivo"], encoding="utf-8").read())["cameras"] == [0]


def test_troca_recusa_gravando_e_escolha_invalida(bancada):
    with pytest.raises(ValueError):
        bancada.trocar_cameras(1, 1)
    with pytest.raises(ValueError):
        bancada.trocar_cameras(None)
    bancada.maquina.atual = object()
    with pytest.raises(ValueError, match="termine o pacote"):
        bancada.trocar_cameras(1)


def test_previa_usa_a_camera_em_uso_e_fecha_a_livre_parada():
    t = [0.0]
    abertas = []
    def abrir(i):
        c = CamFalsa(i); abertas.append(c); return c
    p = Previas(abrir=abrir, relogio=lambda: t[0], ocioso=5)
    em_uso = {0: CamFalsa(0)}
    assert p.quadro(0, em_uso) is not None and not abertas
    assert p.quadro(1, em_uso) is not None and len(abertas) == 1
    p.quadro(2, em_uso)                       # uma por vez: a 1 fecha
    assert abertas[0].fechada and len(abertas) == 2
    t[0] = 10
    p.vigiar()
    assert abertas[1].fechada and p.atual is None


def test_rotas_da_pagina(bancada, log):
    import urllib.request
    from pagina import iniciar_pagina
    bancada.lista_cameras = lambda: [{"indice": 0, "nome": "Integrada", "abre": True, "papel": "cima"}]
    srv = iniciar_pagina(bancada, 0, log)
    porta = srv.server_address[1]
    try:
        base = f"http://127.0.0.1:{porta}"
        r = json.loads(urllib.request.urlopen(base + "/api/cameras").read())
        assert r["cameras"][0]["nome"] == "Integrada" and r["gravando"] is False
        assert urllib.request.urlopen(base + "/camera/0.jpg").read()[:2] == b"\xff\xd8"
        req = urllib.request.Request(base + "/api/cameras", data=json.dumps({"principal": 1, "lado": ""}).encode(),
                                     headers={"Content-Type": "application/json"}, method="POST")
        assert json.loads(urllib.request.urlopen(req).read())["cameras"] == [1]
        ruim = urllib.request.Request(base + "/api/cameras", data=json.dumps({"principal": 1, "lado": 1}).encode(),
                                      headers={"Content-Type": "application/json"}, method="POST")
        with pytest.raises(urllib.error.HTTPError) as e:
            urllib.request.urlopen(ruim)
        assert e.value.code == 400
        fora = urllib.request.Request(base + "/api/cameras", headers={"Origin": "http://exemplo.test"})
        with pytest.raises(urllib.error.HTTPError) as e:
            urllib.request.urlopen(fora)
        assert e.value.code == 403
    finally:
        srv.shutdown()


def test_pedido_de_fechar_do_instalador(bancada, tmp_path, monkeypatch):
    """O instalar.ps1 (Windows não tem SIGTERM) deixa parar.sinal; a bancada salva e sai do laço."""
    import threading
    import bancada as mod
    monkeypatch.setattr(mod, "PASTA_BANCADA", str(tmp_path))
    fio = threading.Thread(target=bancada.rodar, daemon=True)
    fio.start()
    (tmp_path / "parar.sinal").write_text("agora")
    fio.join(timeout=10)
    assert not fio.is_alive()


def test_segunda_copia_nao_abre(tmp_path, capsys):
    import socket
    import bancada as mod
    s = socket.socket(); s.bind(("127.0.0.1", 0)); s.listen(1)
    porta = s.getsockname()[1]
    cfg = tmp_path / "config.json"
    cfg.write_text(json.dumps({"pagina_porta": porta, "pasta_videos": str(tmp_path / "v"), "pasta_logs": str(tmp_path / "l")}), encoding="utf-8")
    try:
        assert mod.main(["--config", str(cfg), "--sem-janela"]) == 0
    finally:
        s.close()
    assert "já está aberta" in capsys.readouterr().out
