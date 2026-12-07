"""Visão sem modelos: rastreador, contagem com o pedido, produto errado, desliga sozinha e coleta de recortes."""
import logging

import numpy as np

import visao
from visao import Conferencia, Rastreador, Trilha, Visao, decodificar_yolox, iou

LOG = logging.getLogger("t")
CFG = {"largura": 960, "altura": 540}
ITENS = [{"sku": "COPO-AZ", "titulo": "Copo", "variacao": "Azul", "quantidade": 2},
         {"sku": "TAMPA", "titulo": "Tampa", "quantidade": 1}]


def test_iou_e_rastreador_segue_o_mesmo_produto():
    assert iou((0, 0, 10, 10), (0, 0, 10, 10)) > 0.99 and iou((0, 0, 10, 10), (20, 20, 30, 30)) == 0
    r = Rastreador(sumir=1.0)
    a, _ = r.atualizar([(100, 100, 200, 200), (600, 100, 700, 200)], 0.0)
    b, _ = r.atualizar([(110, 105, 210, 205), (605, 100, 705, 200)], 0.25)
    assert [t.id for t in a] == [t.id for t in b], "mesmo produto, mesma trilha"
    _, fim = r.atualizar([(110, 105, 210, 205)], 1.5)
    assert len(fim) == 1 and fim[0].caixa[0] == 605, "o que sumiu por mais de 1 s encerra"


def _trilha(caixa, votos, vezes=5):
    t = Trilha(1, caixa, 0)
    t.vezes = vezes
    for _ in range(vezes):
        t.votar(votos)
    t.vezes = vezes
    return t


def test_conta_o_que_some_no_meio_e_compara_com_o_pedido():
    c = Conferencia(ITENS, 960)
    meio, esquerda = (400, 200, 520, 320), (20, 200, 140, 320)
    c.encerrar(_trilha(meio, {"COPO-AZ": 0.8, "TAMPA": 0.3}))
    c.encerrar(_trilha(esquerda, {"COPO-AZ": 0.8}))          # voltou para a área separada: não conta
    c.encerrar(_trilha(meio, {"TAMPA": 0.9}, vezes=2))       # visto poucas vezes: não conta
    assert c.parcial()[0] == {"sku": "COPO-AZ", "titulo": "Copo Azul", "esperados": 2, "vistos": 1}
    assert c.resultado() == ["não vi 1 Copo Azul", "não vi 1 Tampa"], "aviso diz 'não vi', nunca 'faltou'"
    c.encerrar(_trilha(meio, {"COPO-AZ": 0.8}))
    c.encerrar(_trilha(meio, {"TAMPA": 0.7}))
    assert c.resultado() == [], "bateu"


def test_produto_de_fora_do_pedido_e_nao_reconhecido():
    c = Conferencia(ITENS, 960)
    t = _trilha((400, 200, 520, 320), {"COPO-AZ": 0.6, "POTE-VD": 0.8})
    assert c.rotulo(t) == ("POTE-VD", False)
    assert c.rotulo(_trilha((0, 0, 1, 1), {"COPO-AZ": 0.4})) == (None, None), "abaixo do limiar: não reconhecido"
    assert c.rotulo(_trilha((0, 0, 1, 1), {"COPO-AZ": 0.7, "POTE-VD": 0.72})) == ("COPO-AZ", True), "empate perto: fica no pedido"
    c.encerrar(t)
    assert "produto de fora do pedido: Pote verde" in c.resultado({"POTE-VD": "Pote verde"})


def test_decodificacao_yolox_em_grade():
    lado = 32
    n = (lado // 8) ** 2 + (lado // 16) ** 2 + (lado // 32) ** 2
    s = np.zeros((n, 7), dtype=np.float32)
    s[5, :4] = (0.5, 0.5, 0.0, 0.0)                          # célula (1,1) da grade de passo 8
    d = decodificar_yolox(s, lado)
    assert tuple(d[5, :4]) == (12.0, 12.0, 8.0, 8.0)


def test_sem_modelo_fica_desligada(tmp_path):
    v = Visao({**CFG, "visao": {"detector": str(tmp_path / "nao-existe.onnx")}}, LOG, em_fio=False)
    assert v.ligada is False and v.caixas() == [] and v.parcial() == []
    v.enviar(np.zeros((10, 10, 3), np.uint8))
    v.novo_pedido({"itens": ITENS})
    assert v.fechar() == [], "desligada não confere nada"


class DetectorFalso:
    def __init__(self, quadros):
        self.quadros, self.i = quadros, 0

    def detectar(self, quadro):
        d = self.quadros[min(self.i, len(self.quadros) - 1)]
        self.i += 1
        return d


class IdentFalso:
    def comparar(self, recorte):
        return {"COPO-AZ": 0.8, "TAMPA": 0.2}


def test_visao_ponta_a_ponta_com_falsos(tmp_path):
    produto = {"caixa": (430, 200, 530, 300), "classe": "produto", "nota": 0.9}
    caixa = {"caixa": (380, 150, 600, 400), "classe": "embalagem", "nota": 0.9}
    det = DetectorFalso([[produto, caixa]] * 4 + [[caixa]] * 3)
    cfg = {**CFG, "visao": {"pasta_recortes": str(tmp_path / "rec"), "avisar_contagem": True}}
    v = Visao(cfg, LOG, detector=det, identificador=IdentFalso(), em_fio=False)
    assert v.ligada
    v.novo_pedido({"itens": [ITENS[0]]})
    quadro = np.full((540, 960, 3), 200, np.uint8)
    for k in range(7):
        caixas = v.processar(quadro, k * 0.25)
    assert any(t == "Embalagem" for _, t, _ in caixas)
    v.processar(quadro, 3.0)                                  # produto sumiu dentro da embalagem
    assert v.parcial()[0]["vistos"] == 1
    desenho = v.caixas()
    assert desenho and len(desenho[0][0]) == 4
    avisos = v.fechar()
    assert avisos == ["não vi 1 Copo Azul"] and v.avisa(avisos)
    assert len(list((tmp_path / "rec" / "COPO-AZ").iterdir())) >= 1, "pedido de um SKU guarda recorte"


def test_aviso_desligado_por_padrao():
    v = Visao(CFG, LOG, detector=DetectorFalso([[]]), em_fio=False)
    assert not v.avisa(["não vi 1 Copo"]) and not v.avisa(["produto de fora do pedido: X"])
    assert visao.CLASSES == ("produto", "embalagem")
