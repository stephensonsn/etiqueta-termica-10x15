"""Abre as webcams em segundo plano (sempre o quadro mais novo) e monta a imagem do vídeo.

A câmera 1 ocupa a tela toda; a câmera 2 entra no canto inferior direito, com 1/3 da largura.
Uma "câmera" também pode ser um arquivo de vídeo (para teste) ou uma lista de quadros (testes automáticos).
"""
import platform
import threading
import time

import cv2
import numpy as np


class Camera:
    def __init__(self, fonte, largura=1280, altura=720, log=None):
        self.fonte, self.log = fonte, log
        self.quadro, self.t = None, 0.0
        self._parar = threading.Event()
        if isinstance(fonte, int):
            api = cv2.CAP_DSHOW if platform.system() == "Windows" else cv2.CAP_ANY
            self.cap = cv2.VideoCapture(fonte, api)
            self.cap.set(cv2.CAP_PROP_FRAME_WIDTH, largura)
            self.cap.set(cv2.CAP_PROP_FRAME_HEIGHT, altura)
            self.arquivo = False
        else:
            self.cap = cv2.VideoCapture(str(fonte))
            self.arquivo = True
        self.ok = self.cap.isOpened()
        if self.ok:
            self._fio = threading.Thread(target=self._ler, daemon=True)
            self._fio.start()

    def _ler(self):
        espera = 1 / (self.cap.get(cv2.CAP_PROP_FPS) or 30) if self.arquivo else 0
        falhas = 0
        while not self._parar.is_set():
            ok, q = self.cap.read()
            if not ok:
                if self.arquivo:
                    self.ok = False
                    return
                falhas += 1
                if falhas == 30 and self.log:
                    self.log.warning("câmera %s parou de mandar imagem", self.fonte)
                time.sleep(0.05)
                continue
            falhas = 0
            self.quadro, self.t = q, time.time()
            if espera:
                time.sleep(espera)

    def ler(self):
        if self.arquivo and not self.ok:
            return None                       # vídeo de teste acabou
        return self.quadro

    def fechar(self):
        self._parar.set()
        self.cap.release()


def montar(principal, canto, largura=1280, altura=720):
    """Junta as duas imagens num quadro só (canto pode ser None)."""
    if principal is None:
        principal = np.zeros((altura, largura, 3), np.uint8)
    base = cv2.resize(principal, (largura, altura))
    if canto is not None:
        w = largura // 3
        h = int(canto.shape[0] * w / canto.shape[1])
        h = min(h, altura // 2)
        mini = cv2.resize(canto, (w, h))
        x, y = largura - w - 16, altura - h - 16
        base[y:y + h, x:x + w] = mini
        cv2.rectangle(base, (x - 2, y - 2), (x + w + 1, y + h + 1), (255, 255, 255), 2)
    return base


def listar_cameras(maximo=6):
    """Índices que abrem e mandam imagem (para o autoteste e o LEIA-ME)."""
    achadas = []
    for i in range(maximo):
        cap = cv2.VideoCapture(i, cv2.CAP_DSHOW) if platform.system() == "Windows" else cv2.VideoCapture(i)
        if cap.isOpened():
            ok, _ = cap.read()
            if ok:
                achadas.append(i)
        cap.release()
    return achadas


# ---- nomes das câmeras (16/12/2026): a escolha na página mostra o nome, não só o número
import re as _re
import subprocess as _sub

_cache_nomes = {"t": 0.0, "nomes": None}


def ler_dshow(saida):
    """Nomes dos aparelhos de VÍDEO na saída de `ffmpeg -list_devices true -f dshow -i dummy`, na ordem do DirectShow
    (a mesma dos índices do cv2.CAP_DSHOW). Aceita os dois formatos do ffmpeg: com seções e com '(video)'."""
    nomes, secao = [], None
    for linha in (saida or "").splitlines():
        if "DirectShow video devices" in linha:
            secao = "video"; continue
        if "DirectShow audio devices" in linha:
            secao = "audio"; continue
        if "Alternative name" in linha:
            continue
        m = _re.search(r'"([^"]+)"\s*(\((video|audio|none)\))?\s*$', linha)
        if not m:
            continue
        tipo = m.group(3) or secao
        if tipo == "video":
            nomes.append(m.group(1))
    return nomes


def ler_avfoundation(saida):
    """Nomes das câmeras na saída de `ffmpeg -f avfoundation -list_devices true -i ""` (Mac), pelo índice."""
    nomes, video = {}, False
    for linha in (saida or "").splitlines():
        if "AVFoundation video devices" in linha:
            video = True; continue
        if "AVFoundation audio devices" in linha:
            video = False; continue
        m = _re.search(r"\[(\d+)\]\s+(.+?)\s*$", linha)
        if video and m and "Capture screen" not in m.group(2):
            nomes[int(m.group(1))] = m.group(2)
    return [nomes[i] for i in sorted(nomes)]


def nomes_das_cameras(executar=None, sistema=None, agora=None):
    """Lista de nomes na ordem dos índices; [] se não deu para saber. Cache de 60 s; tempo máximo de 10 s."""
    agora = agora if agora is not None else time.time()
    if _cache_nomes["nomes"] is not None and agora - _cache_nomes["t"] < 60 and executar is None:
        return _cache_nomes["nomes"]
    sistema = sistema or platform.system()
    if sistema == "Windows":
        args, ler = ["-hide_banner", "-list_devices", "true", "-f", "dshow", "-i", "dummy"], ler_dshow
    elif sistema == "Darwin":
        args, ler = ["-hide_banner", "-f", "avfoundation", "-list_devices", "true", "-i", ""], ler_avfoundation
    else:
        return []
    try:
        if executar is None:
            from gravador import ffmpeg_exe
            r = _sub.run([ffmpeg_exe(), *args], capture_output=True, timeout=10)
            texto = (r.stderr or b"").decode("utf-8", "replace") + (r.stdout or b"").decode("utf-8", "replace")
        else:
            texto = executar(args)
        nomes = ler(texto)
    except Exception:
        nomes = []
    if executar is None:
        _cache_nomes.update(t=agora, nomes=nomes)
    return nomes


def listar_detalhes(maximo=6, abre=None, nomes=None):
    """[{indice, nome, abre}] das câmeras: as que têm nome e as que abrem."""
    nomes = nomes if nomes is not None else nomes_das_cameras()
    abre = abre if abre is not None else listar_cameras(maximo)
    total = max(len(nomes), (max(abre) + 1) if abre else 0)
    return [{"indice": i, "nome": nomes[i] if i < len(nomes) else f"Câmera {i + 1}", "abre": i in abre}
            for i in range(total)]


class Previas:
    """Foto pequena de cada câmera para a tela Câmeras. A câmera em uso dá o próprio quadro; outra câmera abre
    só enquanto a tela pede, uma por vez, e fecha 5 s depois do último pedido (a do notebook não fica ligada)."""

    def __init__(self, abrir=None, relogio=time.time, ocioso=5.0):
        self.abrir = abrir or (lambda i: Camera(i, 640, 360))
        self.relogio, self.ocioso = relogio, ocioso
        self.atual, self.indice, self.ultimo = None, None, 0.0
        self._trava = threading.Lock()

    def quadro(self, indice, em_uso):
        """em_uso: {indice: Camera} das câmeras que a bancada está usando."""
        if indice in em_uso:
            return em_uso[indice].ler()
        with self._trava:
            self.ultimo = self.relogio()
            if self.indice != indice:
                self._fechar()
                cam = self.abrir(indice)
                if not cam.ok:
                    cam.fechar()
                    return None
                self.atual, self.indice = cam, indice
                for _ in range(20):                       # primeira imagem leva um instante
                    if cam.ler() is not None:
                        break
                    time.sleep(0.05)
            return self.atual.ler()

    def vigiar(self):
        """Chamado no laço: fecha a câmera de prévia parada há mais de 5 s."""
        with self._trava:
            if self.atual is not None and self.relogio() - self.ultimo > self.ocioso:
                self._fechar()

    def soltar(self, indice):
        """Antes de a bancada abrir esta câmera para gravar."""
        with self._trava:
            if self.indice == indice:
                self._fechar()

    def _fechar(self):
        if self.atual is not None:
            self.atual.fechar()
        self.atual, self.indice = None, None


def foto_pequena(quadro, largura=320, qualidade=60):
    if quadro is None:
        return None
    h, w = quadro.shape[:2]
    mini = cv2.resize(quadro, (largura, int(h * largura / w)))
    ok, jpg = cv2.imencode(".jpg", mini, [cv2.IMWRITE_JPEG_QUALITY, qualidade])
    return jpg.tobytes() if ok else None
