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
    for enc, extra in (("h264_videotoolbox", ["-b:v", "2500k"]),):
        try:
            r = subprocess.run([exe, "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i",
                                "color=c=black:s=320x240:d=0.2", "-c:v", enc, *extra, "-f", "null", "-"],
                               capture_output=True, timeout=20)
            if r.returncode == 0:
                return enc, extra
        except Exception:
            pass
    return "libx264", ["-preset", "veryfast", "-crf", "27"]


def desenhar_tarja(largura, info, inicio_real, agora_real, marcas, loja=""):
    """Tarja RGBA no alto do vídeo. Refeita só quando o texto muda (uma vez por segundo)."""
    alt = 150
    img = Image.new("RGBA", (largura, alt), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    d.rectangle((0, 0, largura, alt), fill=(0, 0, 0, 170))
    d.text((24, 10), "FINAL", font=fonte(24), fill=(255, 255, 255, 230))
    d.text((24, 36), info["final"], font=fonte(84), fill=(255, 214, 0, 255))
    dur = int(agora_real - inicio_real)
    x = 330
    d.text((x, 18), f"{info['canal']}   {info['rastreio']}", font=fonte(34), fill=(255, 255, 255, 255))
    d.text((x, 62), datetime.fromtimestamp(agora_real).strftime("%d/%m/%Y %H:%M:%S")
           + f"    gravando {dur // 60:02d}:{dur % 60:02d}", font=fonte(30), fill=(255, 255, 255, 255))
    if marcas:
        seg, texto = marcas[-1]
        hora = datetime.fromtimestamp(inicio_real + seg).strftime("%H:%M:%S")
        d.text((x, 104), f"{texto}  {hora}", font=fonte(28), fill=(120, 230, 140, 255))
    if loja:
        w = d.textlength(loja, font=fonte(24))
        d.text((largura - w - 24, 12), loja, font=fonte(24), fill=(255, 255, 255, 200))
    return np.array(img)


def aplicar_tarja(quadro, tarja_rgba):
    h = tarja_rgba.shape[0]
    alfa = tarja_rgba[:, :, 3:4].astype(np.float32) / 255.0
    cor = tarja_rgba[:, :, 2::-1].astype(np.float32)   # RGBA -> BGR
    topo = quadro[:h].astype(np.float32)
    quadro[:h] = (topo * (1 - alfa) + cor * alfa).astype(np.uint8)
    return quadro


class Gravador:
    def __init__(self, pasta, largura=1280, altura=720, fps=12, loja="", log=None):
        self.pasta, self.larg, self.alt, self.fps = pasta, largura, altura, fps
        self.loja, self.log = loja, log
        self.proc = None

    def abrir(self, info, inicio_real):
        dia = datetime.fromtimestamp(inicio_real)
        pasta = os.path.join(self.pasta, dia.strftime("%Y-%m-%d"))
        os.makedirs(pasta, exist_ok=True)
        nome = f"{dia.strftime('%Y%m%d-%H%M%S')}_{info['final']}_{info['rastreio']}.mp4"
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
        self._tarja_chave, self._tarja = None, None
        return self.final

    def escrever(self, quadro, agora_real, marcas):
        if not self.proc:
            return
        chave = (int(agora_real), len(marcas))
        if chave != self._tarja_chave:
            self._tarja = desenhar_tarja(self.larg, self.info, self.inicio, agora_real, marcas, self.loja)
            self._tarja_chave = chave
        esperado = int((agora_real - self.inicio) * self.fps) + 1
        if self.n >= esperado:
            return                                    # adiantado: descarta
        q = aplicar_tarja(quadro.copy(), self._tarja).tobytes()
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

