"""Lê a etiqueta pela webcam e diz se o código é de envio (lote do dia do Mac, ou padrão de Mercado Livre, TikTok e Correios).

Só Code128 e QR contam. O EAN da caixa do produto nunca dispara uma gravação nova.
O QR do Mercado Livre traz um JSON ({"id":"48700088166",...}); o id é o número do envio.
"""
import json
import re

import zxingcpp

FORMATOS = [zxingcpp.BarcodeFormat.Code128, zxingcpp.BarcodeFormat.QRCode]


def _ler(imagem):
    try:
        return zxingcpp.read_barcodes(imagem, formats=FORMATOS, try_rotate=True, try_downscale=True)
    except Exception:
        return []


def _cantos(b):
    p = b.position
    return [(int(c.x), int(c.y)) for c in (p.top_left, p.top_right, p.bottom_right, p.bottom_left)]


def ler_codigos(imagem):
    """Lista de (formato, texto) achados na imagem (numpy BGR ou cinza)."""
    return [(str(b.format).split(".")[-1], b.text) for b in _ler(imagem) if b.text]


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


def texto_embalagem(e):
    """'Envelope M · 0,45 kg' / 'Caixa 30x20x15 cm · 2 volumes' / 'Sem medida' (para tela, vídeo e prova)."""
    if not e:
        return ""
    if e.get("falta"):
        return "Embalagem: sem medida cadastrada"
    partes = [e.get("nome") or ""]
    if e.get("medidas"):
        partes[0] += " " + "x".join(f"{m:g}" for m in e["medidas"]) + " cm"
    if e.get("peso"):
        partes.append(f"{e['peso']:.2f} kg".replace(".", ","))
    if (e.get("volumes") or 1) > 1:
        partes.append(f"{e['volumes']} volumes")
    return " · ".join(p for p in partes if p)


def pelo_lote(texto, procurar):
    """Procura o código no lote do dia vindo do Mac (código do envio, rastreio, pedido ou pacote)."""
    for cand in _candidatos(texto):
        p = procurar(cand) if procurar else None
        if p:
            canal = p.get("canal", "")
            return {"canal": canal, "rastreio": p.get("rastreio") or p.get("codigo") or cand, "final": p.get("final") or cand[-5:],
                    "pedido": p.get("pedido", ""), "pacote": p.get("pacote", ""), "group": p.get("group", ""),
                    "comprador": p.get("comprador") or p.get("recebe", ""), "itens": p.get("itens", []), "no_lote": True,
                    "embalagem": p.get("embalagem"), "modalidade": p.get("modalidade", ""),
                    "cancelado": p.get("cancelado")}
    return None


def identificar(texto, regras, digitos_final=5, procurar=None):
    """Primeiro o lote do dia; se não estiver lá, os padrões de etiqueta (grava, mas avisa: fora do lote)."""
    info = pelo_lote(texto, procurar)
    if info:
        return info
    info = classificar(texto, regras, digitos_final)
    if info and procurar:
        info["no_lote"] = False
    return info


def etiquetas_na_imagem(imagem, regras, digitos_final=5, procurar=None):
    """Etiquetas de envio válidas na imagem, sem repetir."""
    vistos, saida = set(), []
    for b in _ler(imagem):
        if not b.text:
            continue
        info = identificar(b.text, regras, digitos_final, procurar)
        if info and info["rastreio"] not in vistos:
            vistos.add(info["rastreio"])
            # cantos do código na imagem: a bancada desenha o quadrado com o pedido em volta dele
            saida.append({**info, "cantos": _cantos(b), "tamanho": (imagem.shape[1], imagem.shape[0])})
    return saida
