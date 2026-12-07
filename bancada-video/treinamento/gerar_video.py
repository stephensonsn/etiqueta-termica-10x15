"""Gera o vídeo de treinamento da bancada (1920x1080, narrado em português pela voz Luciana do Mac).

Uso:  ../.venv/bin/python gerar_video.py
Saída: Treinamento-bancada-video.mp4 nesta pasta. Rodar de novo só refaz a cena cujo texto mudou.
"""
import hashlib
import json
import logging
import os
import subprocess
import sys

from PIL import Image, ImageDraw

AQUI = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(AQUI))
from gravador import ffmpeg_exe, fonte  # noqa: E402

TRAB = os.path.join(AQUI, "_trabalho")
SAIDA = os.path.join(AQUI, "Treinamento-bancada-video.mp4")
W, H = 1920, 1080
FUNDO, TEXTO, SUAVE = (244, 245, 247), (29, 33, 41), (95, 102, 115)
VERDE, LARANJA, VERMELHO, AZUL = (18, 128, 92), (178, 94, 9), (180, 35, 24), (31, 95, 191)
MESA, CAIXA, PRODUTO = (222, 205, 178), (176, 128, 74), (88, 140, 214)

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s", datefmt="%Y-%m-%d %H:%M:%S",
                    handlers=[logging.StreamHandler(), logging.FileHandler(os.path.join(AQUI, "gerar_video.log"), encoding="utf-8")])
log = logging.getLogger()

# ------------------------------------------------------------------ desenhos

BANC = (160, 250, 1760, 760)          # mesa vista de cima
ZONAS = [("ESQUERDA", "Separado"), ("MEIO", "Embalando"), ("DIREITA", "Pronto")]


def zona_x(i):
    x0, _, x1, _ = BANC
    larg = (x1 - x0) / 3
    return int(x0 + larg * i), int(x0 + larg * (i + 1))


def centro(i):
    a, b = zona_x(i)
    return (a + b) // 2, (BANC[1] + BANC[3]) // 2 + 20


def mesa(d, destaque=None):
    d.rounded_rectangle(BANC, 28, fill=MESA)
    for i, (nome, sub) in enumerate(ZONAS):
        a, b = zona_x(i)
        if destaque == i:
            d.rounded_rectangle((a + 8, BANC[1] + 8, b - 8, BANC[3] - 8), 22, outline=VERDE, width=8)
        if i:
            for y in range(BANC[1] + 20, BANC[3] - 20, 36):
                d.line((a, y, a, y + 18), fill=(150, 130, 100), width=4)
        tx = (a + b) // 2
        d.text((tx, BANC[1] + 40), nome, font=fonte(34), fill=TEXTO, anchor="mm")
        d.text((tx, BANC[1] + 80), sub, font=fonte(28), fill=SUAVE, anchor="mm")


def etiqueta(d, cx, cy, s=1.0, final="82641"):
    w, h = int(220 * s), int(150 * s)
    d.rectangle((cx - w // 2, cy - h // 2, cx + w // 2, cy + h // 2), fill="white", outline=TEXTO, width=3)
    x = cx - w // 2 + 16
    import random
    rnd = random.Random(7)
    while x < cx + w // 2 - 16:
        lw = rnd.choice((2, 3, 5))
        d.rectangle((x, cy - h // 2 + 14, x + lw, cy + int(20 * s)), fill=TEXTO)
        x += lw + rnd.choice((2, 4))
    d.text((cx, cy + int(46 * s)), final, font=fonte(int(30 * s)), fill=TEXTO, anchor="mm")


def mao(d, cx, cy, s=1.0, aberta=True, cor=(232, 190, 160), esquerda=False):
    pw, ph = int(110 * s), int(120 * s)
    d.rounded_rectangle((cx - pw // 2, cy, cx + pw // 2, cy + ph), int(40 * s), fill=cor, outline=(150, 110, 90), width=3)
    dedos = 4 if aberta else 0
    for k in range(dedos):
        fx = cx - pw // 2 + int(8 * s) + k * int(25 * s)
        d.rounded_rectangle((fx, cy - int(85 * s), fx + int(22 * s), cy + int(20 * s)), int(11 * s), fill=cor, outline=(150, 110, 90), width=3)
    if esquerda:
        caixa_pol = (cx - pw // 2 - int(40 * s), cy + int(20 * s), cx - pw // 2 + int(10 * s), cy + int(50 * s))
    else:
        caixa_pol = (cx + pw // 2 - int(10 * s), cy + int(20 * s), cx + pw // 2 + int(40 * s), cy + int(50 * s))
    d.rounded_rectangle(caixa_pol, int(15 * s), fill=cor, outline=(150, 110, 90), width=3)


def caixa(d, cx, cy, s=1.0, fechada=True):
    w, h = int(240 * s), int(170 * s)
    d.rectangle((cx - w // 2, cy - h // 2, cx + w // 2, cy + h // 2), fill=CAIXA, outline=(110, 75, 40), width=4)
    if fechada:
        d.rectangle((cx - int(18 * s), cy - h // 2, cx + int(18 * s), cy + h // 2), fill=(205, 170, 120))
    else:
        d.polygon([(cx - w // 2, cy - h // 2), (cx - w // 2 - 50 * s, cy - h // 2 - 60 * s), (cx - 10, cy - h // 2)], fill=(196, 150, 96))
        d.polygon([(cx + w // 2, cy - h // 2), (cx + w // 2 + 50 * s, cy - h // 2 - 60 * s), (cx + 10, cy - h // 2)], fill=(196, 150, 96))


def produto(d, cx, cy, s=1.0, n=None):
    d.rounded_rectangle((cx - int(55 * s), cy - int(75 * s), cx + int(55 * s), cy + int(75 * s)), int(18 * s), fill=PRODUTO, outline=(40, 80, 150), width=3)
    if n:
        d.ellipse((cx + int(30 * s), cy - int(100 * s), cx + int(90 * s), cy - int(40 * s)), fill=TEXTO)
        d.text((cx + int(60 * s), cy - int(70 * s)), str(n), font=fonte(int(34 * s)), fill="white", anchor="mm")


def camera(d, cx, cy, rotulo):
    d.rounded_rectangle((cx - 70, cy - 40, cx + 70, cy + 40), 14, fill=TEXTO)
    d.ellipse((cx - 26, cy - 26, cx + 26, cy + 26), fill=(70, 80, 95), outline="white", width=4)
    d.ellipse((cx + 40, cy - 30, cx + 54, cy - 16), fill=(230, 60, 60))
    d.text((cx, cy + 66), rotulo, font=fonte(28), fill=TEXTO, anchor="mm")


def tela(d, x, y, final="82641", texto="GRAVANDO"):
    d.rounded_rectangle((x, y, x + 520, y + 300), 18, fill=(20, 22, 26))
    d.text((x + 30, y + 30), "FINAL", font=fonte(30), fill="white")
    d.text((x + 30, y + 70), final, font=fonte(120), fill=(255, 214, 0))
    d.rounded_rectangle((x + 30, y + 220, x + 290, y + 270), 25, fill=(18, 128, 92))
    d.text((x + 160, y + 245), texto, font=fonte(28), fill="white", anchor="mm")


def proibido(d, cx, cy, r=70):
    d.ellipse((cx - r, cy - r, cx + r, cy + r), outline=VERMELHO, width=12)
    d.line((cx - r * 0.7, cy + r * 0.7, cx + r * 0.7, cy - r * 0.7), fill=VERMELHO, width=12)


def seta(d, x0, y, x1, cor=VERDE):
    d.line((x0, y, x1 - 30, y), fill=cor, width=12)
    d.polygon([(x1, y), (x1 - 40, y - 26), (x1 - 40, y + 26)], fill=cor)


# ------------------------------------------------------------------ cenas

def c_titulo(d):
    d.text((W // 2, 330), "Bancada com vídeo", font=fonte(110), fill=TEXTO, anchor="mm")
    d.text((W // 2, 450), "Como embalar cada pedido", font=fonte(56), fill=SUAVE, anchor="mm")
    etiqueta(d, W // 2 - 380, 690, 1.2)
    seta(d, W // 2 - 230, 690, W // 2 - 90)
    caixa(d, W // 2 + 60, 690, 1.1)
    seta(d, W // 2 + 220, 690, W // 2 + 360)
    camera(d, W // 2 + 480, 680, "vídeo salvo")


def c_zonas(d):
    mesa(d)
    produto(d, *(p := centro(0)), 0.9)
    produto(d, p[0] + 130, p[1] + 20, 0.8)
    caixa(d, *centro(1), 1.0, fechada=False)
    caixa(d, *centro(2), 0.9)
    seta(d, 560, 820, 1360)
    d.text((W // 2, 880), "Sempre da esquerda para a direita", font=fonte(38), fill=VERDE, anchor="mm")


def c_cameras(d):
    mesa(d)
    camera(d, W // 2, 150, "câmera de cima: vê a mesa toda")
    camera(d, 1640, 620, "câmera de lado")
    etiqueta(d, *centro(1), 0.9)
    proibido(d, 360, 880, 50)
    d.text((440, 880), "Não mude as câmeras de lugar nem cubra a lente", font=fonte(36), fill=VERMELHO, anchor="lm")


def c_etiqueta(d):
    camera(d, 330, 330, "câmera")
    etiqueta(d, 720, 520, 1.6)
    mao(d, 520, 540, 1.0, esquerda=True)
    seta(d, 960, 520, 1180)
    tela(d, 1240, 370)
    d.text((W // 2, 860), "Apitou e o final apareceu grande? Está gravando.", font=fonte(38), fill=VERDE, anchor="mm")


def c_maos(d):
    mesa(d, destaque=1)
    cx, cy = centro(1)
    mao(d, cx - 110, cy - 40, 1.3, esquerda=True)
    mao(d, cx + 110, cy - 40, 1.3)
    d.text((W // 2, 860), "Duas mãos abertas e vazias, por 1 segundo", font=fonte(38), fill=VERDE, anchor="mm")


def c_produto(d):
    mesa(d, destaque=1)
    cx, cy = centro(1)
    for k in range(3):
        produto(d, cx - 140 + k * 140, cy, 0.9, n=k + 1)
    d.text((W // 2, 860), "Mostre cada produto e a quantidade", font=fonte(38), fill=VERDE, anchor="mm")


def c_fechar(d):
    mesa(d, destaque=1)
    caixa(d, *centro(1), 1.2, fechada=True)
    proibido(d, 360, 880, 50)
    d.text((440, 880), "Nunca embale fora da mesa ou de costas para a câmera", font=fonte(36), fill=VERMELHO, anchor="lm")


def c_direita(d):
    mesa(d, destaque=2)
    caixa(d, *centro(2), 1.0)
    seta(d, centro(1)[0] - 80, centro(1)[1], centro(2)[0] - 150)
    etiqueta(d, centro(0)[0], centro(0)[1], 0.9, final="88166")
    d.text((W // 2, 840), "Próxima etiqueta: salva este vídeo e começa o outro", font=fonte(36), fill=VERDE, anchor="mm")
    d.text((W // 2, 900), "Ou mesa vazia por 8 segundos: salva sozinho", font=fonte(36), fill=SUAVE, anchor="mm")


def c_nao(d):
    itens = ["Cobrir ou mexer na câmera", "Dois pedidos ao mesmo tempo",
             "Mostrar uma etiqueta e embalar outro pedido", "Sair da mesa no meio da embalagem"]
    for k, t in enumerate(itens):
        y = 300 + k * 150
        d.rounded_rectangle((360, y - 55, 1560, y + 55), 20, fill="white", outline=(227, 229, 233), width=3)
        proibido(d, 440, y, 34)
        d.text((510, y), t, font=fonte(44), fill=TEXTO, anchor="lm")


def c_reclamacao(d):
    d.rounded_rectangle((260, 200, 1660, 820), 24, fill="white", outline=(227, 229, 233), width=3)
    d.text((320, 250), "Busca do vídeo", font=fonte(40), fill=SUAVE)
    d.rounded_rectangle((320, 320, 1100, 410), 14, outline=AZUL, width=4)
    d.text((350, 365), "82641", font=fonte(52), fill=TEXTO, anchor="lm")
    linhas = [("Final", "82641"), ("Rastreio", "3300000082641"), ("Data", "07/12 11:20"),
              ("0:03", "Mãos vazias"), ("0:35", "Caixa à direita"), ("Guardado", "90 dias")]
    for k, (a, b) in enumerate(linhas):
        y = 470 + k * 56
        d.text((320, y), a, font=fonte(34), fill=SUAVE)
        d.text((620, y), b, font=fonte(34), fill=TEXTO)
    tela(d, 1120, 450, texto="SALVO")


def c_resumo(d):
    passos = ["Etiqueta", "Mãos vazias", "Produto e quantidade", "Fechar no meio", "Caixa à direita"]
    larg = 300
    x0 = (W - (larg * 5 + 30 * 4)) // 2
    for k, p in enumerate(passos):
        x = x0 + k * (larg + 30)
        d.rounded_rectangle((x, 380, x + larg, 640), 24, fill="white", outline=VERDE, width=5)
        d.ellipse((x + larg // 2 - 45, 410, x + larg // 2 + 45, 500), fill=VERDE)
        d.text((x + larg // 2, 455), str(k + 1), font=fonte(52), fill="white", anchor="mm")
        palavras = p.split(" ")
        meio = (len(palavras) + 1) // 2
        for j, linha in enumerate([" ".join(palavras[:meio]), " ".join(palavras[meio:])]):
            if linha:
                d.text((x + larg // 2, 555 + j * 44), linha, font=fonte(36), fill=TEXTO, anchor="mm")


CENAS = [
    ("Por que gravar", c_titulo,
     "Agora cada pacote é gravado enquanto é embalado. O vídeo fica guardado e prova o que foi enviado, se o cliente reclamar. Veja como fazer."),
    ("A bancada tem 3 áreas", c_zonas,
     "A bancada tem três áreas. À esquerda ficam os produtos separados. No meio, a embalagem. À direita, os pacotes prontos. Trabalhe sempre da esquerda para a direita."),
    ("Duas câmeras", c_cameras,
     "Duas câmeras gravam tudo: uma de cima, vendo a bancada inteira, e outra de lado, perto da etiqueta. Não mude as câmeras de lugar e não cubra a lente."),
    ("Passo 1: mostre a etiqueta", c_etiqueta,
     "Para começar, mostre a etiqueta do pedido para a câmera. Ouviu o apito e o final apareceu grande na tela? A gravação começou. Confira se o final é o do pedido que está na sua mão."),
    ("Passo 2: mãos vazias", c_maos,
     "Mostre as duas mãos abertas e vazias para a câmera de cima, por um segundo. Isso prova que nada entrou escondido."),
    ("Passo 3: produto e quantidade", c_produto,
     "Pegue os produtos da esquerda e mostre cada um para a câmera, com a quantidade. Se forem três unidades, mostre as três."),
    ("Passo 4: feche a caixa no meio", c_fechar,
     "Embale e feche a caixa no meio da bancada, sempre à vista da câmera. Não embale fora da mesa nem de costas para a câmera."),
    ("Passo 5: caixa à direita", c_direita,
     "Coloque a caixa pronta à direita. Depois, mostre a próxima etiqueta: o vídeo anterior é salvo e o novo começa. Se acabou o trabalho, tire as mãos da mesa por oito segundos, e o vídeo é salvo sozinho."),
    ("O que não fazer", c_nao,
     "Não cubra a câmera, não embale dois pedidos ao mesmo tempo, não mostre a etiqueta de um pedido para embalar outro, e não saia da mesa no meio. Um pedido por vez, do começo ao fim."),
    ("Se o cliente reclamar", c_reclamacao,
     "Se o cliente reclamar, o vídeo é achado pelo final da etiqueta, com a data, a hora e as marcas. Ele fica guardado por noventa dias. Um bom vídeo protege a loja e o seu trabalho."),
    ("Resumo", c_resumo,
     "Resumindo: etiqueta, mãos vazias, produto e quantidade, fechar no meio, e caixa à direita. Obrigado!"),
]


def quadro(n, titulo, desenho, narracao):
    img = Image.new("RGB", (W, H), FUNDO)
    d = ImageDraw.Draw(img)
    if n > 1:
        d.text((80, 60), f"{n - 1} de {len(CENAS) - 1}", font=fonte(30), fill=SUAVE)
        d.text((80, 100), titulo, font=fonte(64), fill=TEXTO)
    desenho(d)
    # legenda grande no rodapé (para quem assiste sem som)
    d.rectangle((0, H - 150, W, H), fill=(29, 33, 41))
    frases = quebrar(narracao, 78)[:2]
    for k, linha in enumerate(frases):
        d.text((W // 2, H - 110 + k * 54 + (27 if len(frases) == 1 else 0)), linha, font=fonte(38), fill="white", anchor="mm")
    return img


def quebrar(texto, n):
    """Primeira frase (ou duas) para a legenda, em linhas de até n caracteres."""
    curta = texto.split(". ")[0].rstrip(".") + "."
    linhas, atual = [], ""
    for p in curta.split():
        if len(atual) + len(p) + 1 > n:
            linhas.append(atual)
            atual = p
        else:
            atual = f"{atual} {p}".strip()
    return linhas + [atual]


def rodar(cmd, prazo):
    for tentativa in (1, 2):
        try:
            subprocess.run(cmd, check=True, capture_output=True, timeout=prazo)
            return
        except (subprocess.CalledProcessError, subprocess.TimeoutExpired) as e:
            log.warning("falhou (%s), tentativa %d: %s", type(e).__name__, tentativa, " ".join(cmd[:4]))
            if tentativa == 2:
                raise


def duracao(arq):
    r = subprocess.run([ffmpeg_exe(), "-i", arq], capture_output=True, text=True)
    linha = next(l for l in r.stderr.splitlines() if "Duration" in l)
    h, m, s = linha.split("Duration:")[1].split(",")[0].strip().split(":")
    return int(h) * 3600 + int(m) * 60 + float(s)


def main():
    os.makedirs(TRAB, exist_ok=True)
    ff = ffmpeg_exe()
    partes = []
    for n, (titulo, desenho, narr) in enumerate(CENAS, 1):
        chave = hashlib.sha1(json.dumps([titulo, narr, desenho.__code__.co_code.hex(), 3]).encode()).hexdigest()[:10]
        base = os.path.join(TRAB, f"{n:02d}_{chave}")
        mp4 = base + ".mp4"
        partes.append(mp4)
        if os.path.exists(mp4):
            log.info("cena %d já pronta", n)
            continue
        quadro(n, titulo, desenho, narr).save(base + ".png")
        rodar(["say", "-v", "Luciana", "-r", "172", "-o", base + ".aiff", narr], 60)
        dur = duracao(base + ".aiff") + 0.9
        rodar([ff, "-y", "-loop", "1", "-i", base + ".png", "-i", base + ".aiff",
               "-vf", f"fade=in:st=0:d=0.35,fade=out:st={dur - 0.35:.2f}:d=0.35,format=yuv420p",
               "-af", "apad", "-t", f"{dur:.2f}", "-r", "30", "-c:v", "libx264", "-tune", "stillimage",
               "-preset", "medium", "-crf", "20", "-c:a", "aac", "-b:a", "160k", "-ar", "48000", "-ac", "2", mp4],
              60 + dur * 5)
        log.info("cena %d pronta (%.1f s): %s", n, dur, titulo)
    lista = os.path.join(TRAB, "lista.txt")
    with open(lista, "w") as f:
        f.writelines(f"file '{p}'\n" for p in partes)
    rodar([ff, "-y", "-f", "concat", "-safe", "0", "-i", lista, "-c", "copy", "-movflags", "+faststart", SAIDA], 120)
    log.info("vídeo pronto: %s (%.0f s)", SAIDA, duracao(SAIDA))


if __name__ == "__main__":
    main()
