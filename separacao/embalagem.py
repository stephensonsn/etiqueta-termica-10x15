"""Embalagem sugerida por pacote da Separação do dia (04/12/2026, regra de envelope plano refeita no mesmo dia).

Cada produto guarda o tamanho de 1 unidade, pelo SKU: medidas (comprimento, largura, altura em cm) e,
quando houver, o peso. O sistema monta o pacote com a quantidade pedida e escolhe o menor envelope que fecha.
Se não fecha em nenhum: caixa no tamanho calculado (padrão) ou o maior envelope em mais volumes.
Sem medida de algum produto, a embalagem fica "?" em vez de chutar.

Envelope plano (regra usada por fabricantes de envelope de segurança, ex. Uline e Plus Packaging):
    largura do envelope     >= largura do pacote     + altura do pacote + 2,5 cm
    comprimento do envelope >= comprimento do pacote + altura do pacote + 5 cm (aba fora da conta)
Caixa: cada lado do pacote + 2 cm de folga.

De onde vem o tamanho do produto, do mais forte para o mais fraco:
  medida    vocês mediram o produto e digitaram na tela
  anuncio   peso e medidas do pacote cadastrados no anúncio (pedido do TikTok pela extensão, API do ML)
  planilha  peso da planilha do TikTok (Weight(kg) da linha ÷ quantidade); só peso não basta para o envelope
  escolha   vocês disseram em que envelope o produto foi ("squishy normal vai na sacola M"), com a
            quantidade que coube: até essa quantidade vai nele; acima, o cálculo sobe de envelope
"""
from math import ceil
from pathlib import Path
import json
import os
import re

from pedidos import chave_medida

FOLGA_LARGURA = 2.5
FOLGA_COMPRIMENTO = 5.0
FOLGA_CAIXA = 2.0
MAX_GRADE = 60  # limite da busca de arrumação (colunas e camadas)

EMBALAGENS_PADRAO = [
    # envelope de segurança: [largura, comprimento] sem a aba, em cm
    {'numero': 1, 'sigla': 'P', 'tipo': 'envelope', 'nome': 'Envelope P', 'medidas': [15, 20], 'peso_max': None},
    {'numero': 2, 'sigla': 'M', 'tipo': 'envelope', 'nome': 'Envelope M', 'medidas': [20, 30], 'peso_max': None},
    {'numero': 3, 'sigla': 'G', 'tipo': 'envelope', 'nome': 'Envelope G', 'medidas': [40, 50], 'peso_max': None},
]
QUANDO_NAO_CABE = ('caixa', 'maior')
FORCA = {'medida': 4, 'anuncio': 3, 'escolha': 2.5, 'planilha': 2}
ALTURA_ESCOLHA = 3.0  # cm de altura que a quantidade confirmada ocupa no envelope escolhido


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


MEMORIA = {'embalagens': None, 'medidas': None, 'quando_nao_cabe': None, 'regras': None}


def _carregar_config():
    bruto = _ler('embalagens.json', None)
    lista, modo, regras = None, 'caixa', None
    if isinstance(bruto, dict):
        lista, modo, regras = bruto.get('embalagens'), bruto.get('quando_nao_cabe') or 'caixa', bruto.get('regras')
    elif isinstance(bruto, list):
        lista = None  # formato antigo (5 embalagens de exemplo): volta para os envelopes reais
    try:
        MEMORIA['embalagens'] = validar_embalagens(lista) if lista else [dict(e) for e in EMBALAGENS_PADRAO]
    except ValueError:
        MEMORIA['embalagens'] = [dict(e) for e in EMBALAGENS_PADRAO]
    MEMORIA['quando_nao_cabe'] = modo if modo in QUANDO_NAO_CABE else 'caixa'
    try:
        MEMORIA['regras'] = validar_regras(regras) if isinstance(regras, list) else regras_padrao(MEMORIA['embalagens'])
    except ValueError:
        MEMORIA['regras'] = regras_padrao(MEMORIA['embalagens'])


def carregar_embalagens():
    if MEMORIA['embalagens'] is None:
        _carregar_config()
    return MEMORIA['embalagens']


def carregar_quando_nao_cabe():
    if MEMORIA['quando_nao_cabe'] is None:
        _carregar_config()
    return MEMORIA['quando_nao_cabe']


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
    saida, numeros, siglas = [], set(), set()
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
        precisa = 2 if tipo == 'envelope' else 3
        if isinstance(medidas, list) and tipo == 'envelope' and len(medidas) == 3:
            medidas = medidas[:2]  # cadastro antigo trazia espessura
        if not isinstance(medidas, list) or len(medidas) != precisa:
            raise ValueError('Envelope: largura e comprimento (cm). Caixa: comprimento, largura e altura (cm).')
        sigla = re.sub(r'[^0-9A-Za-z]', '', str(e.get('sigla') or '')).upper()[:3] or str(numero)
        if sigla in siglas:
            raise ValueError(f'Sigla {sigla} repetida.')
        siglas.add(sigla)
        nome = re.sub(r'\s+', ' ', str(e.get('nome') or '')).strip()[:40] or f'{tipo.title()} {sigla}'
        peso = e.get('peso_max')
        saida.append({'numero': numero, 'sigla': sigla, 'tipo': tipo, 'nome': nome,
                      'medidas': [_numero(m, 'Medida') for m in medidas],
                      'peso_max': None if peso in (None, '') else _numero(peso, 'Peso máximo')})
    return sorted(saida, key=lambda e: e['numero'])


def guardar_embalagens(lista, quando_nao_cabe=None, regras=None):
    regras_atuais = carregar_regras()
    nova = validar_embalagens(lista)
    modo = quando_nao_cabe or carregar_quando_nao_cabe()
    if modo not in QUANDO_NAO_CABE:
        raise ValueError('Quando não couber: caixa ou maior envelope.')
    regras = validar_regras(regras) if regras is not None else regras_atuais
    MEMORIA.update(embalagens=nova, quando_nao_cabe=modo, regras=regras)
    _gravar('embalagens.json', {'embalagens': nova, 'quando_nao_cabe': modo, 'regras': regras})
    return nova


# ---------- regras por produto (04/12/2026) ----------
# "Produto com [palavras] -> até N unidades vai no [envelope]". Vem antes de medida, anúncio, escolha e
# planilha (é a palavra de vocês). Acima de N, sobe de embalagem pelo mesmo cálculo da escolha (a unidade
# vira uma fatia do espaço útil do envelope). Duas regras servem: vence a de mais palavras.
REGRAS_PADRAO = [('manteiga', 2, 'P'), ('gummy bear', 2, 'P'), ('squishy', 3, 'M')]


def regras_padrao(embalagens):
    por_sigla = {e['sigla']: e['numero'] for e in embalagens}
    return [{'palavras': p, 'ate': n, 'embalagem': por_sigla[s]} for p, n, s in REGRAS_PADRAO if s in por_sigla]


def _palavras(texto):
    from pedidos import normalizar
    return re.findall(r'[0-9a-z]+', normalizar(texto))


def validar_regras(regras):
    if not isinstance(regras, list) or len(regras) > 100:
        raise ValueError('Cadastre até 100 regras.')
    saida, vistas = [], set()
    for r in regras:
        if not isinstance(r, dict):
            raise ValueError('Regra inválida.')
        palavras = ' '.join(_palavras(r.get('palavras')))[:60]
        if not palavras:
            raise ValueError('Informe as palavras do produto.')
        if palavras in vistas:
            raise ValueError(f'Regra "{palavras}" repetida.')
        vistas.add(palavras)
        ate = int(_numero(r.get('ate'), 'Até quantas unidades', 0))
        if ate > 999:
            raise ValueError('Até quantas unidades: no máximo 999.')
        saida.append({'palavras': palavras, 'ate': ate, 'embalagem': int(_numero(r.get('embalagem'), 'Embalagem', 0))})
    return saida


def carregar_regras():
    if MEMORIA['regras'] is None:
        _carregar_config()
    return MEMORIA['regras']


def regra_do_item(item, regras, embalagens):
    """A regra que vale para o item (nome + variação), ou None. Regra de embalagem apagada não vale."""
    texto = ' ' + ' '.join(_palavras(f"{item.get('title') or ''} {item.get('variation') or ''}")) + ' '
    numeros = {e['numero'] for e in embalagens}
    servem = [r for r in regras if r['embalagem'] in numeros and all(f' {w} ' in texto for w in r['palavras'].split())]
    return max(servem, key=lambda r: len(r['palavras'].split()), default=None)


# ---------- medidas por produto ----------
def registrar(chave, fonte, peso=None, medidas=None, embalagem=None, nome='', qtd=None):
    """Guarda o tamanho de 1 unidade. Dado de fonte mais fraca não apaga o de fonte mais forte."""
    if not chave or fonte not in FORCA:
        raise ValueError('Produto ou origem inválidos.')
    banco = carregar_medidas()
    atual = banco.get(chave) or {}
    if atual and FORCA.get(atual.get('fonte'), 0) > FORCA[fonte]:
        return False
    novo = {'fonte': fonte, 'nome': str(nome or atual.get('nome') or '')[:80]}
    if peso not in (None, ''):
        novo['peso'] = _numero(peso, 'Peso')
    if medidas:
        if not isinstance(medidas, list) or len(medidas) != 3:
            raise ValueError('Medidas: comprimento, largura e altura.')
        novo['medidas'] = [_numero(m, 'Medida') for m in medidas]
    if embalagem is not None:
        novo['embalagem'] = int(_numero(embalagem, 'Embalagem'))
        novo['qtd'] = max(1, int(_numero(qtd or 1, 'Quantidade')))
        if 'peso' not in novo and atual.get('peso') is not None:
            novo['peso'] = atual['peso']  # o peso da planilha continua valendo
    if not any(k in novo for k in ('peso', 'medidas', 'embalagem')):
        return False
    if atual == novo:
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
def cabe_no_envelope(pacote, env):
    """pacote: (comprimento, largura, altura) já arrumado; env: [largura, comprimento] sem a aba."""
    a, b, t = pacote
    larg_env, comp_env = sorted(env[:2])
    menor, maior = sorted((a, b))
    return menor + t + FOLGA_LARGURA <= larg_env and maior + t + FOLGA_COMPRIMENTO <= comp_env


def cabe_na_caixa(pacote, caixa):
    return all(p + FOLGA_CAIXA <= c for p, c in zip(sorted(pacote), sorted(caixa)))


def arrumacoes(m, q):
    """Jeitos de arrumar q unidades iguais de medidas m: deitadas em grade (linhas × colunas) e em camadas."""
    vistos = set()
    for i in range(3):  # cada lado pode ficar como altura
        t = m[i]
        a, b = [m[j] for j in range(3) if j != i]
        for camadas in range(1, min(q, MAX_GRADE) + 1):
            por_camada = ceil(q / camadas)
            for colunas in range(1, min(por_camada, MAX_GRADE) + 1):
                linhas = ceil(por_camada / colunas)
                p = (round(a * linhas, 2), round(b * colunas, 2), round(t * camadas, 2))
                if p not in vistos:
                    vistos.add(p)
                    yield p


def _unidade(dado, embalagens):
    """(peso, medidas) de 1 unidade; None no que não se sabe.

    Escolha ("foi no envelope M", com a quantidade que coube): a unidade vira uma fatia do espaço útil desse
    envelope, de modo que essa quantidade empilhada feche nele e não num menor; mais unidades sobem de envelope."""
    peso, medidas = dado.get('peso'), dado.get('medidas')
    if not medidas and dado.get('embalagem') is not None:
        emb = next((e for e in embalagens if e['numero'] == dado['embalagem']), None)
        qtd = max(1, int(dado.get('qtd') or 1))
        if emb and emb['tipo'] == 'envelope':
            larg, comp = sorted(emb['medidas'][:2])
            t = ALTURA_ESCOLHA
            medidas = [max(comp - FOLGA_COMPRIMENTO - t, 1), max(larg - FOLGA_LARGURA - t, 1), round(t / qtd, 3)]
        elif emb:
            m = sorted((max(x - FOLGA_CAIXA, 1) for x in emb['medidas']), reverse=True)
            medidas = [m[0], m[1], round(m[2] / qtd, 3)]
    return peso, medidas


def _resultado(emb, volumes, peso, medidas=None):
    r = {'numero': emb.get('numero'), 'sigla': emb.get('sigla') or 'CX', 'tipo': emb['tipo'], 'nome': emb['nome'],
         'volumes': volumes, 'peso': round(peso, 3) if peso else None}
    if medidas:
        r['medidas'] = medidas
    return r


def _pacotes_possiveis(blocos):
    """blocos: [(medidas, quantidade)]. Um produto: todas as arrumações. Vários: empilhados um sobre o outro."""
    if len(blocos) == 1:
        m, q = blocos[0]
        return list(arrumacoes(m, q))
    deitados = [sorted(m, reverse=True) for m, _ in blocos]  # cada unidade deitada: altura = menor lado
    return [(max(d[0] for d in deitados), max(d[1] for d in deitados), sum(d[2] * q for d, (_, q) in zip(deitados, blocos)))]


def escolher(itens, medidas, embalagens, quando_nao_cabe='caixa', regras=()):
    """Embalagem de um pacote: {numero, sigla, tipo, nome, volumes, peso[, medidas]} ou {faltam: [...]}."""
    faltam, blocos, peso, peso_conhecido = [], {}, 0.0, True
    for i in itens:
        chave = chave_medida(i)
        dado = medidas.get(chave) or {}
        regra = regra_do_item(i, regras, embalagens) if regras else None
        if regra:  # regra por produto: vale mais que qualquer medida guardada
            dado = {'embalagem': regra['embalagem'], 'qtd': regra['ate'], 'peso': dado.get('peso')}
        if not regra and not dado.get('medidas') and i.get('channel') == 'TikTok Shop' and i.get('product_id'):
            lido = medidas.get('skuid:' + str(i['product_id']))  # lido do pedido pela extensão
            if lido:  # a planilha só traz o peso: as medidas vêm do pedido
                dado = {**dado, **{k: v for k, v in lido.items() if v is not None}}
        p, m = _unidade(dado or {}, embalagens)
        if not m:
            falta = {'chave': chave, 'titulo': i.get('title') or '', 'sku': i.get('sku') or '',
                     'peso': p, 'quantidade': int(i.get('quantity') or 1)}
            if i.get('channel') == 'Mercado Livre' and re.fullmatch(r'MLB\d{6,14}', str(i.get('product_id') or '')):
                falta['anuncio'] = i['product_id']  # a tela mostra o anúncio de onde a medida deveria vir
            faltam.append(falta)
            continue
        q = int(i.get('quantity') or 1)
        if p is None:
            peso_conhecido = False
        peso += (p or 0) * q
        k = tuple(m)
        blocos[k] = blocos.get(k, 0) + q
    if faltam:
        return {'numero': None, 'faltam': faltam}
    blocos = [(list(k), q) for k, q in blocos.items()]
    peso_ok = lambda e, vol=1: e.get('peso_max') is None or not peso_conhecido or peso <= e['peso_max'] * vol
    pacotes = _pacotes_possiveis(blocos)
    envelopes = sorted([e for e in embalagens if e['tipo'] == 'envelope'], key=lambda e: e['medidas'][0] * e['medidas'][1])
    caixas = sorted([e for e in embalagens if e['tipo'] == 'caixa'], key=lambda e: e['medidas'][0] * e['medidas'][1] * e['medidas'][2])
    pesado = peso if peso_conhecido else None
    for e in envelopes:
        if peso_ok(e) and any(cabe_no_envelope(p, e['medidas']) for p in pacotes):
            return _resultado(e, 1, pesado)
    for e in caixas:
        if peso_ok(e) and any(cabe_na_caixa(p, e['medidas']) for p in pacotes):
            return _resultado(e, 1, pesado)
    # não fecha em nenhuma cadastrada
    if quando_nao_cabe == 'maior' and envelopes and len(blocos) == 1:
        maior = envelopes[-1]
        m, q = blocos[0]
        for volumes in range(2, q + 1):
            if any(cabe_no_envelope(p, maior['medidas']) for p in arrumacoes(m, ceil(q / volumes))) and peso_ok(maior, volumes):
                return _resultado(maior, volumes, pesado)
    # caixa no tamanho calculado: a arrumação de menor volume, + folga, em cm inteiros
    melhor = min(pacotes, key=lambda p: (p[0] * p[1] * p[2], max(p)))
    lados = sorted((ceil(x + FOLGA_CAIXA) for x in melhor), reverse=True)
    return _resultado({'tipo': 'caixa', 'sigla': 'CX', 'nome': f'Caixa {lados[0]}×{lados[1]}×{lados[2]} cm'}, 1, pesado, lados)


def embalagens_do_lote(itens, medidas=None, embalagens=None, quando_nao_cabe=None, regras=None):
    medidas = carregar_medidas() if medidas is None else medidas
    regras = carregar_regras() if regras is None else regras
    embalagens = carregar_embalagens() if embalagens is None else embalagens
    modo = carregar_quando_nao_cabe() if quando_nao_cabe is None else quando_nao_cabe
    grupos = {}
    for i in itens:
        grupos.setdefault(i.get('group') or i.get('id'), []).append(i)
    return {g: escolher(lista, medidas, embalagens, modo, regras) for g, lista in grupos.items()}


# ---------- imagem de cada embalagem (04/12/2026) ----------
# Vem com as imagens 3D dos envelopes P, M e G e da caixa; em Configurações vocês trocam pela de vocês
# (PNG, guardado em logs/embalagens-imagens/<número>.png). No checklist A4 sai sempre no mesmo tamanho.
PASTA_IMAGENS = Path(__file__).resolve().parent / 'imagens'
IMAGEM_MAX = 2 * 1024 * 1024
IMAGENS_MEMORIA = {}  # testes e tela avulsa: sem pasta de dados


def _pasta_imagens_proprias():
    pasta = pasta_dados()
    return pasta / 'embalagens-imagens' if pasta else None


def imagem_padrao(emb):
    """Imagem que já vem com o sistema: envelopes P, M, G (letra desenhada) e a caixa (sem letra)."""
    if (emb or {}).get('tipo') == 'caixa':
        return PASTA_IMAGENS / 'caixa.png'
    sigla = str((emb or {}).get('sigla') or '').upper()
    if (emb or {}).get('tipo') == 'envelope' and sigla in ('P', 'M', 'G'):
        return PASTA_IMAGENS / f'envelope-{sigla}.png'
    return None


def imagem_propria(numero):
    """Bytes do PNG enviado por vocês para a embalagem, ou None."""
    if numero is None:
        return None
    pasta = _pasta_imagens_proprias()
    if not pasta:
        return IMAGENS_MEMORIA.get(numero)
    arq = pasta / f'{int(numero)}.png'
    try:
        return arq.read_bytes() if arq.exists() else None
    except OSError:
        return None


def imagem_da_embalagem(emb):
    """(bytes do PNG, sigla_por_cima) para a embalagem cadastrada ou calculada. sigla_por_cima = a imagem não
    tem a letra (caixa padrão), então a sigla é escrita sobre ela. (None, True) quando não há imagem."""
    if not emb or not emb.get('tipo'):
        return None, True
    if emb.get('numero') is not None:
        cad = next((e for e in carregar_embalagens() if e['numero'] == emb['numero']), None)
        if cad:
            emb = {**emb, 'tipo': cad['tipo'], 'sigla': cad['sigla']}
        dado = imagem_propria(emb['numero'])
        if dado:
            return dado, False
    arq = imagem_padrao(emb)
    if arq and arq.exists():
        return arq.read_bytes(), emb.get('tipo') == 'caixa'
    return None, True


def guardar_imagem(numero, dado):
    """Grava (ou apaga, com dado=None) a imagem própria de uma embalagem cadastrada. Aceita só PNG."""
    if numero not in {e['numero'] for e in carregar_embalagens()}:
        raise ValueError('Embalagem não encontrada.')
    if dado is not None:
        if not dado.startswith(b'\x89PNG\r\n\x1a\n'):
            raise ValueError('A imagem precisa ser PNG.')
        if len(dado) > IMAGEM_MAX:
            raise ValueError('Imagem grande demais (máximo 2 MB).')
    pasta = _pasta_imagens_proprias()
    if not pasta:
        if dado is None:
            IMAGENS_MEMORIA.pop(numero, None)
        else:
            IMAGENS_MEMORIA[numero] = dado
        return
    arq = pasta / f'{int(numero)}.png'
    if dado is None:
        arq.unlink(missing_ok=True)
        return
    pasta.mkdir(parents=True, exist_ok=True)
    tmp = arq.with_suffix('.tmp')
    tmp.write_bytes(dado)
    tmp.replace(arq)


def embalagens_com_imagem():
    """Cadastro para a tela, com a imagem em data URL e se ela é própria (enviada) ou a que já vem."""
    import base64
    saida = []
    for e in carregar_embalagens():
        dado, sigla_por_cima = imagem_da_embalagem(e)
        saida.append({**e, 'imagem': 'data:image/png;base64,' + base64.b64encode(dado).decode() if dado else None,
                      'imagem_propria': imagem_propria(e['numero']) is not None, 'sigla_por_cima': bool(dado) and sigla_por_cima})
    return saida


def cadastro():
    """Resposta de /api/embalagens: cadastro com imagens, o que fazer quando não cabe e a imagem da caixa
    calculada (caixa sob medida não está no cadastro)."""
    import base64
    caixa = PASTA_IMAGENS / 'caixa.png'
    numeros = {e['numero'] for e in carregar_embalagens()}
    return {'embalagens': embalagens_com_imagem(), 'quando_nao_cabe': carregar_quando_nao_cabe(),
            'regras': [{**r, 'valida': r['embalagem'] in numeros} for r in carregar_regras()],
            'imagem_caixa': 'data:image/png;base64,' + base64.b64encode(caixa.read_bytes()).decode() if caixa.exists() else None}
