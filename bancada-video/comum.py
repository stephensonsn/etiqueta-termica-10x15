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
    "cameras": [0],               # índices das webcams: a 1ª vê a bancada de cima; uma 2ª (opcional) fica no canto do vídeo
    "largura": 960, "altura": 540,   # tamanho do vídeo final (leve: ~1,5 MB por minuto)
    "fps_gravacao": 10,
    "fps_analise": 5,             # quantas vezes por segundo procura etiqueta e mãos
    "pasta_videos": "videos",
    "pasta_logs": "logs",
    "janela": False,              # a tela de quem embala é a página (http://127.0.0.1:8765); True = janela antiga do OpenCV
    "som": True,
    "loja": "",                   # aparece no canto do vídeo (opcional)
    # etiquetas aceitas: só Code128 e QR (o EAN da caixa do produto nunca dispara)
    "etiquetas": [
        {"canal": "Mercado Livre", "padrao": "^4\\d{10}$"},
        {"canal": "TikTok", "padrao": "^33\\d{11}$"},
        {"canal": "Correios", "padrao": "^[A-Z]{2}\\d{9}BR$"},   # padrão internacional S10 dos Correios
    ],
    # Shopee e qualquer outro canal: reconhecidos pelo lote do dia vindo do Mac (rastreio da planilha)
    # "auto" acha a ponte sozinho (neste computador ou na rede local); ou fixo, ex.: "http://192.168.15.18:9180";
    # "nenhum" desliga (sem lote e sem login)
    "mac": {"endereco": "auto", "intervalo_seg": 30},
    "digitos_final": 5,
    "fim_automatico_seg": 8,      # caixa foi para a direita e as mãos saíram por esse tempo: salva sozinho
    "duracao_maxima_seg": 600,
    "zona_limiar": 0.06,          # fração da zona com movimento para contar como "ocupada"
    "pagina_porta": 8765,
    # onde guardar: "drive" (Google Drive, login pelo botão do Google; recomendado), "youtube" (v1) ou
    # "nenhuma" (só neste computador, apaga depois de local_guardar_dias); a tela Armazenamento troca
    "nuvem": "drive",
    "drive": {"token": "token-drive.json"},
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
    "local_guardar_dias": 30,     # só neste computador (nuvem "nenhuma"): apaga depois disso; reclamação nunca
    # reconhecer os produtos (visao.py). Sem os modelos em modelos/, fica desligada sozinha.
    # Os avisos só ligam depois de medir nos vídeos reais (contagem >= 95%, produto certo >= 90%).
    "visao": {
        "ligado": True,
        "fps": 4,                      # análises por segundo (linha própria; não atrasa a gravação)
        "limiar_deteccao": 0.35,
        "limiar_produto": 0.55,        # semelhança mínima para dar nome ao produto
        "sumir_seg": 1.0,              # produto que some por esse tempo encerra a trilha
        "avisar_contagem": False,      # aviso laranja "não vi 1 Copo" / "a mais"
        "avisar_errado": False,        # aviso laranja "produto de fora do pedido"
        "coletar": True,               # pedidos de um SKU só guardam recortes para o catálogo
        "recortes_por_sku": 30,
    },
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
    cfg["_arquivo"] = caminho                    # onde a página grava a câmera escolhida
    if os.path.exists(caminho):
        with open(caminho, encoding="utf-8-sig") as f:
            _mesclar(cfg, json.load(f))
    for chave in ("pasta_videos", "pasta_logs"):
        if not os.path.isabs(cfg[chave]):
            cfg[chave] = os.path.join(PASTA, cfg[chave])
    for secao, chaves in (("youtube", ("segredo_cliente", "token")), ("drive", ("token",))):
        for chave in chaves:
            if not os.path.isabs(cfg[secao][chave]):
                cfg[secao][chave] = os.path.join(PASTA, cfg[secao][chave])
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


def gravar_no_config(caminho, chave, valor):
    """Muda uma chave do config.json sem mexer no resto. Lê com ou sem BOM, grava UTF-8 sem BOM,
    por arquivo temporário (queda de energia não deixa o config pela metade)."""
    dados = {}
    if os.path.exists(caminho):
        with open(caminho, encoding="utf-8-sig") as f:
            dados = json.load(f)
    dados[chave] = valor
    tmp = caminho + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(dados, f, ensure_ascii=False, indent=2)
        f.write("\n")
    os.replace(tmp, caminho)
