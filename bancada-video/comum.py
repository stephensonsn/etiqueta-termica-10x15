"""Configuração e log da bancada de vídeo (07/12/2026).

Tudo que é ajustável fica em config.json, ao lado deste arquivo. O que não estiver lá usa o PADRAO abaixo.
"""
import copy
import json
import logging
import os
import sys
from logging.handlers import RotatingFileHandler

PASTA = os.path.dirname(os.path.abspath(__file__))

PADRAO = {
    "cameras": [0, 1],            # índices das webcams: a 1ª vê a bancada de cima, a 2ª fica no canto do vídeo
    "largura": 1280, "altura": 720,  # tamanho do vídeo final
    "fps_gravacao": 12,
    "fps_analise": 5,             # quantas vezes por segundo procura etiqueta e mãos
    "pasta_videos": "videos",
    "pasta_logs": "logs",
    "janela": True,               # mostra a janela com o final grande para quem embala
    "som": True,
    "loja": "",                   # aparece no canto do vídeo (opcional)
    # etiquetas aceitas: só Code128 e QR (o EAN da caixa do produto nunca dispara)
    "etiquetas": [
        {"canal": "Mercado Livre", "padrao": "^4\\d{10}$"},
        {"canal": "TikTok", "padrao": "^33\\d{11}$"},
    ],
    "digitos_final": 5,
    "fim_automatico_seg": 8,      # caixa foi para a direita e as mãos saíram por esse tempo: salva sozinho
    "duracao_maxima_seg": 600,
    "zona_limiar": 0.06,          # fração da zona com movimento para contar como "ocupada"
    "pagina_porta": 8765,
    "youtube": {
        "ligado": False,          # False = modo de teste: grava o que mandaria em simulado.jsonl
        "segredo_cliente": "client_secret.json",
        "token": "token-youtube.json",
        "playlist_protegidos": "Protegidos (reclamação)",
        "guardar_dias": 90,
        "envios_por_dia": 95,
        "tentativas": 5,
    },
    "local_dias_apos_envio": 3,
}


def _mesclar(base, extra):
    for k, v in extra.items():
        if isinstance(v, dict) and isinstance(base.get(k), dict):
            _mesclar(base[k], v)
        else:
            base[k] = v
    return base


def carregar_config(caminho=None):
    cfg = copy.deepcopy(PADRAO)
    caminho = caminho or os.path.join(PASTA, "config.json")
    if os.path.exists(caminho):
        with open(caminho, encoding="utf-8") as f:
            _mesclar(cfg, json.load(f))
    for chave in ("pasta_videos", "pasta_logs"):
        if not os.path.isabs(cfg[chave]):
            cfg[chave] = os.path.join(PASTA, cfg[chave])
    for chave in ("segredo_cliente", "token"):
        if not os.path.isabs(cfg["youtube"][chave]):
            cfg["youtube"][chave] = os.path.join(PASTA, cfg["youtube"][chave])
    os.makedirs(cfg["pasta_videos"], exist_ok=True)
    os.makedirs(cfg["pasta_logs"], exist_ok=True)
    return cfg


def iniciar_log(pasta_logs, nome="bancada"):
    log = logging.getLogger(nome)
    if log.handlers:
        return log
    log.setLevel(logging.INFO)
    fmt = logging.Formatter("%(asctime)s %(levelname)s %(message)s", "%Y-%m-%d %H:%M:%S")
    arq = RotatingFileHandler(os.path.join(pasta_logs, f"{nome}.log"), maxBytes=5_000_000, backupCount=5, encoding="utf-8")
    arq.setFormatter(fmt)
    log.addHandler(arq)
    tela = logging.StreamHandler(sys.stdout)
    tela.setFormatter(fmt)
    log.addHandler(tela)
    return log
