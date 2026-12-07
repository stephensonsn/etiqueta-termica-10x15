import json

import leitor
from comum import PADRAO
from conftest import etiqueta_img

REGRAS = PADRAO["etiquetas"]


def test_classifica_ml_tiktok_e_rejeita_outros():
    assert leitor.classificar("48700088166", REGRAS) == {"canal": "Mercado Livre", "rastreio": "48700088166", "final": "88166"}
    assert leitor.classificar("3300000082641", REGRAS)["canal"] == "TikTok"
    assert leitor.classificar("3300000082641", REGRAS)["final"] == "82641"
    assert leitor.classificar("7891234567895", REGRAS) is None     # EAN de produto
    assert leitor.classificar("123", REGRAS) is None
    assert leitor.classificar("abc48700088166", REGRAS) is None


def test_qr_do_mercado_livre_com_json():
    qr = json.dumps({"id": "48700053045", "t": "lm"})
    assert leitor.classificar(qr, REGRAS)["rastreio"] == "48700053045"


def test_le_code128_e_qr_da_imagem():
    q = etiqueta_img("3300000082641")
    assert [e["rastreio"] for e in leitor.etiquetas_na_imagem(q, REGRAS)] == ["3300000082641"]
    q = etiqueta_img(json.dumps({"id": "48700053045", "t": "lm"}), "QRCode")
    assert [e["final"] for e in leitor.etiquetas_na_imagem(q, REGRAS)] == ["53045"]


def test_ean_da_caixa_do_produto_nao_dispara():
    q = etiqueta_img("7891234567895", "EAN13")
    assert leitor.etiquetas_na_imagem(q, REGRAS) == []
