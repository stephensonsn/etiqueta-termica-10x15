import numpy as np

from cena import Cena, mao_aberta, ocupacao_zonas


def mao(esticada):
    """21 marcos de uma mão em pé: pulso embaixo; dedos esticados têm a ponta longe do pulso."""
    p = [(0.5, 0.9)] + [(0.5, 0.8)] * 4
    for i, x in enumerate((0.42, 0.48, 0.54, 0.6)):
        y_ponta = 0.4 if esticada else 0.72
        p += [(x, 0.7), (x, 0.6), (x, 0.66 if not esticada else 0.5), (x, y_ponta)]
    return p


def test_mao_aberta_e_fechada():
    assert mao_aberta(mao(True))
    assert not mao_aberta(mao(False))


def test_zonas():
    m = np.zeros((90, 300), np.uint8)
    m[:, 220:] = 255
    e, c, d = ocupacao_zonas(m)
    assert e == 0 and c == 0 and d > 0.7


def test_movimento_na_direita_aparece_na_zona_direita():
    cena = Cena(modelo="/nao/existe.task")
    fundo = np.full((360, 640, 3), 120, np.uint8)
    for i in range(30):
        cena.analisar(fundo, i / 5)
    q = fundo.copy()
    q[100:300, 480:620] = 250                       # caixa chegou na direita
    obs = cena.analisar(q, 6.2)
    assert obs.zonas[2] > 0.06 and obs.zonas[0] < 0.01 and obs.maos == 0


def test_modelo_de_maos_carrega_e_nao_ve_mao_em_imagem_vazia():
    cena = Cena()
    assert cena.maos is not None
    obs = cena.analisar(np.full((720, 1280, 3), 120, np.uint8), 1.0)
    assert obs.maos == 0
    cena.fechar()
