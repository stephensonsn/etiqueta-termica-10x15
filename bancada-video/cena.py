"""O que a câmera de cima vê: mãos (abertas ou não) e movimento nas 3 zonas da bancada.

- Mãos: MediaPipe Hand Landmarker (modelo em modelos/hand_landmarker.task). Sem o modelo, conta 0 mãos
  e o resto continua funcionando (só não marca "mãos vazias" nem libera o fim automático por mãos).
- Zonas: subtração de fundo (OpenCV MOG2) numa imagem pequena; esquerda | meio | direita.
"""
import math
import os

import cv2
import numpy as np

from maquina import Observacao

MODELO = os.path.join(os.path.dirname(os.path.abspath(__file__)), "modelos", "hand_landmarker.task")
LARG, ALT = 320, 180
PONTAS, JUNTAS = (8, 12, 16, 20), (6, 10, 14, 18)


def mao_aberta(pontos):
    """pontos: 21 marcos (x, y) da mão. Aberta = pelo menos 4 dedos esticados (sem contar o polegar)."""
    pulso = pontos[0]
    d = lambda a: math.dist(a, pulso)
    esticados = sum(1 for p, j in zip(PONTAS, JUNTAS) if d(pontos[p]) > d(pontos[j]) * 1.15)
    return esticados >= 4


def ocupacao_zonas(mascara, divisoes=(1 / 3, 2 / 3)):
    """Fração de pixels com movimento em cada terço da imagem."""
    larg = mascara.shape[1]
    a, b = int(larg * divisoes[0]), int(larg * divisoes[1])
    partes = (mascara[:, :a], mascara[:, a:b], mascara[:, b:])
    return tuple(float(np.count_nonzero(p)) / max(p.size, 1) for p in partes)


class Cena:
    def __init__(self, log=None, modelo=MODELO):
        self.log = log
        self.fundo = cv2.createBackgroundSubtractorMOG2(history=150, varThreshold=32, detectShadows=False)
        self.maos = None
        self._t_ms = 0
        if os.path.exists(modelo):
            try:
                from mediapipe.tasks.python import BaseOptions
                from mediapipe.tasks.python.vision import HandLandmarker, HandLandmarkerOptions, RunningMode
                op = HandLandmarkerOptions(base_options=BaseOptions(model_asset_path=modelo),
                                           running_mode=RunningMode.VIDEO, num_hands=2,
                                           min_hand_detection_confidence=0.5)
                self.maos = HandLandmarker.create_from_options(op)
            except Exception as e:  # sem MediaPipe na máquina: segue sem mãos
                if log:
                    log.warning("mãos desligadas: %s", e)
        elif log:
            log.warning("modelo de mãos não encontrado em %s", modelo)

    def analisar(self, quadro_bgr, t_seg):
        pequeno = cv2.resize(quadro_bgr, (LARG, ALT), interpolation=cv2.INTER_AREA)
        mascara = self.fundo.apply(cv2.GaussianBlur(pequeno, (5, 5), 0))
        mascara = cv2.morphologyEx(mascara, cv2.MORPH_OPEN, np.ones((3, 3), np.uint8))
        zonas = ocupacao_zonas(mascara)

        maos = abertas = 0
        if self.maos is not None:
            import mediapipe as mp
            t_ms = max(int(t_seg * 1000), self._t_ms + 1)   # o detector exige tempo sempre crescente
            self._t_ms = t_ms
            rgb = cv2.cvtColor(cv2.resize(quadro_bgr, (640, 360)), cv2.COLOR_BGR2RGB)
            res = self.maos.detect_for_video(mp.Image(image_format=mp.ImageFormat.SRGB, data=rgb), t_ms)
            for marcos in res.hand_landmarks or []:
                maos += 1
                abertas += mao_aberta([(p.x, p.y) for p in marcos])
        return Observacao(maos=maos, maos_abertas=abertas, zonas=zonas)

    def fechar(self):
        if self.maos is not None:
            self.maos.close()
