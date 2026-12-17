#!/usr/bin/env python3
"""Servidor da tela local. Executar pelo arquivo Abrir Separação.command."""
import argparse
import base64
import binascii
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
import re
from pathlib import Path
import secrets
import socketserver
import subprocess
import threading
import time
from urllib.error import URLError
from urllib.request import urlopen
import webbrowser
from zoneinfo import ZoneInfo

from pedidos import CANAL_DA_LOJA, ErroImportacao, chave_item, completar, hoje, hora_prazo, prazo_despacho, saidos_da_loja, extrair_xlsx, importar_documento, liberar_pelas_etiquetas, mesclar, pacotes_parciais, selecionar_codigo
from pdf_checklist import gerar_pdf
import embalagem
from tela import PAGINA

APP = 'separacao-etiqueta-ml'
# A ponte (src/separacao.js) passa o token pelo ambiente para poder repassar as chamadas.
TOKEN = os.environ.get('SEPARACAO_TOKEN') or secrets.token_urlsafe(32)
CANCELADAS = set()  # vale para o lote todo: uma venda cancelada não volta
PENDENTES = []  # esperando CT-e ou NF na planilha: entram quando a etiqueta sai na ponte
LOCK = threading.Lock()
STATE = {'items': [], 'files': [], 'warnings': []}
# Pacotes que a loja não lista mais: id -> (canal, primeira vez que faltou). Só saem do lote quando faltam
# de novo numa leitura pelo menos CONFIRMAR segundos depois (uma leitura ruim da página não apaga nada).
FORA = {}
CONFIRMAR = 90
USAR_LISTA_DA_LOJA = False  # ver /api/sincronizar


def fila_da_ponte():
    # Histórico de impressão da ponte (só neste computador), da mais velha para a mais nova.
    dados = Path(os.environ.get('ETIQUETA_DADOS') or Path.home() / 'Library/Application Support/EtiquetaTermica')
    try:
        fila = json.loads((dados / 'logs' / 'historico-fila.json').read_text(encoding='utf-8'))
        return [p for p in reversed(fila) if isinstance(p, dict)]
    except (OSError, ValueError, TypeError):
        return []


def vendas_da_ponte():
    # 16/12/2026: envio -> {pedidos, produtos, ...} lido pela extensão na lista de vendas do Mercado Livre
    # (logs/vendas.json da ponte, só neste computador). Traz o produto do pedido que não veio em planilha.
    dados = Path(os.environ.get('ETIQUETA_DADOS') or Path.home() / 'Library/Application Support/EtiquetaTermica')
    try:
        v = json.loads((dados / 'logs' / 'vendas.json').read_text(encoding='utf-8'))
        return v if isinstance(v, dict) else {}
    except (OSError, ValueError, TypeError):
        return {}


def variacao_como_planilha(texto):
    # a lista escreve "Cor: Variado · Personagem: Urso"; a planilha do ML, "Cor : Variado | Personagem : Urso".
    # Mesmo formato = mesma chave de medida (embalagem.py) para o mesmo produto, venha de onde vier.
    partes = [p.strip() for p in str(texto or '').split('·') if p.strip()]
    return ' | '.join(re.sub(r'\s*:\s*', ' : ', p, count=1) for p in partes)


def itens_da_lista(base, venda):
    # um item por produto vendido no envio; base = o item que a etiqueta traria sozinha
    itens = []
    for pr in venda.get('produtos') or []:
        if not isinstance(pr, dict) or not str(pr.get('titulo') or '').strip():
            continue
        try:
            qtd = max(1, min(999, int(pr.get('qtd') or 1)))
        except (TypeError, ValueError):
            qtd = 1
        anuncio = str(pr.get('anuncio') or '')
        itens.append(completar(dict(base, title=str(pr['titulo'])[:160], sku=str(pr.get('sku') or '')[:60],
                                    product_id=anuncio if re.fullmatch(r'MLB\d{6,14}', anuncio) else '',
                                    variation=variacao_como_planilha(pr.get('variacao')) or base.get('variation', ''),
                                    quantity=qtd, order=str((venda.get('pedidos') or [''])[0]),
                                    source='lista de vendas do Mercado Livre', avulsa=False, da_lista=True)))
    return itens


def nomes_das_etiquetas():
    # Código do envio/rastreio -> nome impresso na etiqueta.
    return {str(p.get('rastreio') or p.get('id')): p['nome'] for p in fila_da_ponte() if p.get('nome')}


def prazos_das_etiquetas():
    # Código do envio/rastreio -> texto "Despachar: ..." da etiqueta impressa ('' quando a etiqueta não traz).
    # 10/12/2026: etiqueta que já imprime vai hoje, mesmo com prazo futuro; o prazo vira só "envio até".
    return {str(p.get('rastreio') or p.get('id')): str(p.get('despachar') or '') for p in fila_da_ponte()
            if p.get('estado') == 'impresso'}


def com_impressa(itens):
    prazos = prazos_das_etiquetas()
    saida = []
    for i in itens:
        codigos = {str(i.get('code') or ''), str(i.get('tracking') or '')} - {''}
        achou = next((c for c in codigos if c in prazos), None)
        hora = hora_prazo(prazos.get(achou) or '') or hora_prazo(i.get('ship_text'))
        saida.append(dict(i, impressa=achou is not None, ship_hour=hora))
    return saida


def modalidades_das_etiquetas():
    # Código do envio -> 'Flex' ou 'Turbo' (Mercado Livre), lido da etiqueta impressa (campo tipo do histórico)
    saida = {}
    for p in fila_da_ponte():
        m = re.search(r'\b(flex|turbo)\b', str(p.get('tipo') or ''), re.I)
        if m:
            saida[str(p.get('rastreio') or p.get('id'))] = m.group(1).title()
    return saida


# ---------- lote em disco: sobrevive a reiniciar a ponte ----------
LOTE_DIAS = 2  # mesmo prazo do histórico da Fila


def arquivo_lote():
    if os.environ.get('SEPARACAO_LOTE'):
        return Path(os.environ['SEPARACAO_LOTE'])
    # só o processo aberto pela ponte guarda o lote (a tela avulsa e os testes não mexem nele)
    if not os.environ.get('SEPARACAO_TOKEN'):
        return None
    dados = Path(os.environ.get('ETIQUETA_DADOS') or Path(__file__).resolve().parents[1])
    return dados / 'logs' / 'separacao-lote.json'


def guardar_lote():
    arq = arquivo_lote()
    if not arq:
        return
    try:
        arq.parent.mkdir(parents=True, exist_ok=True)
        tmp = arq.with_suffix('.tmp')
        tmp.write_text(json.dumps({'state': STATE, 'pendentes': PENDENTES, 'canceladas': sorted(map(list, CANCELADAS))},
                                  ensure_ascii=False), encoding='utf-8')
        os.chmod(tmp, 0o600)  # tem nome de cliente: só o dono lê
        tmp.replace(arq)      # troca atômica: nunca fica meio arquivo
    except OSError:
        pass


def carregar_lote():
    arq = arquivo_lote()
    try:
        if not arq or time.time() - arq.stat().st_mtime > LOTE_DIAS * 86400:
            return
        d = json.loads(arq.read_text(encoding='utf-8'))
        STATE.update({k: d['state'][k] for k in ('items', 'files', 'warnings')})
        # 09/12/2026: texto antigo da cancelada ("não despache ... separe o pacote") vira o novo, sem duplicar
        for i in STATE['items']:  # 10/12/2026: "enviado" que veio da extensão não vale; só o da planilha
            if i.get('enviado') and not i.get('enviado_status'):
                i.pop('enviado', None)
        STATE['warnings'] = list(dict.fromkeys(
            w.replace('CANCELADA, não despache:', 'CANCELADA, não separe, não envie:')
             .replace('Se a etiqueta já foi impressa, separe o pacote.', 'Se a etiqueta já foi impressa, retire o pacote do envio.')
            for w in STATE['warnings'] if ' não incluído (status: ' not in w))  # 10/12/2026: texto antigo; a reimportação refaz o aviso
        PENDENTES[:] = d['pendentes']
        CANCELADAS.update(tuple(c) for c in d['canceladas'])
    except (OSError, ValueError, KeyError, TypeError):
        pass


def atualizar_pendentes():
    if not PENDENTES:
        return
    impressas = {str(p.get('rastreio') or p.get('id')): p for p in fila_da_ponte() if p.get('impressoes')}
    liberados = liberar_pelas_etiquetas(PENDENTES, impressas)
    if liberados:
        STATE['items'], _ = mesclar(STATE['items'], liberados, CANCELADAS)
        ids = {i['id'] for i in liberados}
        PENDENTES[:] = [i for i in PENDENTES if i['id'] not in ids]
        STATE['warnings'] = [w for w in STATE['warnings'] if not any(w.startswith(aviso_pendente(i)) for i in liberados)]
        guardar_lote()


CANAL_DA_FILA = {'mercadoLivre': 'Mercado Livre', 'tiktok': 'TikTok Shop'}


def quando_local(iso):
    try:
        return datetime.fromisoformat(str(iso).replace('Z', '+00:00')).astimezone(ZoneInfo('America/Sao_Paulo'))
    except ValueError:
        return None


def incluir_etiquetas_soltas():
    # 10/12/2026: etiqueta impressa hoje que nenhuma planilha trouxe (reimpressão, pedido que já saiu da lista
    # da loja) entra no lote pelo que a etiqueta diz: nome, envio e prazo. O produto se confere na etiqueta.
    # Quando a planilha trouxer o pedido, o item da planilha toma o lugar deste.
    if not STATE['files']:
        return False
    # 16/12/2026: com o produto lido na lista de vendas do ML (extensão), o item entra completo (da_lista); a
    # planilha, quando vier, continua tomando o lugar dele. Avulso só quando o envio não está em lista nenhuma.
    reais = {c for i in STATE['items'] + PENDENTES if not (i.get('avulsa') or i.get('da_lista')) for c in (i.get('code'), i.get('tracking')) if c}
    vendas = vendas_da_ponte()
    com_produto = {c for c, v in vendas.items() if isinstance(v, dict) and v.get('produtos')}
    antes = len(STATE['items'])
    codigo_ok = lambda i: re.fullmatch(r'4\d{10}' if i['channel'] == 'Mercado Livre' else r'33\d{11}', i['code'])
    STATE['items'] = [i for i in STATE['items'] if not (
        (i.get('avulsa') and (i['code'] in reais or not codigo_ok(i) or (i['channel'] == 'Mercado Livre' and i['code'] in com_produto)))
        or (i.get('da_lista') and i['code'] in reais))]
    trocou = False
    for i in STATE['items']:
        if i.get('avulsa') and i.get('title') == 'Produto fora da planilha: confira na etiqueta':
            i['title'] = 'Confira o produto na etiqueta (pedido fora das planilhas)'
            trocou = True
        if i.get('avulsa') and str(i.get('variation')).startswith('Cópia:'):
            i['variation'] = re.sub(r'^Cópia: a etiqueta já tinha sido impressa em (.*)$', r'Etiqueta impressa de novo: a primeira saiu em \1. Use uma só', i['variation'])
            trocou = True
    mudou = trocou or len(STATE['items']) != antes
    no_lote = {i['code'] for i in STATE['items']}
    dia = hoje()
    vistas = {}
    for p in fila_da_ponte():  # já vem da mais velha para a mais nova
        canal = CANAL_DA_FILA.get(p.get('canal'))
        codigo = str(p.get('rastreio') or p.get('id') or '')
        quando = quando_local(p.get('impressaEm') or p.get('hora'))
        # só código de envio válido: ML = 11 dígitos começando com 4; TikTok = 13 começando com 33 (rastreio mal lido fica fora)
        valido = re.fullmatch(r'4\d{10}' if canal == 'Mercado Livre' else r'33\d{11}', codigo)
        if not canal or not valido or p.get('estado') != 'impresso' or not quando:
            continue
        vistas.setdefault(codigo, []).append((quando, p, canal))
    for codigo, impressoes in vistas.items():
        quando, p, canal = impressoes[-1]
        if quando.date() != dia or codigo in reais or codigo in no_lote:
            continue
        despachar = ' '.join(str(p.get('despachar') or '').split())
        data, atraso = prazo_despacho(despachar, dia)
        antigas = [q for q, _, _ in impressoes if q.date() < dia]
        copia = f'Etiqueta impressa de novo: a primeira saiu em {antigas[-1]:%d/%m às %H:%M}. Use uma só' if antigas else ''
        item = completar({'channel': canal, 'order': '', 'package': '', 'buyer': str(p.get('nome') or 'sem nome'),
                          'code': codigo, 'tracking': '', 'title': 'Confira o produto na etiqueta (pedido fora das planilhas)',
                          'sku': '', 'product_id': 'etiqueta:' + codigo, 'variation': copia, 'quantity': 1,
                          'status': 'Etiqueta impressa', 'comprador': '', 'nick': '',
                          'ship_text': ('Entrou pela etiqueta impressa. ' + despachar).strip(),
                          'ship_date': data or dia.isoformat(), 'ship_late': atraso or bool(data and data < dia.isoformat()),
                          'source': 'etiqueta impressa', 'avulsa': True})
        completos = itens_da_lista(item, vendas[codigo]) if canal == 'Mercado Livre' and codigo in com_produto else []
        STATE['items'].extend(completos or [item])
        no_lote.add(codigo)
        mudou = True
    if mudou:
        guardar_lote()
    return mudou


def codigos_shopee():
    # 17/12/2026: planilha da Shopee baixada antes de organizar o envio vem sem rastreio. A ponte lê o "ID pedido"
    # na etiqueta impressa e guarda com o rastreio; aqui o pedido do lote ganha o código (e o final grande).
    rastreios = {}
    for p in fila_da_ponte():  # da mais velha para a mais nova: a última impressão vale
        ped, cod = str(p.get('pedido') or ''), str(p.get('rastreio') or '')
        if p.get('canal') == 'shopee' and ped and re.fullmatch(r'[A-Z]{2}\d{9}[A-Z]{2}', cod):
            rastreios[ped] = cod
    mudou = False
    for i in STATE['items'] + PENDENTES:
        cod = rastreios.get(str(i.get('order') or ''))
        if i.get('channel') == 'Shopee' and cod and not i.get('code'):
            i['code'] = cod
            i['tracking'] = i.get('tracking') or cod
            completar(i)
            mudou = True
    if mudou:
        guardar_lote()
    return mudou


def dia_local(t):
    return datetime.fromtimestamp(t, ZoneInfo('America/Sao_Paulo')).date()


def limpar_enviados(agora=None):
    # Enviado fica no lote até o fim do dia (04/12/2026): a busca pelo final e a reimpressão do checklist ainda
    # acham o pacote. No dia seguinte sai; lote sem nada é zerado como no "Iniciar novo lote".
    agora = time.time() if agora is None else agora
    hoje = dia_local(agora)
    velhos = [i for i in STATE['items'] if i.get('enviado') and dia_local(i['enviado']) < hoje]
    if not velhos:
        return False
    ids = {i['id'] for i in velhos}
    STATE['items'] = [i for i in STATE['items'] if i['id'] not in ids]
    if not STATE['items'] and not PENDENTES:
        CANCELADAS.clear()
        FORA.clear()
        STATE.update(items=[], files=[], warnings=[])
    guardar_lote()
    return True


def sincronizar(data, agora=None):
    # A extensão manda os pedidos ainda em aberto de uma loja (Mercado Livre ou TikTok). O que é daquela loja
    # e não aparece mais (já enviado, coletado ou cancelado) fica marcado como enviado até o fim do dia e sai no
    # dia seguinte; pendente que nunca teve etiqueta sai na hora.
    canal = CANAL_DA_LOJA.get(data.get('loja'))
    pedidos = data.get('pedidos')
    if not canal or not isinstance(pedidos, list):
        raise ErroImportacao('Loja ou lista de pedidos inválida.')
    agora = time.time() if agora is None else agora
    limpar_enviados(agora)
    if not pedidos and data.get('completo') is not True:
        return {'liberados': 0, 'zerado': False, 'aguardando': 0, 'ignorado': 'lista vazia sem confirmação da página'}
    em_aberto = [i for i in STATE['items'] if not i.get('enviado')] + PENDENTES
    saem = {i['id'] for i in saidos_da_loja(em_aberto, canal, pedidos)}
    for k in [k for k, (c, _) in FORA.items() if c == canal and k not in saem]:
        del FORA[k]  # voltou a aparecer: esquece
    for k in saem:
        FORA.setdefault(k, (canal, agora))
    confirmados = {k for k in saem if agora - FORA[k][1] >= CONFIRMAR}
    if not confirmados:
        return {'liberados': 0, 'zerado': False, 'aguardando': len(saem)}
    soltos = [i for i in em_aberto if i['id'] in confirmados]
    pedidos_soltos = {str(i['order']) for i in soltos}
    for i in STATE['items']:
        if i['id'] in confirmados:
            i['enviado'] = agora
    PENDENTES[:] = [i for i in PENDENTES if i['id'] not in confirmados]
    for k in confirmados:
        FORA.pop(k, None)
    STATE['warnings'] = [w for w in STATE['warnings'] if not any(re.search(rf'\bpedido {re.escape(p)}\b', w) for p in pedidos_soltos)]
    pacotes = len({i.get('group') or i['id'] for i in soltos})
    guardar_lote()
    return {'liberados': pacotes, 'zerado': False, 'aguardando': len(saem) - len(confirmados)}


def com_embalagens(estado):
    # embalagem sugerida por pacote: calculada na hora, porque o tamanho dos produtos muda sem o lote mudar
    # modalidade (Flex/Turbo) do Mercado Livre, lida da etiqueta impressa
    return dict(estado, items=com_impressa(estado['items']), embalagens=embalagem.embalagens_do_lote(estado['items']),
                modalidades=modalidades_das_etiquetas())


def medidas_de_fora(data):
    # Tamanho de produtos lido dos anúncios (extensão no TikTok, API do Mercado Livre): [{chave, peso, medidas, nome}]
    produtos = data.get('produtos')
    if not isinstance(produtos, list) or len(produtos) > 500:
        raise ErroImportacao('Lista de produtos inválida.')
    n = 0
    for pr in produtos:
        if not isinstance(pr, dict) or not isinstance(pr.get('chave'), str):
            continue
        try:
            n += embalagem.registrar(pr['chave'][:120], 'anuncio', peso=pr.get('peso'), medidas=pr.get('medidas'), nome=pr.get('nome') or '')
        except ValueError:
            continue  # um produto com dado estranho não derruba os outros
    return {'gravados': n}


def nome_curto(nome):
    return ' '.join(str(nome or 'sem nome').split()[:3])


def aviso_pendente(item):
    return f"{item['channel']}: pedido {item['order']} ainda não liberado"


class Handler(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.0'

    def log_message(self, *args):
        pass  # Não grava nomes de clientes ou conteúdo dos pedidos em logs.

    def send(self, payload, status=200, content_type='application/json; charset=utf-8', extra=None):
        data = json.dumps(payload, ensure_ascii=False).encode() if isinstance(payload, (dict, list)) else payload
        self.send_response(status)
        self.send_header('Content-Type', content_type)
        self.send_header('Content-Length', str(len(data)))
        self.send_header('Cache-Control', 'no-store')
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('X-Frame-Options', 'DENY')
        self.send_header('Referrer-Policy', 'no-referrer')
        self.send_header('Content-Security-Policy', f"default-src 'none'; script-src 'nonce-{TOKEN}'; style-src 'nonce-{TOKEN}'; style-src-attr 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; form-action 'self'; frame-ancestors 'none'; base-uri 'none'")
        for name, value in (extra or {}).items():
            self.send_header(name, value)
        self.end_headers()
        self.wfile.write(data)

    def local(self):
        port = self.server.server_port
        return self.headers.get('Host') in {f'127.0.0.1:{port}', f'localhost:{port}'}

    def do_GET(self):
        if not self.local():
            return self.send({'error': 'Acesso permitido somente pelo endereço local.'}, 403)
        if self.path == '/':
            return self.send(PAGINA.replace('__TOKEN__', TOKEN).replace('__NONCE__', TOKEN).encode(),
                             content_type='text/html; charset=utf-8')
        if self.path == '/api/health':
            return self.send({'app': APP, 'version': 1})
        if self.path == '/api/state':
            with LOCK:
                atualizar_pendentes()
                limpar_enviados()
                incluir_etiquetas_soltas()
                codigos_shopee()
                return self.send(com_embalagens(STATE))
        self.send({'error': 'Página não encontrada.'}, 404)

    def do_POST(self):
        origin = self.headers.get('Origin')
        port = self.server.server_port
        if (not self.local() or self.headers.get('X-Session-Token') != TOKEN or
                (origin and origin not in {f'http://127.0.0.1:{port}', f'http://localhost:{port}'})):
            return self.send({'error': 'Sessão inválida. Reabra a página local.'}, 403)
        if self.headers.get_content_type() != 'application/json':
            return self.send({'error': 'Formato de requisição inválido.'}, 415)
        try:
            size = int(self.headers.get('Content-Length', '0'))
            if not 0 < size <= 44 * 1024 * 1024:
                return self.send({'error': 'Envio muito grande. Importe menos arquivos por vez.'}, 413)
            self.connection.settimeout(240)
            data = json.loads(self.rfile.read(size))
            if not isinstance(data, dict):
                raise ValueError('Requisição inválida.')
            with LOCK:
                result = self.process(data)
            if isinstance(result, bytes):
                name = datetime.now(ZoneInfo('America/Sao_Paulo')).strftime('Checklist-separacao-%Y-%m-%d-%H%M%S.pdf')
                return self.send(result, content_type='application/pdf',
                                 extra={'Content-Disposition': f'attachment; filename="{name}"', 'X-Filename': name})
            self.send(result)
        except subprocess.TimeoutExpired:
            self.send({'error': 'A leitura excedeu 3 minutos. Exporte um lote menor e tente novamente.'}, 422)
        except (ErroImportacao, ValueError, TypeError, KeyError, binascii.Error) as exc:
            self.send({'error': str(exc) or 'Dados inválidos. Confira o arquivo enviado.'}, 422)
        except Exception:
            self.send({'error': 'Não foi possível concluir. Os dados anteriores foram preservados. Tente um lote menor ou reinicie o aplicativo.'}, 500)

    def process(self, data):
        if self.path == '/api/import':
            arquivos = data.get('files')
            if not isinstance(arquivos, list) or not 1 <= len(arquivos) <= 10:
                raise ErroImportacao('Selecione entre 1 e 10 planilhas XLSX.')
            novos, avisos, nomes, canceladas, pendentes, vendas, pesos, despachados = [], [], [], set(CANCELADAS), [], [], {}, {}
            for arquivo in arquivos:
                nome = Path(str(arquivo['name'])).name
                if not nome.lower().endswith('.xlsx'):
                    raise ErroImportacao('Somente arquivos XLSX são aceitos.')
                documento = extrair_xlsx(base64.b64decode(arquivo['data'], validate=True))
                itens, alertas = importar_documento(documento, nome, canceladas, pendentes, vendas, pesos, despachados)
                novos.extend(itens)
                avisos.extend(alertas)
                nomes.append(nome)
            juntos, repetidos = mesclar(STATE['items'], novos, canceladas)
            if len(juntos) > 5000:
                raise ErroImportacao('Limite de 5.000 itens por lote. Exporte um relatório menor.')
            antes = {i['id'] for i in STATE['items']}
            adicionados = sum(i['id'] not in antes for i in juntos)
            # Atualização atômica: falha em qualquer arquivo não muda o lote existente.
            CANCELADAS.update(canceladas)
            no_lote = {i['id'] for i in juntos}
            pend = {i['id']: i for i in PENDENTES + pendentes if i['id'] not in no_lote and chave_item(i) not in canceladas}
            PENDENTES[:] = pend.values()
            prefixos = [f"{i['channel']}: pedido {i['order']} ainda não liberado" for i in juntos]
            STATE['warnings'] = [w for w in STATE['warnings'] if not any(w.startswith(p) for p in prefixos)]
            avisos += [f"{aviso_pendente(i)}: {nome_curto(i['buyer'])}, {i['status']}. Entra sozinho quando a etiqueta for impressa."
                       for i in PENDENTES]
            STATE.update(items=juntos, files=list(dict.fromkeys(STATE['files'] + nomes)),
                         warnings=sorted(dict.fromkeys(STATE['warnings'] + avisos), key=lambda a: not a.startswith('CANCELADA')))
            # 10/12/2026: a planilha diz que já saiu (A caminho, Entregue...): marca o pacote do lote como despachado
            for i in STATE['items']:
                st = despachados.get(i.get('code')) or despachados.get(i.get('order'))
                if st and not i.get('enviado'):
                    i.update(enviado=time.time(), enviado_status=st)
            atualizar_pendentes()
            guardar_lote()
            embalagem.registrar_planilha(pesos)
            return dict(com_embalagens(STATE), added=adicionados, duplicates=repetidos, sales=vendas)
        if self.path == '/api/match':
            return {'ids': selecionar_codigo(STATE['items'], str(data.get('code', '')))}
        if self.path == '/api/sincronizar':
            # 10/12/2026: a separação usa só a planilha e a impressão. A lista da extensão é da conta logada no
            # navegador e marcava como enviado pedido de outra conta (Rabisk) que ainda não tinha saído.
            if not USAR_LISTA_DA_LOJA:
                return {'liberados': 0, 'zerado': False, 'aguardando': 0, 'ignorado': 'separação usa planilha e impressão'}
            return sincronizar(data)
        if self.path == '/api/embalagens':
            if 'lista' in data:
                embalagem.guardar_embalagens(data['lista'], data.get('quando_nao_cabe'), data.get('regras'))
            return embalagem.cadastro()
        if self.path == '/api/imagem':
            # imagem própria de uma embalagem: {numero, png (base64)}; png null volta para a imagem que já vem
            try:
                dado = None if data.get('png') is None else base64.b64decode(str(data['png']).split(',')[-1], validate=True)
                embalagem.guardar_imagem(data.get('numero'), dado)
            except binascii.Error:
                raise ErroImportacao('Imagem inválida.')
            except ValueError as erro:
                raise ErroImportacao(str(erro))
            return embalagem.cadastro()
        if self.path == '/api/medida':
            # medida feita por vocês na tela: comprimento, largura e altura de 1 unidade (cm) e, se souber, o peso (kg)
            if not isinstance(data.get('chave'), str) or not data['chave']:
                raise ErroImportacao('Produto não informado.')
            nome = str(data.get('nome') or '')
            if data.get('medidas') is not None:
                embalagem.registrar(data['chave'][:120], 'medida', peso=data.get('peso'), medidas=data['medidas'], nome=nome)
            else:
                numeros = {e['numero'] for e in embalagem.carregar_embalagens()}
                if data.get('embalagem') not in numeros:
                    raise ErroImportacao('Informe as medidas do produto.')
                embalagem.registrar(data['chave'][:120], 'escolha', embalagem=data['embalagem'], nome=nome, qtd=data.get('qtd'))
            return com_embalagens(STATE)
        if self.path == '/api/medidas':
            return medidas_de_fora(data)
        if self.path == '/api/embalado':
            # Bancada de vídeo (07/12/2026): marca o pacote inteiro como embalado com vídeo. Repetir não duplica.
            grupo = str(data.get('group') or '')
            alvo = [i for i in STATE['items'] if (i.get('group') or i['id']) == grupo]
            if not grupo or not alvo:
                raise ErroImportacao('Pacote não está no lote.')
            marca = {k: str(data.get(k) or '')[:300] for k in ('video', 'link', 'operador')}
            marca['quando'] = float(data.get('quando') or time.time())
            for i in alvo:
                i['embalado'] = marca
            guardar_lote()
            return {'ok': True, 'itens': len(alvo)}
        if self.path == '/api/reset':
            CANCELADAS.clear()
            PENDENTES.clear()
            FORA.clear()
            STATE.update(items=[], files=[], warnings=[])
            guardar_lote()
            return {'ok': True}
        if self.path == '/api/pdf':
            codigos_shopee()
            ids = data.get('ids')
            if not isinstance(ids, list) or not ids or not all(isinstance(x, str) for x in ids):
                raise ErroImportacao('Selecione pelo menos um produto.')
            conjunto = set(ids)
            escolhidos = [i for i in STATE['items'] if i['id'] in conjunto]
            if len(escolhidos) != len(conjunto):
                raise ErroImportacao('Seleção desatualizada. Recarregue a página e selecione novamente.')
            parciais = pacotes_parciais(STATE['items'], escolhidos)
            if parciais and data.get('allow_partial') is not True:
                raise ErroImportacao('Seleção parcial de pacote. Selecione todos os itens ou confirme a geração parcial.')
            marcados = {x for x in data.get('marcados') or [] if isinstance(x, str)}  # conferidos e entregues: saem com X
            # 07/12/2026: 'enviado' (sumiu da lista aberta da loja) não marca mais X: o TikTok tira o pedido de
            # 'Para enviar' quando a etiqueta é gerada (vai para 'Aguardando coleta') e o ML também some da aba.
            return gerar_pdf(com_impressa(escolhidos), parciais, nomes_das_etiquetas(), embalagem.embalagens_do_lote(STATE['items']), marcados, modalidades_das_etiquetas(),
                            alertas=[w for w in STATE['warnings'] if w.startswith('CANCELADA')])
        raise ErroImportacao('Operação não reconhecida.')


def vigiar_pai(pai):
    # Aberto pela ponte: se a ponte morrer (o pai vira o launchd), sai junto em vez de ficar órfão.
    import time
    while True:
        time.sleep(3)
        if os.getppid() != pai:
            os._exit(0)


class Servidor(ThreadingHTTPServer):
    """ThreadingHTTPServer sem a consulta de DNS do nome da máquina (socket.getfqdn) ao abrir a porta.

    03/12/2026: no Mac do GitHub essa consulta levou ~35 s, e a porta só passa a escutar depois dela;
    em Mac com DNS lento a separação demorava o mesmo para abrir. Só escutamos em 127.0.0.1.
    """

    def server_bind(self):
        socketserver.TCPServer.server_bind(self)
        self.server_name, self.server_port = self.server_address[:2]


def main():
    parser = argparse.ArgumentParser(description='Checklist de separação local')
    parser.add_argument('--port', type=int, default=9175)
    parser.add_argument('--no-browser', action='store_true')
    args = parser.parse_args()
    url = f'http://127.0.0.1:{args.port}'
    try:
        with urlopen(url + '/api/health', timeout=2) as resposta:
            ativo = json.load(resposta).get('app') == APP
    except (URLError, OSError, ValueError):
        ativo = False
    if ativo:
        print('A tela já está aberta. Reabrindo no navegador: ' + url)
        if not args.no_browser:
            webbrowser.open(url)
        return
    try:
        server = Servidor(('127.0.0.1', args.port), Handler)
    except OSError:
        print(f'A porta {args.port} está ocupada por outro programa. Execute com --port 9176.')
        raise SystemExit(1)
    carregar_lote()
    if os.environ.get('SEPARACAO_TOKEN'):
        threading.Thread(target=vigiar_pai, args=(os.getppid(),), daemon=True).start()
    print(f'\nSeparação de pedidos: {url}\n')
    print('Mantenha esta janela aberta enquanto usa a tela. Para encerrar, pressione Control+C.\n', flush=True)
    if not args.no_browser:
        threading.Timer(.4, lambda: webbrowser.open(url)).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print('\nAplicativo encerrado. Os arquivos originais não foram alterados.')
    finally:
        server.server_close()


if __name__ == '__main__':
    main()
