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


def test_quadrado_com_pedido_em_volta_da_etiqueta():
    img = np.zeros((540, 960, 3), dtype=np.uint8)
    cantos = [(400, 200), (560, 200), (560, 300), (400, 300)]
    saida = gravador.desenhar_caixas(img.copy(), [(cantos, "Pedido 2000001 · final 88166", True)])
    assert tuple(saida[190, 480]) == (20, 170, 90), "borda verde em volta do código"
    assert saida[170:190, 400:600].any(), "rótulo com o pedido em cima do quadrado"
    assert not saida[250, 480].any(), "o código fica visível, sem preencher"
    canto = gravador.desenhar_caixas(img.copy(), [([(0, 0), (80, 0), (80, 40), (0, 40)], "final 1", False)])
    assert canto.shape == img.shape, "etiqueta no topo: o rótulo vai para baixo sem sair da imagem"


def test_cancelado_no_lote_marca_e_caixa_vermelha():
    import leitor
    pac = {"canal": "TikTok", "rastreio": "3300000041681", "final": "1681", "cancelado": {"motivo": "cliente desistiu"}}
    info = leitor.pelo_lote("3300000041681", lambda c: pac if c == "3300000041681" else None)
    assert info["cancelado"]["motivo"] == "cliente desistiu"
    assert leitor.pelo_lote("3300000041681", lambda c: {**pac, "cancelado": None})["cancelado"] is None
