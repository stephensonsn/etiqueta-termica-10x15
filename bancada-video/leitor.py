"""Lê a etiqueta pela webcam e diz se o código é de envio (Mercado Livre ou TikTok).

Só Code128 e QR contam. O EAN da caixa do produto nunca dispara uma gravação nova.
O QR do Mercado Livre traz um JSON ({"id":"48700088166",...}); o id é o número do envio.
"""
import json
import re

import zxingcpp

FORMATOS = [zxingcpp.BarcodeFormat.Code128, zxingcpp.BarcodeFormat.QRCode]


def ler_codigos(imagem):
    """Lista de (formato, texto) achados na imagem (numpy BGR ou cinza)."""
    try:
        achados = zxingcpp.read_barcodes(imagem, formats=FORMATOS, try_rotate=True, try_downscale=True)
    except Exception:
        return []
    return [(str(b.format).split(".")[-1], b.text) for b in achados if b.text]


def _candidatos(texto):
    texto = texto.strip()
    yield texto
    if texto.startswith("{"):
        try:
            d = json.loads(texto)
            for chave in ("id", "shipment_id", "tracking"):
                if d.get(chave):
                    yield str(d[chave]).strip()
        except ValueError:
            pass


def classificar(texto, regras, digitos_final=5):
    """Devolve {canal, rastreio, final} ou None se o código não parece etiqueta de envio."""
    for cand in _candidatos(texto):
        for r in regras:
            if re.fullmatch(r["padrao"], cand):
                return {"canal": r["canal"], "rastreio": cand, "final": cand[-digitos_final:]}
    return None


def etiquetas_na_imagem(imagem, regras, digitos_final=5):
    """Etiquetas de envio válidas na imagem, sem repetir."""
    vistos, saida = set(), []
    for _fmt, texto in ler_codigos(imagem):
        info = classificar(texto, regras, digitos_final)
        if info and info["rastreio"] not in vistos:
            vistos.add(info["rastreio"])
            saida.append(info)
    return saida
