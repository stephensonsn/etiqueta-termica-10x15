"""Kit de prova (07/12/2026): uma imagem JPG de até 5 MB, para anexar na reclamação do Mercado Livre
(que só aceita JPG, PNG ou PDF de até 5 MB), com 4 quadros do vídeo e os dados do pedido.

Quadros: etiqueta lida (início), mãos vazias, produtos (meio da embalagem) e caixa fechada à direita.
Embaixo: pedido, rastreio, data e hora de cada quadro, itens, quem embalou, link do vídeo e SHA-256 do arquivo.
"""
import io
import subprocess
from datetime import datetime

from PIL import Image, ImageDraw

from gravador import fonte, ffmpeg_exe
from leitor import texto_embalagem

LIMITE = 5 * 1024 * 1024


def quadro_em(arquivo, segundo, largura=960):
    """Um quadro do vídeo no segundo pedido (ffmpeg, sem abrir o vídeo inteiro)."""
    r = subprocess.run([ffmpeg_exe(), "-hide_banner", "-loglevel", "error", "-ss", f"{max(segundo, 0):.2f}", "-i", arquivo,
                        "-frames:v", "1", "-vf", f"scale={largura}:-2", "-f", "image2pipe", "-vcodec", "png", "-"],
                       capture_output=True, timeout=60)
    if r.returncode != 0 or not r.stdout:
        return None
    return Image.open(io.BytesIO(r.stdout)).convert("RGB")


def momentos(item):
    """(segundo, legenda) dos 4 quadros, pelas marcas do vídeo; sem marca, por proporção da duração."""
    dur = max(float(item.get("duracao") or 0), 1.0)
    marcas = {t: s for s, t in item.get("marcas", [])}
    maos = marcas.get("Mãos vazias", dur * 0.2)
    caixa = marcas.get("Caixa à direita", dur * 0.85)
    meio = (maos + caixa) / 2 if caixa > maos else dur * 0.5
    return [(min(1.0, dur * 0.1), "1. Etiqueta lida"), (maos, "2. Mãos vazias"),
            (meio, "3. Produtos sendo embalados"), (min(caixa + 0.5, dur - 0.2), "4. Caixa fechada à direita")]


def montar(item, quadros, link=""):
    """Junta os 4 quadros em grade 2x2 com legenda e o bloco de dados embaixo."""
    w, h = 960, 540
    margem, legenda = 24, 40
    itens = item.get("itens") or []
    linhas = [
        f"Pedido: {item.get('pedido') or '-'}     Canal: {item.get('canal', '')}{' ' + item['modalidade'] if item.get('modalidade') else ''}     Rastreio: {item.get('rastreio', '')}",
        f"Gravado em {datetime.fromtimestamp(item['inicio']).strftime('%d/%m/%Y %H:%M:%S')}, duração {int(item.get('duracao', 0))} s"
        + (f", embalado por {item['operador']}" if item.get("operador") else ""),
        *([f"Embalagem: {texto_embalagem(item['embalagem'])}"] if item.get("embalagem") else []),
        "Itens: " + ("; ".join(f"{i.get('quantidade', 1)} x {i.get('titulo', '')}{' (' + i['variacao'] + ')' if i.get('variacao') else ''}"
                               for i in itens) or "-"),
        f"Vídeo completo: {link or 'peça o link na bancada (Copiar link)'}",
        f"SHA-256 do vídeo original: {item.get('sha256', '')}",
    ]
    alt_texto = 40 * len(linhas) + 70
    largura = margem * 3 + w * 2
    altura = margem * 3 + (h + legenda) * 2 + alt_texto
    img = Image.new("RGB", (largura, altura), (255, 255, 255))
    d = ImageDraw.Draw(img)
    d.text((margem, 16), f"Prova de embalagem - final {item.get('final', '')}", font=fonte(36), fill=(20, 20, 20))
    topo = 70
    for n, (q, (seg, rotulo)) in enumerate(quadros):
        x = margem + (n % 2) * (w + margem)
        y = topo + (n // 2) * (h + legenda + margem)
        if q is not None:
            img.paste(q.resize((w, h)), (x, y))
        else:
            d.rectangle((x, y, x + w, y + h), fill=(230, 230, 230))
        hora = datetime.fromtimestamp(item["inicio"] + seg).strftime("%H:%M:%S")
        d.text((x, y + h + 6), f"{rotulo}   ({hora}, {int(seg) // 60}:{int(seg) % 60:02d} do vídeo)", font=fonte(24), fill=(20, 20, 20))
    y = topo + 2 * (h + legenda + margem)
    for t in linhas:
        while t and d.textlength(t, font=fonte(24)) > largura - 2 * margem:
            t = t[:-1]
        d.text((margem, y), t, font=fonte(24), fill=(40, 40, 40))
        y += 40
    return img


def gerar(item, link=""):
    """Bytes do JPG, sempre abaixo de 5 MB (baixa a qualidade até caber)."""
    quadros = [(quadro_em(item["arquivo"], s), (s, r)) for s, r in momentos(item)]
    img = montar(item, quadros, link)
    for qualidade in (88, 80, 70, 60, 50, 40):
        buf = io.BytesIO()
        img.save(buf, "JPEG", quality=qualidade, optimize=True)
        if buf.tell() <= LIMITE:
            return buf.getvalue()
        img = img.resize((int(img.width * 0.85), int(img.height * 0.85)))
    raise RuntimeError("não consegui deixar a prova abaixo de 5 MB")

