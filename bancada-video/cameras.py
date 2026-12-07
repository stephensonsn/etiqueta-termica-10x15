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
        cap = cv2.VideoCapture(i)
        if cap.isOpened():
            ok, _ = cap.read()
            if ok:
                achadas.append(i)
        cap.release()
    return achadas
