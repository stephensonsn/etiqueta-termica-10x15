"""Embalagem sugerida por pacote da Separação do dia (04/12/2026).

Cada produto guarda o tamanho de 1 unidade (peso e, quando houver, medidas), pelo SKU. A regra junta as
unidades do pacote e escolhe a menor embalagem cadastrada que comporta tudo: envelopes antes de caixas.
Sem dado de algum produto, a embalagem fica desconhecida ("?") em vez de chutar.

De onde vem o tamanho do produto, do mais forte para o mais fraco:
  anuncio   peso e medidas do pacote cadastrados no anúncio (extensão no TikTok, API do Mercado Livre)
  planilha  peso da planilha do TikTok (Weight(kg) da linha ÷ quantidade)
  escolha   a pessoa escolheu a embalagem de 1 unidade na tela (vale até chegar dado do anúncio)
"""
from math import ceil
from pathlib import Path
import json
import os
import re

from pedidos import chave_medida

FOLGA = 1.2  # volume dos produtos + 20% de folga para caber com proteção

EMBALAGENS_PADRAO = [
    # envelope: altura = espessura útil quando cheio
    {'numero': 1, 'tipo': 'envelope', 'nome': 'Envelope P', 'medidas': [20, 28, 3], 'peso_max': 0.5},
    {'numero': 2, 'tipo': 'envelope', 'nome': 'Envelope G', 'medidas': [32, 40, 5], 'peso_max': 1.0},
    {'numero': 3, 'tipo': 'caixa', 'nome': 'Caixa P', 'medidas': [16, 11, 6], 'peso_max': 1.0},
    {'numero': 4, 'tipo': 'caixa', 'nome': 'Caixa M', 'medidas': [24, 16, 10], 'peso_max': 3.0},
    {'numero': 5, 'tipo': 'caixa', 'nome': 'Caixa G', 'medidas': [30, 22, 15], 'peso_max': 5.0},
]
FORCA = {'anuncio': 3, 'planilha': 2, 'escolha': 1}


# ---------- arquivos (só no processo aberto pela ponte; testes e a tela avulsa ficam em memória) ----------
def pasta_dados():
    if os.environ.get('SEPARACAO_MEDIDAS_DIR'):
        return Path(os.environ['SEPARACAO_MEDIDAS_DIR'])
    if not os.environ.get('SEPARACAO_TOKEN'):
        return None
    return Path(os.environ.get('ETIQUETA_DADOS') or Path(__file__).resolve().parents[1]) / 'logs'


def _ler(nome, padrao):
    pasta = pasta_dados()
    try:
        return json.loads((pasta / nome).read_text(encoding='utf-8')) if pasta else padrao
    except (OSError, ValueError):
        return padrao


def _gravar(nome, dados):
    pasta = pasta_dados()
    if not pasta:
        return
    pasta.mkdir(parents=True, exist_ok=True)
    tmp = pasta / (nome + '.tmp')
    tmp.write_text(json.dumps(dados, ensure_ascii=False, indent=1), encoding='utf-8')
    tmp.replace(pasta / nome)


MEMORIA = {'embalagens': None, 'medidas': None}


def carregar_embalagens():
    if MEMORIA['embalagens'] is None:
        lista = _ler('embalagens.json', None)
        MEMORIA['embalagens'] = validar_embalagens(lista) if lista else [dict(e) for e in EMBALAGENS_PADRAO]
    return MEMORIA['embalagens']


def carregar_medidas():
    if MEMORIA['medidas'] is None:
        d = _ler('produtos-medidas.json', {})
        MEMORIA['medidas'] = d if isinstance(d, dict) else {}
    return MEMORIA['medidas']


def _numero(v, nome, minimo=0.0):
    try:
        n = float(str(v).replace(',', '.'))
    except (TypeError, ValueError):
        raise ValueError(f'{nome}: número inválido ({v!r}).')
    if not n > minimo or n > 10000:
        raise ValueError(f'{nome}: valor fora do esperado ({v!r}).')
    return round(n, 3)


def validar_embalagens(lista):
    if not isinstance(lista, list) or not 1 <= len(lista) <= 30:
        raise ValueError('Cadastre de 1 a 30 embalagens.')
    saida, numeros = [], set()
    for e in lista:
        if not isinstance(e, dict):
            raise ValueError('Embalagem inválida.')
        numero = int(_numero(e.get('numero'), 'Número'))
        if numero in numeros or numero > 99:
            raise ValueError(f'Número {numero} repetido ou maior que 99.')
        numeros.add(numero)
        tipo = e.get('tipo')
        if tipo not in ('envelope', 'caixa'):
            raise ValueError('Tipo deve ser envelope ou caixa.')
        medidas = e.get('medidas')
        if not isinstance(medidas, list) or len(medidas) != 3:
            raise ValueError('Medidas: informe comprimento, largura e altura (cm).')
        nome = re.sub(r'\s+', ' ', str(e.get('nome') or '')).strip()[:40] or f'{tipo.title()} {numero}'
        saida.append({'numero': numero, 'tipo': tipo, 'nome': nome,
                      'medidas': [_numero(m, 'Medida') for m in medidas], 'peso_max': _numero(e.get('peso_max'), 'Peso máximo')})
    return sorted(saida, key=lambda e: e['numero'])


def guardar_embalagens(lista):
    MEMORIA['embalagens'] = validar_embalagens(lista)
    _gravar('embalagens.json', MEMORIA['embalagens'])
    return MEMORIA['embalagens']


# ---------- medidas por produto ----------
def registrar(chave, fonte, peso=None, medidas=None, embalagem=None, nome=''):
    """Guarda o tamanho de 1 unidade. Dado de fonte mais fraca não apaga o de fonte mais forte."""
    if not chave or fonte not in FORCA:
        raise ValueError('Produto ou origem inválidos.')
    banco = carregar_medidas()
    atual = banco.get(chave) or {}
    if atual and FORCA.get(atual.get('fonte'), 0) > FORCA[fonte]:
        return False
    novo = {'fonte': fonte, 'nome': str(nome or atual.get('nome') or '')[:80]}
    if peso is not None:
        novo['peso'] = _numero(peso, 'Peso')
    if medidas:
        if not isinstance(medidas, list) or len(medidas) != 3:
            raise ValueError('Medidas: comprimento, largura e altura.')
        novo['medidas'] = [_numero(m, 'Medida') for m in medidas]
    if embalagem is not None:
        novo['embalagem'] = int(_numero(embalagem, 'Embalagem'))
    if not any(k in novo for k in ('peso', 'medidas', 'embalagem')):
        return False
    if {k: v for k, v in atual.items()} == novo:
        return False
    banco[chave] = novo
    _gravar('produtos-medidas.json', banco)
    return True


def registrar_planilha(pesos):
    """pesos: {chave: (peso por unidade, nome)} lidos da planilha do TikTok."""
    n = 0
    for chave, (peso, nome) in pesos.items():
        if peso and peso > 0:
            n += registrar(chave, 'planilha', peso=peso, nome=nome)
    return n


# ---------- a regra ----------
def _volume(m):
    return m[0] * m[1] * m[2]


def _cabe(item_medidas, emb_medidas):
    return all(a <= b for a, b in zip(sorted(item_medidas), sorted(emb_medidas)))


def _unidade(dado, embalagens):
    """(peso, volume, medidas) de 1 unidade; None no que não se sabe. Escolha manual vira o tamanho da embalagem."""
    peso = dado.get('peso')
    medidas = dado.get('medidas')
    if not medidas and dado.get('embalagem') is not None:
        emb = next((e for e in embalagens if e['numero'] == dado['embalagem']), None)
        if emb:
            medidas = [m * 0.9 for m in emb['medidas']]  # ocupa a embalagem escolhida, com a folga dela
            peso = peso if peso is not None else emb['peso_max'] * 0.5
    return peso, (_volume(medidas) if medidas else None), medidas


def escolher(itens, medidas, embalagens):
    """Embalagem de um pacote. Devolve {numero, tipo, nome, volumes, peso} ou {numero: None, faltam: [...]}."""
    faltam, peso, volume, maiores, so_peso = [], 0.0, 0.0, [], False
    for i in itens:
        chave = chave_medida(i)
        dado = medidas.get(chave)
        if not dado and i.get('channel') == 'TikTok Shop' and i.get('product_id'):
            dado = medidas.get('skuid:' + str(i['product_id']))  # lido do pedido pela extensão (ID do SKU)
        p, v, m = _unidade(dado or {}, embalagens)
        if p is None and v is None:
            faltam.append({'chave': chave, 'titulo': i.get('title') or '', 'sku': i.get('sku') or ''})
            continue
        q = i.get('quantity') or 1
        peso += (p or 0) * q
        if v is None:
            so_peso = True
        else:
            volume += v * q
            maiores.append(m)
    if faltam:
        return {'numero': None, 'faltam': faltam}
    volume *= FOLGA
    ordem = sorted(embalagens, key=lambda e: (e['tipo'] != 'envelope', _volume(e['medidas']), e['peso_max']))

    def comporta(e, volumes=1):
        if peso > e['peso_max'] * volumes:
            return False
        if not so_peso and maiores:
            if volume > _volume(e['medidas']) * volumes or not all(_cabe(m, e['medidas']) for m in maiores):
                return False
        return True

    for e in ordem:
        if comporta(e):
            return {'numero': e['numero'], 'tipo': e['tipo'], 'nome': e['nome'], 'volumes': 1, 'peso': round(peso, 3)}
    # nada comporta sozinho: a maior caixa, em quantos volumes forem precisos
    caixas = [e for e in ordem if e['tipo'] == 'caixa'] or ordem
    maior = max(caixas, key=lambda e: (_volume(e['medidas']), e['peso_max']))
    n = max(2, ceil(peso / maior['peso_max']) if maior['peso_max'] else 2,
            ceil(volume / _volume(maior['medidas'])) if (maiores and not so_peso) else 1)
    return {'numero': maior['numero'], 'tipo': maior['tipo'], 'nome': maior['nome'], 'volumes': n, 'peso': round(peso, 3)}


def embalagens_do_lote(itens, medidas=None, embalagens=None):
    medidas = carregar_medidas() if medidas is None else medidas
    embalagens = carregar_embalagens() if embalagens is None else embalagens
    grupos = {}
    for i in itens:
        grupos.setdefault(i.get('group') or i.get('id'), []).append(i)
    return {g: escolher(lista, medidas, embalagens) for g, lista in grupos.items()}
