"""Tamanho do pacote (embalagem da separação) na tela, no vídeo e na prova."""
import numpy as np

import gravador
import leitor


def test_texto_embalagem():
    assert leitor.texto_embalagem(None) == ""
    assert leitor.texto_embalagem({"falta": True}) == "Embalagem: sem medida cadastrada"
    assert leitor.texto_embalagem({"nome": "Envelope M", "peso": 0.45, "volumes": 1}) == "Envelope M · 0,45 kg"
    assert leitor.texto_embalagem({"nome": "Caixa", "medidas": [30, 20, 15], "peso": 1.2, "volumes": 2}) == "Caixa 30x20x15 cm · 1,20 kg · 2 volumes"


def test_lote_leva_embalagem_e_modalidade():
    pac = {"group": "g", "canal": "Mercado Livre", "final": "1234", "rastreio": "4600000001234", "codigo": "4600000001234",
           "itens": [], "embalagem": {"nome": "Envelope P", "peso": 0.2, "volumes": 1}, "modalidade": "Flex"}
    info = leitor.pelo_lote("4600000001234", lambda t: pac if t == "4600000001234" else None)
    assert info["embalagem"]["nome"] == "Envelope P" and info["modalidade"] == "Flex"


def test_tarja_com_embalagem_nao_quebra():
    img = np.zeros((540, 960, 3), dtype=np.uint8)
    info = {"final": "1234", "pedido": "200001", "canal": "Mercado Livre", "modalidade": "Flex", "rastreio": "x",
            "comprador": "Fulano", "embalagem": {"nome": "Caixa", "medidas": [30, 20, 15], "peso": 1.2, "volumes": 2}}
    import time
    tarja = gravador.desenhar_tarja(960, info, time.time(), time.time(), [], "ana")
    saida = gravador.aplicar_tarja(img.copy(), tarja)
    assert saida.shape == img.shape and saida.any()
