"""Grava o vídeo do pedido: quadros por pipe para o ffmpeg, com a tarja (final, rastreio, data e hora, marcas).

- ffmpeg: o do sistema ou o que vem no pacote imageio-ffmpeg (Windows e TV box não precisam instalar nada).
- H.264 por hardware quando a máquina tem (Mac: videotoolbox); senão libx264 rápido.
- Taxa fixa: se a câmera atrasa, repete o último quadro; se adianta, descarta. O relógio do vídeo bate com o real.
- Escreve em .part e só renomeia para .mp4 quando o ffmpeg termina bem. O MP4 é fragmentado: se a
  energia cair no meio, o .part ainda abre, e a bancada o recupera ao iniciar.
"""
import os
import shutil
import subprocess
from datetime import datetime, timezone
from functools import lru_cache

import numpy as np
from PIL import Image, ImageDraw, ImageFont

FONTES = [
    "/System/Library/Fonts/Supplemental/Arial Bold.ttf",
    "/Library/Fonts/Arial Bold.ttf",
    "C:/Windows/Fonts/arialbd.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
    "/usr/share/fonts/dejavu/DejaVuSans-Bold.ttf",
]


# Vídeo leve (07/12/2026): 960x540 a 10 quadros/s, ~1,5 MB por minuto. A bancada quase não mexe, então
# a taxa baixa ainda mostra etiqueta, mãos e produto; a tarja é desenhada grande para continuar legível.
BITRATE, MAXRATE = "200k", "320k"


@lru_cache(maxsize=None)
def fonte(tamanho):
    for f in FONTES:
        if os.path.exists(f):
            return ImageFont.truetype(f, tamanho)
    return ImageFont.load_default(size=tamanho)


@lru_cache(maxsize=1)
def ffmpeg_exe():
    achado = shutil.which("ffmpeg")
    if achado:
        return achado
    import imageio_ffmpeg
    return imageio_ffmpeg.get_ffmpeg_exe()


@lru_cache(maxsize=1)
def codificador():
    """Testa o encoder por hardware com um vídeo de 2 quadros; se falhar, usa libx264."""
    exe = ffmpeg_exe()
    for enc, extra in (("h264_videotoolbox", ["-b:v", BITRATE, "-maxrate", MAXRATE, "-bufsize", "600k"]),):
        try:
            r = subprocess.run([exe, "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i",
                                "color=c=black:s=320x240:d=0.2", "-c:v", enc, *extra, "-f", "null", "-"],
                               capture_output=True, timeout=20)
            if r.returncode == 0:
                return enc, extra
        except Exception:
            pass
    return "libx264", ["-preset", "veryfast", "-b:v", BITRATE, "-maxrate", MAXRATE, "-bufsize", "600k"]


def _cortar(d, texto, f, largura):
    if d.textlength(texto, font=f) <= largura:
        return texto
    while texto and d.textlength(texto + "...", font=f) > largura:
        texto = texto[:-1]
    return texto + "..."


# situação do quadrado -> cor (RGB). Produtos (visao.py): True = item do pedido, False = produto errado,
# None = não reconhecido (cinza), "embalagem" = caixa/envelope (azul).
CORES_CAIXA = {"cancelado": (210, 30, 30), None: (110, 110, 110), "embalagem": (40, 110, 220)}


def desenhar_caixas(quadro, caixas):
    """Quadrado em volta de cada etiqueta lida, com o pedido e o final em cima (tela ao vivo e vídeo).
    caixas: [(cantos [(x, y)*4] já na escala do quadro, texto, situação)]. situação: True = do lote (verde),
    False = fora do lote (laranja), "cancelado" = cancelado depois de impresso (vermelho)."""
    if not caixas:
        return quadro
    h, w = quadro.shape[:2]
    e = w / 960
    img = Image.fromarray(quadro)
    d = ImageDraw.Draw(img)
    f = fonte(int(20 * e))
    for cantos, texto, no_lote in caixas:
        cor = CORES_CAIXA.get(no_lote, (20, 170, 90) if no_lote else (235, 140, 20))   # RGB
        xs, ys = [c[0] for c in cantos], [c[1] for c in cantos]
        m = int(10 * e)                                           # folga em volta do código
        x0, y0, x1, y1 = max(min(xs) - m, 0), max(min(ys) - m, 0), min(max(xs) + m, w - 1), min(max(ys) + m, h - 1)
        d.rectangle((x0, y0, x1, y1), outline=cor, width=max(int(4 * e), 2))
        tl = int(d.textlength(texto, font=f)) + int(16 * e)
        ta = int(30 * e)
        ty = y0 - ta if y0 - ta >= 0 else min(y1, h - ta)         # rótulo em cima; sem espaço, embaixo
        tx = min(x0, max(w - tl, 0))
        d.rectangle((tx, ty, tx + tl, ty + ta), fill=cor)
        d.text((tx + int(8 * e), ty + int(4 * e)), texto, font=f, fill=(255, 255, 255))
    return np.array(img)


def desenhar_tarja(largura, info, inicio_real, agora_real, marcas, loja=""):
    """Tarja de cima (RGBA): REC piscando, final grande, pedido, canal, comprador, data e hora, quem embalou."""
    e = largura / 960                                   # escala: os tamanhos abaixo são para 960 px
    alt = int(112 * e)
    img = Image.new("RGBA", (largura, alt), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    d.rectangle((0, 0, largura, alt), fill=(0, 0, 0, 180))
    m = int(16 * e)
    if int(agora_real * 2) % 2 == 0:                    # pisca 1 vez por segundo
        r = int(9 * e)
        d.ellipse((m, m + int(4 * e), m + 2 * r, m + int(4 * e) + 2 * r), fill=(235, 40, 40, 255))
    d.text((m + int(26 * e), m), "REC", font=fonte(int(22 * e)), fill=(235, 40, 40, 255))
    dur = int(agora_real - inicio_real)
    d.text((m, m + int(30 * e)), f"{dur // 60:02d}:{dur % 60:02d}", font=fonte(int(22 * e)), fill=(255, 255, 255, 230))
    xf = m + int(92 * e)
    d.text((xf, int(6 * e)), "FINAL", font=fonte(int(16 * e)), fill=(255, 255, 255, 200))
    d.text((xf, int(22 * e)), info["final"], font=fonte(int(64 * e)), fill=(255, 214, 0, 255))
    x = xf + int(d.textlength(info["final"], font=fonte(int(64 * e)))) + int(24 * e)
    resto = largura - x - m
    canal = info.get("canal", "") + (f" {info['modalidade']}" if info.get("modalidade") else "")
    l1 = "   ".join(t for t in (f"Pedido {info['pedido']}" if info.get("pedido") else "", canal, info.get("rastreio", "")) if t)
    d.text((x, int(10 * e)), _cortar(d, l1, fonte(int(22 * e)), resto), font=fonte(int(22 * e)), fill=(255, 255, 255, 255))
    from leitor import texto_embalagem
    l2 = "   ".join(t for t in (info.get("comprador", ""), texto_embalagem(info.get("embalagem"))) if t)
    if l2:
        d.text((x, int(40 * e)), _cortar(d, l2, fonte(int(22 * e)), resto), font=fonte(int(22 * e)), fill=(255, 255, 255, 235))
    l3 = datetime.fromtimestamp(agora_real).strftime("%d/%m/%Y %H:%M:%S")
    if info.get("operador"):
        l3 += f"   Embalado por {info['operador']}"
    if loja:
        l3 += f"   {loja}"
    d.text((x, int(70 * e)), _cortar(d, l3, fonte(int(20 * e)), resto), font=fonte(int(20 * e)), fill=(255, 255, 255, 220))
    if info.get("cancelado"):
        d.text((x, int(92 * e)), "CANCELADO: NÃO EMBALAR, NÃO ENVIAR", font=fonte(int(16 * e)), fill=(255, 90, 90, 255))
    elif info.get("no_lote") is False:
        d.text((x, int(92 * e)), "Fora do lote de hoje", font=fonte(int(16 * e)), fill=(255, 170, 60, 255))
    return np.array(img)


def desenhar_rodape(largura, info, inicio_real, marcas, max_linhas=4):
    """Tarja de baixo: os itens do pedido com a quantidade (até 4 linhas, depois "+N") e a última marca."""
    itens = info.get("itens") or []
    e = largura / 960
    linhas = [f"{i.get('quantidade', 1)} x  {i.get('titulo', '')}{'  -  ' + i['variacao'] if i.get('variacao') else ''}" for i in itens]
    if len(linhas) > max_linhas:
        linhas = linhas[:max_linhas - 1] + [f"+{len(itens) - max_linhas + 1} itens"]
    marca = ""
    if marcas:
        seg, texto = marcas[-1]
        marca = f"{texto}  {datetime.fromtimestamp(inicio_real + seg).strftime('%H:%M:%S')}"
    if not linhas and not marca:
        return None
    lh = int(28 * e)
    alt = int(12 * e) + lh * (len(linhas) + (1 if marca else 0))
    img = Image.new("RGBA", (largura, alt), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    d.rectangle((0, 0, largura, alt), fill=(0, 0, 0, 170))
    y = int(6 * e)
    for t in linhas:
        d.text((int(16 * e), y), _cortar(d, t, fonte(int(22 * e)), largura - int(32 * e)), font=fonte(int(22 * e)), fill=(255, 255, 255, 255))
        y += lh
    if marca:
        d.text((int(16 * e), y), marca, font=fonte(int(20 * e)), fill=(120, 230, 140, 255))
    return np.array(img)


def aplicar_tarja(quadro, tarja_rgba, embaixo=False):
    if tarja_rgba is None:
        return quadro
    h = tarja_rgba.shape[0]
    alfa = tarja_rgba[:, :, 3:4].astype(np.float32) / 255.0
    cor = tarja_rgba[:, :, 2::-1].astype(np.float32)   # RGBA -> BGR
    faixa = slice(quadro.shape[0] - h, quadro.shape[0]) if embaixo else slice(0, h)
    base = quadro[faixa].astype(np.float32)
    quadro[faixa] = (base * (1 - alfa) + cor * alfa).astype(np.uint8)
    return quadro


def _limpo(t):
    return "".join(ch for ch in str(t) if ch.isalnum())[:40] or "x"


class Gravador:
    def __init__(self, pasta, largura=960, altura=540, fps=10, loja="", log=None):
        self.pasta, self.larg, self.alt, self.fps = pasta, largura, altura, fps
        self.loja, self.log = loja, log
        self.proc = None

    def abrir(self, info, inicio_real):
        dia = datetime.fromtimestamp(inicio_real)
        pasta = os.path.join(self.pasta, dia.strftime("%Y-%m-%d"))
        os.makedirs(pasta, exist_ok=True)
        nome = f"{dia.strftime('%Y%m%d-%H%M%S')}_{_limpo(info['final'])}_{_limpo(info['rastreio'])}.mp4"
        self.final = os.path.join(pasta, nome)
        self.parcial = self.final + ".part"
        enc, extra = codificador()
        cmd = [ffmpeg_exe(), "-hide_banner", "-loglevel", "error", "-y",
               "-f", "rawvideo", "-pix_fmt", "bgr24", "-s", f"{self.larg}x{self.alt}", "-r", str(self.fps), "-i", "-",
               "-c:v", enc, *extra, "-pix_fmt", "yuv420p", "-g", str(self.fps * 2),
               "-movflags", "+frag_keyframe+empty_moov+default_base_moof",   # aproveitável mesmo se a luz cair
               "-metadata", f"title=Embalagem {info['final']} {info['rastreio']}",
               "-metadata", f"creation_time={datetime.fromtimestamp(inicio_real, timezone.utc).strftime("%Y-%m-%dT%H:%M:%S")}Z",
               "-f", "mp4", self.parcial]
        self.proc = subprocess.Popen(cmd, stdin=subprocess.PIPE, stderr=subprocess.PIPE)
        self.info, self.inicio, self.n = info, inicio_real, 0
        self._tarja_chave, self._tarja, self._rodape = None, None, None
        return self.final

    def escrever(self, quadro, agora_real, marcas, caixas=None):
        if not self.proc:
            return
        chave = (int(agora_real * 2), len(marcas))      # 2x por segundo: o REC pisca
        if chave != self._tarja_chave:
            self._tarja = desenhar_tarja(self.larg, self.info, self.inicio, agora_real, marcas, self.loja)
            self._rodape = desenhar_rodape(self.larg, self.info, self.inicio, marcas)
            self._tarja_chave = chave
        esperado = int((agora_real - self.inicio) * self.fps) + 1
        if self.n >= esperado:
            return                                    # adiantado: descarta
        base = desenhar_caixas(quadro.copy(), caixas) if caixas else quadro.copy()
        q = aplicar_tarja(aplicar_tarja(base, self._tarja), self._rodape, embaixo=True).tobytes()
        try:
            for _ in range(min(esperado - self.n, self.fps * 2)):   # atrasado: repete (no máximo 2 s)
                self.proc.stdin.write(q)
                self.n += 1
            self.n = max(self.n, esperado)
        except (BrokenPipeError, OSError) as e:
            if self.log:
                self.log.error("ffmpeg parou: %s", e)

    def fechar(self):
        """Termina o arquivo. Devolve o caminho do .mp4 ou None se falhou."""
        if not self.proc:
            return None
        proc, self.proc = self.proc, None
        duracao = self.n / self.fps
        prazo = min(15 + duracao * 0.5, 300)     # tempo pelo tamanho do vídeo, com teto
        try:
            proc.stdin.close()
            proc.wait(timeout=prazo)
        except subprocess.TimeoutExpired:
            proc.kill()
            if self.log:
                self.log.error("ffmpeg passou de %.0f s para fechar %s", prazo, self.parcial)
            return None
        if proc.returncode != 0 or not os.path.exists(self.parcial):
            erro = proc.stderr.read().decode(errors="replace")[-400:] if proc.stderr else ""
            if self.log:
                self.log.error("ffmpeg falhou (%s): %s", proc.returncode, erro)
            return None
        os.replace(self.parcial, self.final)
        return self.final

    @property
    def aberto(self):
        return self.proc is not None

