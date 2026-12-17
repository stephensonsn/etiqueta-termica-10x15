"""Importação local via Docling e normalização dos dois relatórios de vendas."""
from collections import Counter
from datetime import date, datetime, timedelta
from decimal import Decimal, InvalidOperation
from functools import lru_cache
from pathlib import Path
import hashlib
import json
import os
import re
import shutil
import subprocess
import tempfile
import unicodedata
import zipfile
from zoneinfo import ZoneInfo


class ErroImportacao(ValueError):
    pass


def normalizar(value):
    text = unicodedata.normalize('NFKD', str(value or ''))
    return ' '.join(''.join(c for c in text if not unicodedata.combining(c)).lower().split())


MESES = {m: n for n, m in enumerate(['janeiro', 'fevereiro', 'marco', 'abril', 'maio', 'junho', 'julho', 'agosto',
                                       'setembro', 'outubro', 'novembro', 'dezembro'], 1)}
SEMANA = ['segunda', 'terca', 'quarta', 'quinta', 'sexta', 'sabado', 'domingo']


def hoje():
    return datetime.now(ZoneInfo('America/Sao_Paulo')).date()


def data_relatorio(documento):
    # O Mercado Livre escreve no topo: "Status das suas vendas em 25 de novembro de 2026, às 09:33 hs."
    textos = [t.get('text', '') for t in documento.get('texts', [])]
    for grade in grades(documento):
        for linha in grade[:10]:
            textos.extend(linha)
    for texto in textos:
        achou = re.search(r'status das suas vendas em (\d{1,2}) de ([a-z]+) de (\d{4})', normalizar(texto))
        if achou and achou[2] in MESES:
            return date(int(achou[3]), MESES[achou[2]], int(achou[1]))
    return None


def hora_prazo(texto):
    # "Despachar: seg 14/dec, antes das 16:00 h" -> '16:00'; sem hora -> ''
    achou = re.search(r'\b([01]?\d|2[0-3])[:h]([0-5]\d)\b', str(texto or ''))
    return f'{int(achou[1]):02d}:{achou[2]}' if achou else ''


def prazo_despacho(texto, base):
    """Lê o prazo de despacho escrito pelo Mercado Livre. Devolve (data ISO ou '', atrasado)."""
    t = normalizar(texto)
    if not t or not base:
        return '', False
    if re.search(r'atras|venceu|expirou', t) and not re.search(r'nao ter atras|evitar atras|sem atras', t):
        return base.isoformat(), True
    if re.search(r'\bhoje\b', t):
        return base.isoformat(), False
    if re.search(r'\bamanha\b', t):
        return (base + timedelta(days=1)).isoformat(), False
    def ajustar(dia, mes):
        alvo = date(base.year, mes, dia)
        return date(base.year + 1, mes, dia) if alvo < base - timedelta(days=60) else alvo
    achou = re.search(r'\b(\d{1,2}) de (' + '|'.join(MESES) + r')\b', t)
    if achou:
        return ajustar(int(achou[1]), MESES[achou[2]]).isoformat(), False
    abrev = {m[:3]: n for m, n in MESES.items()}
    # a etiqueta do Mercado Livre escreve o mês em inglês ("9/dec", "3/feb"): sem isso caía no dia da semana
    abrev.update({'jan': 1, 'feb': 2, 'apr': 4, 'may': 5, 'aug': 8, 'sep': 9, 'oct': 10, 'dec': 12})
    achou = re.search(r'\b(\d{1,2})/(\d{1,2}|' + '|'.join(abrev) + r')\b', t)
    if achou:
        mes = int(achou[2]) if achou[2].isdigit() else abrev[achou[2]]
        if 1 <= mes <= 12:
            return ajustar(int(achou[1]), mes).isoformat(), False
    achou = re.search(r'\b(' + '|'.join(SEMANA) + r'|(?:' + '|'.join(d[:3] for d in SEMANA) + r')(?=\s+\d))\b', t)  # "qui 10/...": abreviado só antes da data
    if achou:
        dia = next(n for n, d in enumerate(SEMANA) if d.startswith(achou[1]))
        return (base + timedelta(days=(dia - base.weekday()) % 7)).isoformat(), False
    return '', False


def grades(documento):
    for tabela in documento.get('tables', []):
        dados = tabela['data']
        if dados['num_rows'] * dados['num_cols'] > 2_000_000:
            raise ErroImportacao('Planilha muito grande. Exporte um lote menor de pedidos.')
        grade = [[''] * dados['num_cols'] for _ in range(dados['num_rows'])]
        for celula in dados['table_cells']:
            grade[celula['start_row_offset_idx']][celula['start_col_offset_idx']] = celula['text'].strip()
        yield grade


@lru_cache(maxsize=1)
def comando_docling():
    caminhos = [os.environ.get('DOCLING_CLI'),
                str(Path.home() / 'DEV/01-Tools/docling/.venv-imep/bin/docling'),
                shutil.which('docling')]
    for caminho in caminhos:
        if caminho and Path(caminho).is_file():
            ajuda = subprocess.run([caminho, '--help'], capture_output=True, text=True, timeout=30)
            # Compatível com o CLI novo (convert) e o CLI antigo.
            return [caminho, 'convert'] if 'convert-remote' in ajuda.stdout else [caminho]
    raise ErroImportacao('Docling não encontrado. Configure DOCLING_CLI com o caminho do executável local.')


def extrair_xlsx_docling(conteudo):
    if len(conteudo) > 12 * 1024 * 1024:
        raise ErroImportacao('Cada planilha pode ter no máximo 12 MB.')
    with tempfile.TemporaryDirectory(prefix='separacao-docling-') as pasta:
        entrada = Path(pasta) / 'entrada.xlsx'
        entrada.write_bytes(conteudo)
        try:
            with zipfile.ZipFile(entrada) as arquivo:
                if '[Content_Types].xml' not in arquivo.namelist():
                    raise ErroImportacao('O arquivo não é uma planilha XLSX válida.')
                if sum(z.file_size for z in arquivo.infolist()) > 120 * 1024 * 1024:
                    raise ErroImportacao('Planilha expandida muito grande. Exporte um lote menor.')
        except zipfile.BadZipFile as exc:
            raise ErroImportacao('XLSX inválido ou corrompido. Exporte novamente a planilha.') from exc
        saida = Path(pasta) / 'extraido'
        resultado = subprocess.run(
            comando_docling() + [str(entrada), '--to', 'json', '--to', 'md', '--output', str(saida)],
            capture_output=True, text=True, timeout=180,
        )
        caminho = saida / 'entrada.json'
        if resultado.returncode or not caminho.exists():
            raise ErroImportacao('O Docling não conseguiu ler a planilha. Verifique se o XLSX abre normalmente e não tem senha.')
        return json.loads(caminho.read_text())

# ---------- leitura do XLSX só com o Python (03/12/2026) ----------
# A separação lia a planilha pelo Docling instalado só neste Mac; no pacote para outros computadores não
# há Docling. O XLSX é um zip de XML: cada aba vira uma grade no mesmo formato que o Docling devolvia
# ({'tables': [{'data': {num_rows, num_cols, table_cells}}]}), e o resto do código não muda.
_NS = '{http://schemas.openxmlformats.org/spreadsheetml/2006/main}'
_NS_REL = '{http://schemas.openxmlformats.org/officeDocument/2006/relationships}'


def _coluna(ref):
    n = 0
    for letra in re.match(r'[A-Z]+', ref).group(0):
        n = n * 26 + ord(letra) - 64
    return n - 1


def _texto_rico(no):
    return ''.join(t.text or '' for t in no.iter(_NS + 't'))


def _numero(valor):
    try:
        d = Decimal(valor)
    except InvalidOperation:
        return valor
    if d == d.to_integral_value():
        return str(int(d))
    return format(d.normalize(), 'f')


def ler_xlsx(conteudo):
    import io
    import xml.etree.ElementTree as ET
    if len(conteudo) > 12 * 1024 * 1024:
        raise ErroImportacao('Cada planilha pode ter no máximo 12 MB.')
    try:
        arquivo = zipfile.ZipFile(io.BytesIO(conteudo))
    except zipfile.BadZipFile as exc:
        raise ErroImportacao('XLSX inválido ou corrompido. Exporte novamente a planilha.') from exc
    with arquivo:
        nomes = set(arquivo.namelist())
        if '[Content_Types].xml' not in nomes or 'xl/workbook.xml' not in nomes:
            raise ErroImportacao('O arquivo não é uma planilha XLSX válida.')
        if sum(z.file_size for z in arquivo.infolist()) > 120 * 1024 * 1024:
            raise ErroImportacao('Planilha expandida muito grande. Exporte um lote menor.')
        try:
            compartilhados = []
            if 'xl/sharedStrings.xml' in nomes:
                raiz = ET.fromstring(arquivo.read('xl/sharedStrings.xml'))
                compartilhados = [_texto_rico(si) for si in raiz.iter(_NS + 'si')]
            alvos = {}
            if 'xl/_rels/workbook.xml.rels' in nomes:
                for r in ET.fromstring(arquivo.read('xl/_rels/workbook.xml.rels')):
                    alvo = r.get('Target', '').lstrip('/')
                    alvos[r.get('Id')] = alvo if alvo.startswith('xl/') else 'xl/' + alvo
            livro = ET.fromstring(arquivo.read('xl/workbook.xml'))
            abas = [alvos.get(a.get(_NS_REL + 'id')) for a in livro.iter(_NS + 'sheet')]
            tabelas = []
            for aba in abas:
                if not aba or aba not in nomes:
                    continue
                celulas = {}
                for c in ET.fromstring(arquivo.read(aba)).iter(_NS + 'c'):
                    ref, tipo = c.get('r'), c.get('t')
                    if not ref:
                        continue
                    v = c.find(_NS + 'v')
                    if tipo == 's' and v is not None:
                        texto = compartilhados[int(v.text)]
                    elif tipo == 'inlineStr':
                        texto = _texto_rico(c)
                    elif v is None or v.text is None:
                        continue
                    elif tipo in ('str', 'e'):
                        texto = v.text
                    elif tipo == 'b':
                        texto = 'TRUE' if v.text == '1' else 'FALSE'
                    else:
                        texto = _numero(v.text)
                    linha = int(re.search(r'\d+', ref).group(0)) - 1
                    celulas[(linha, _coluna(ref))] = texto
                if not celulas:
                    continue
                num_rows = max(l for l, _ in celulas) + 1
                num_cols = max(c for _, c in celulas) + 1
                if num_rows * num_cols > 2_000_000:
                    raise ErroImportacao('Planilha muito grande. Exporte um lote menor de pedidos.')
                tabelas.append({'data': {'num_rows': num_rows, 'num_cols': num_cols, 'table_cells': [
                    {'start_row_offset_idx': l, 'start_col_offset_idx': c, 'text': t} for (l, c), t in celulas.items()]}})
        except (ET.ParseError, KeyError, ValueError, IndexError) as exc:
            raise ErroImportacao('Não consegui ler a planilha. Verifique se o XLSX abre normalmente e não tem senha.') from exc
    return {'tables': tabelas, 'texts': []}


def extrair_xlsx(conteudo):
    # Docling só se for pedido (SEPARACAO_DOCLING=1); o padrão é a leitura própria, que vai em qualquer computador
    if os.environ.get('SEPARACAO_DOCLING') == '1':
        return extrair_xlsx_docling(conteudo)
    return ler_xlsx(conteudo)


def quantidade(valor):
    try:
        numero = Decimal(valor.replace(',', '.'))
        if not numero.is_finite() or numero <= 0 or numero != int(numero):
            raise InvalidOperation
        return int(numero)
    except (InvalidOperation, ValueError):
        raise ErroImportacao(f'Quantidade inválida: {valor!r}. Nenhum item deste arquivo foi importado.')


def peso_kg(valor):
    try:
        n = float(str(valor or '').replace(',', '.'))
        return n if 0 < n < 1000 else None
    except ValueError:
        return None


def chave_item(item):
    # Identidade comercial; não usa arquivo/linha, para reconhecer reimportações.
    return (item['channel'], item['order'], item['package'],
            item['product_id'] or item['sku'] or item['title'], item['variation'])


def chave_pacote(item):
    return item['channel'] + ':' + (item['code'] or item['package'] or item['order'])


def final_visivel(item):
    # A parte do código que a etiqueta imprime em letra grande (mesma regra de web/src/features/fila/agrupar.ts):
    # Mercado Livre = 5 últimos do envio; TikTok = 4 últimos do rastreio; Shopee (Correios, AP123456789BR) = 5 últimos
    # números, os mesmos que a etiqueta destaca.
    digitos = re.sub(r'\D', '', item.get('code') or '')
    return '' if len(digitos) < 8 else digitos[-5:] if item['channel'] in ('Mercado Livre', 'Shopee') else digitos[-4:]


def finais_unicos(itens):
    # O final é a chave para separar: nunca pode servir para dois pacotes do lote. Se bater (ou se um
    # final curto do TikTok for o fim de um código do Mercado Livre), cresce dígito a dígito.
    codigos = {i['group']: re.sub(r'\D', '', i.get('code') or '') for i in itens if final_visivel(i)}
    finais = {}
    for grupo, cod in codigos.items():
        item = next(i for i in itens if i['group'] == grupo)
        n = len(final_visivel(item))
        outros = [c for g, c in codigos.items() if g != grupo]
        while n < len(cod) and any(c.endswith(cod[-n:]) for c in outros):
            n += 1
        # código inteiro igual ao fim de outro: não dá para distinguir pelo número
        finais[grupo] = '' if any(c.endswith(cod[-n:]) for c in outros) else cod[-n:]
    for item in itens:
        item['final'] = finais.get(item.get('group'), '')
    return itens


def completar(item):
    item['final'] = final_visivel(item)
    item['id'] = hashlib.sha256(json.dumps(chave_item(item), ensure_ascii=False).encode()).hexdigest()[:24]
    item['group'] = chave_pacote(item)
    return item


def cancelada(*textos):
    # Venda que não pode mais sair: cancelada, reembolsada ou em devolução ("Venda cancelada. Não envie.").
    return any(re.search(r'cancel|nao envie|reembols|devolu|devolv', normalizar(t)) for t in textos if t)


# A planilha ainda espera um documento; quando a etiqueta sai na ponte, o pedido está liberado.
# 10/12/2026: "Para enviar no dia 14" (você poderá imprimir a etiqueta no dia 14 / a etiqueta estará pronta) também
# espera a etiqueta: fica guardado com o produto e entra sozinho quando ela sair, sem virar item "fora da planilha".
AGUARDA_DOCUMENTO = re.compile(r'emitindo|conhecimento de transporte|ct-e|nota fiscal|nf-e|podera imprimir|etiqueta estara pronta|para enviar no dia|para enviar amanha')


def liberar_pelas_etiquetas(pendentes, etiquetas, base=None):
    """Pedidos que a planilha não liberou, mas cuja etiqueta já foi impressa na ponte.

    etiquetas: código -> {'despachar': texto da etiqueta}. Sem o texto, conta como do dia: a etiqueta
    acabou de sair.
    """
    base = base or hoje()
    saida = []
    for item in pendentes:
        etq = etiquetas.get(item['code'])
        if not etq:
            continue
        data, atraso = prazo_despacho(etq.get('despachar') or '', base)
        saida.append(dict(item, ship_date=data or base.isoformat(), ship_late=atraso,
                          ship_text='Liberado: a etiqueta já foi impressa. ' + (etq.get('despachar') or '')))
    return saida


# Shopee (07/12/2026): exportação "Meus pedidos" do Seller Center. Nomes de coluna em português e inglês,
# porque o arquivo real ainda não foi conferido; coluna faltando vira erro claro, nunca chute.
SHOPEE = {
    'order': ['ID do pedido', 'Order ID'],
    'status': ['Status do pedido', 'Order Status'],
    'tracking': ['Número de rastreamento', 'Tracking Number*', 'Tracking Number'],
    'title': ['Nome do Produto', 'Nome do produto', 'Product Name'],
    'variation': ['Nome da variação', 'Variation Name'],
    'sku': ['Número de referência SKU', 'SKU Reference No.', 'SKU'],
    'quantity': ['Quantidade', 'Quantity'],
    'buyer': ['Nome de usuário (comprador)', 'Username (Buyer)'],
    'receiver': ['Nome do destinatário', 'Receiver Name'],
    'ship_by': ['Data prevista de envio', 'Ship By Date', 'Prazo de envio'],
}


def importar_documento(documento, origem, canceladas=None, pendentes=None, vendas=None, pesos=None, despachados=None):
    # despachados: código do envio e número do pedido -> status, para o que a planilha já dá como saído
    # canceladas: conjunto que recebe a identidade (chave_item) de cada item cancelado da planilha
    # pesos: dicionário que recebe o peso de 1 unidade por produto (TikTok: Weight(kg) ÷ quantidade)
    itens, avisos = [], []
    reconhecidas = 0
    base_ml = data_relatorio(documento)
    for grade in grades(documento):
        for inicio, cabecalho in enumerate(grade[:25]):
            if 'N.º de venda' in cabecalho and 'Título do anúncio' in cabecalho:
                canal = 'Mercado Livre'
                break
            if 'Order ID' in cabecalho and 'Product Name' in cabecalho:
                canal = 'TikTok Shop'
                break
            if 'ID do pedido' in cabecalho and any(c in cabecalho for c in SHOPEE['title']):
                canal = 'Shopee'
                break
        else:
            continue
        reconhecidas += 1
        indices = {}
        for n, nome in enumerate(cabecalho):
            indices.setdefault(nome, n)  # Primeiro campo de Unidades/Estado = venda, não devolução/UF.
        com_prazo = canal != 'Mercado Livre' or 'Descrição do status' in indices
        if not com_prazo:
            avisos.append('Mercado Livre: relatório sem a coluna "Descrição do status"; os prazos de despacho '
                          'não foram lidos e nenhum pacote entra marcado como do dia.')
        elif canal == 'Mercado Livre' and not base_ml:
            avisos.append('Mercado Livre: data do relatório não encontrada; "hoje" foi contado como a data de hoje.')
        if canal == 'Shopee':
            faltam = [SHOPEE[k][0] for k in ('order', 'title', 'quantity', 'status') if not any(c in indices for c in SHOPEE[k])]
        else:
            obrigatorias = (['N.º de venda', 'Título do anúncio', 'Unidades', 'Estado'] if canal == 'Mercado Livre'
                            else ['Order ID', 'Product Name', 'Quantity', 'Order Status'])
            faltam = [c for c in obrigatorias if c not in indices]
        if faltam:
            raise ErroImportacao('Colunas ausentes: ' + ', '.join(faltam))
        pacote = None

        def finalizar_pacote():
            if pacote and pacote['count'] != pacote['expected']:
                raise ErroImportacao(f"Pacote {pacote['order']}: esperado(s) {pacote['expected']} produto(s), "
                                     f"mas foram encontradas {pacote['count']} linhas. Reexporte o relatório completo.")

        for numero_linha, linha in enumerate(grade[inicio + 1:], inicio + 2):
            def obter(nome):
                return linha[indices[nome]].strip() if nome in indices else ''
            def shp(campo):
                return next((obter(c) for c in SHOPEE[campo] if obter(c)), '')
            if not any(v.strip() for v in linha):
                continue
            if linha == cabecalho:
                continue
            if canal == 'Shopee':
                pedido = shp('order')
                if not pedido or not shp('title'):
                    continue  # linha de explicação ou rodapé
                rastreio = shp('tracking')
                item = dict(channel=canal, order=pedido, package='', buyer=shp('receiver') or shp('buyer'), code=rastreio,
                            tracking=rastreio, title=shp('title'), sku=shp('sku'), product_id='', variation=shp('variation'),
                            quantity=quantidade(shp('quantity')), status=shp('status'))
                item.update(comprador=shp('receiver'), nick=shp('buyer'))
                prazo = re.search(r'(\d{4})-(\d{2})-(\d{2})|(\d{2})/(\d{2})/(\d{4})', shp('ship_by'))
                data = (f'{prazo[1]}-{prazo[2]}-{prazo[3]}' if prazo and prazo[1] else f'{prazo[6]}-{prazo[5]}-{prazo[4]}') if prazo else hoje().isoformat()
                item.update(ship_text=shp('ship_by') or 'Shopee: planilha sem prazo; pedido a enviar conta como do dia',
                            ship_date=data, ship_late=data < hoje().isoformat())
            elif canal == 'Mercado Livre':
                titulo, pedido, estado = obter('Título do anúncio'), obter('N.º de venda'), obter('Estado')
                resumo = re.fullmatch(r'Pacote de (\d+) produtos?', estado, re.I)
                if not titulo and resumo:
                    finalizar_pacote()
                    pacote = {'order': pedido, 'buyer': obter('Comprador'), 'code': obter('Identificador do envio'),
                              'tracking': obter('Número de rastreamento'), 'expected': int(resumo[1]), 'count': 0}
                    continue
                if not titulo and pedido.isdigit() and cancelada(estado):
                    finalizar_pacote()  # linha-resumo de pacote cancelado inteiro: os produtos vêm abaixo, cancelados
                    pacote = None
                    continue
                if not titulo or not pedido.isdigit():
                    raise ErroImportacao(f'{origem}: linha de venda não reconhecida ({numero_linha}).')
                codigo, rastreio, comprador = obter('Identificador do envio'), obter('Número de rastreamento'), obter('Comprador')
                herdar = bool(pacote and not codigo and not rastreio and obter('Pacote de diversos produtos') == 'Sim')
                if herdar:
                    pacote['count'] += 1
                    codigo, rastreio, comprador = pacote['code'], pacote['tracking'], pacote['buyer']
                else:
                    finalizar_pacote()
                    pacote = None
                item = dict(channel=canal, order=pedido, package=pacote['order'] if herdar else '',
                            buyer=comprador, code=codigo or rastreio, tracking=rastreio, title=titulo,
                            sku=obter('SKU'), product_id=obter('# de anúncio'), variation=obter('Variação'),
                            quantity=quantidade(obter('Unidades')), status=estado)
                item.update(comprador=comprador, nick='')
                item['ship_text'] = obter('Descrição do status')
                item['ship_date'], item['ship_late'] = prazo_despacho(item['ship_text'], base_ml or hoje())
            else:
                pedido = obter('Order ID')
                if pedido == 'Platform unique order ID.':
                    continue  # Linha de explicações do TikTok.
                if not pedido.isdigit() or not obter('Product Name'):
                    raise ErroImportacao(f'{origem}: pedido inválido na linha {numero_linha}. Preserve os IDs como texto.')
                item = dict(channel=canal, order=pedido, package=obter('Package ID'),
                            buyer=obter('Recipient') or obter('Buyer Username'), code=obter('Tracking ID'),
                            tracking=obter('Tracking ID'), title=obter('Product Name'),
                            sku=obter('Seller SKU'), product_id=obter('SKU ID'), variation=obter('Variation'),
                            quantity=quantidade(obter('Quantity')), status=obter('Order Status'))
                # comprador (nome do CPF) e apelido; buyer é quem recebe (03/12/2026)
                item.update(comprador=obter('CPF Name'), nick=obter('Buyer Username'))
                # O relatório do TikTok não traz prazo: pedido "A ser enviado" sai no dia.
                item.update(ship_text='TikTok: a planilha não traz prazo; pedido a ser enviado conta como do dia',
                            ship_date=hoje().isoformat(), ship_late=False)
                if pesos is not None:
                    peso_linha = peso_kg(obter('Weight(kg)'))
                    if peso_linha and peso_linha > 0:
                        pesos[chave_medida(item)] = (round(peso_linha / item['quantity'], 3), item['title'])
            if vendas is not None and item['code']:  # até a já despachada: serve para achar a etiqueta na Fila
                vendas.append({k: item[k] for k in ('code', 'order', 'package', 'tracking', 'comprador', 'nick')})
            estado_normal = normalizar(item['status'])
            # Exclui status não elegíveis com aviso, nunca como um envio pronto.
            prontos = ['etiqueta impressa', 'pronto para enviar', 'pronto para envio', 'pronto para imprimir',
                       'etiqueta pronta', 'etiqueta pronta para impressao', 'etiqueta pronta para imprimir', 'a ser enviado', 'para enviar', 'aguardando coleta', 'awaiting shipment', 'a enviar', 'to ship', 'pronto para envio']
            # "Está atrasado N dias": o Mercado Livre pede para despachar já; é o mais urgente da lista
            atrasado = canal == 'Mercado Livre' and re.match(r'esta atrasad[oa]\b', estado_normal)
            if atrasado:
                item['ship_date'], item['ship_late'] = item['ship_date'] or (base_ml or hoje()).isoformat(), True
            # TikTok: o pedido pode continuar "A ser enviado" com o cancelamento já pedido noutra coluna
            motivo_tt = '' if canal != 'TikTok Shop' else ' '.join(
                obter(c) for c in ('Order Substatus', 'Cancelation/Return Type', 'Cancel By', 'Cancelled Time'))
            if cancelada(item['status']) or (canal == 'TikTok Shop' and (cancelada(motivo_tt) or obter('Cancelled Time') or obter('Cancel By'))):
                if canceladas is not None:
                    canceladas.add(chave_item(item))
                final = final_visivel(item)
                avisos.append(f"CANCELADA, não separe, não envie: {item['buyer'] or 'sem nome'}, {canal}"
                              f"{', final ' + final if final else ''}, pedido {item['order']}. Se a etiqueta já foi impressa, retire o pacote do envio.")
                continue
            if estado_normal not in prontos and not atrasado:
                if pendentes is not None and item['code'] and AGUARDA_DOCUMENTO.search(
                        estado_normal + ' ' + normalizar(item.get('ship_text'))):
                    pendentes.append(completar(dict(item, source=origem)))
                    continue
                if despachados is not None and re.search(r'a caminho|entregue|em transito|despachad|coletad|enviad|no ponto|na agencia', estado_normal):
                    for k in (item['code'], item['order']):
                        if k:
                            despachados[k] = item['status']
                    continue
                avisos.append(f"{canal}: pedido {item['order']} ({item['buyer'] or 'sem nome'}) fora da separação: {item['status'] or 'sem status'}. Confira na loja.")
                continue
            item['source'] = origem
            if not item['code']:
                avisos.append(f"{canal}: pedido {item['order']} sem código de envio/rastreio. Confira manualmente.")
            if canal == 'Mercado Livre' and com_prazo and not item['ship_date']:
                avisos.append(f"Mercado Livre: pedido {item['order']} sem prazo de despacho reconhecido "
                              f"({item['ship_text'] or 'descrição vazia'}). Confira se é para hoje.")
            itens.append(completar(item))
        finalizar_pacote()
    if not reconhecidas:
        raise ErroImportacao('Formato não reconhecido. Use o relatório de vendas do Mercado Livre, de pedidos do TikTok Shop ou de pedidos da Shopee em XLSX.')
    return itens, avisos


PARTICULAS = {'de', 'da', 'do', 'das', 'dos', 'e', 'di', 'del', 'della'}


def nomes_diferentes(a, b):
    """Mesma pessoa quando primeiro e último nome batem (Fernando Lobo = Fernando Henrique Liermann Lobo).
    Com um nome só (apelido), basta uma palavra em comum. Partículas e iniciais não contam."""
    def palavras(t):
        return [p for p in re.split(r'[^a-z0-9]+', normalizar(t or '')) if len(p) >= 3 and p not in PARTICULAS]
    x, y = palavras(a), palavras(b)
    if not x or not y:
        return False
    if len(x) >= 2 and len(y) >= 2:
        return x[0] != y[0] or x[-1] != y[-1]
    return not set(x) & set(y)


def nome_proprio(texto):
    # "CAROLINA DE SOUZA" ou "carolina de souza" -> "Carolina de Souza". Casos em teste/nomes-casos.json
    # (mesma regra de src/endereco/padrao.js e web/src/lib/formato.ts). Grafia mista (McDonald) fica como veio.
    tudo_maiusculo = str(texto or '') == str(texto or '').upper()

    def palavra(p, primeira):
        if p == 'E' and not tudo_maiusculo:
            return p  # pode ser inicial do nome
        if not primeira and p.lower() in PARTICULAS:
            return p.lower()
        if re.fullmatch(r'(?:II|III|IV|VI|VII|VIII)', p, re.I):
            return p.upper()
        if p != p.upper() and p != p.lower():
            return p
        return re.sub(r"(^|[-'’])(\w)", lambda m: m[1] + m[2].upper(), p.lower())
    return ' '.join(palavra(p, n == 0) for n, p in enumerate(str(texto or '').split()))


def chave_produto(item):
    # O que se pega na prateleira: o SKU; sem SKU, o anúncio e a variação.
    sku = (item.get('sku') or '').strip().upper()
    return ('sku', sku) if sku else ('anuncio', item.get('product_id') or normalizar(item.get('title') or ''),
                                     normalizar(item.get('variation') or ''))


def chave_medida(item):
    # chave_produto em texto: guarda o tamanho do produto (embalagem.py) entre um lote e outro
    c = chave_produto(item)
    return ('sku:' + c[1]) if c[0] == 'sku' else 'anuncio:' + '|'.join(str(x) for x in c[1:])


def secoes_separacao(itens):
    """Ordem de separação, sobre o lote inteiro (não importa de qual planilha veio cada pedido).

    Lista de (plataforma, produto ou None, itens): plataforma com mais unidades primeiro; dentro dela,
    mesmo SKU junto, do produto com mais unidades para o com menos; dentro do produto, o pacote com mais
    unidades primeiro. Pacote com produtos diferentes não se divide: vai inteiro para o fim da
    plataforma dele (produto None).
    """
    unidades = lambda lista: sum(i.get('quantity', 0) for i in lista)
    # empate: pelo código, para a ordem não depender de qual planilha entrou primeiro
    ordem = lambda pac: (-unidades(pac), str(pac[0].get('code') or pac[0].get('order')))
    canais = {}
    for i in itens:
        canais.setdefault(i.get('channel'), {}).setdefault(i.get('group'), []).append(i)
    saida = []
    for canal, pacotes in sorted(canais.items(), key=lambda c: (-sum(map(unidades, c[1].values())), str(c[0]))):
        produtos, mistos = {}, []
        for pacote in pacotes.values():
            chaves = {chave_produto(i) for i in pacote}
            if len(chaves) > 1:
                mistos.append(sorted(pacote, key=lambda i: -i.get('quantity', 0)))
            else:
                produtos.setdefault(chaves.pop(), []).append(pacote)
        secoes = []
        for chave, lista in produtos.items():
            lista.sort(key=ordem)
            secoes.append((canal, chave, [i for pac in lista for i in pac]))
        secoes.sort(key=lambda s: (-unidades(s[2]), s[1]))
        if mistos:
            mistos.sort(key=ordem)
            secoes.append((canal, None, [i for pac in mistos for i in pac]))
        saida += secoes
    return saida


def ordenar_separacao(itens):
    return [i for _, _, lista in secoes_separacao(itens) for i in lista]


def mesclar(atuais, novos, canceladas=()):
    # Cancelada sai do lote mesmo que outra planilha (mais velha, em qualquer ordem) ainda a traga como pronta.
    if canceladas:
        atuais = [i for i in atuais if chave_item(i) not in canceladas]
        novos = [i for i in novos if chave_item(i) not in canceladas]
    resultado = {i['id']: dict(i) for i in atuais}  # cópia: erro no meio não altera o lote atual
    duplicados = 0
    for item in novos:
        anterior = resultado.get(item['id'])
        if anterior:
            # Prazo e status mudam de um relatório para o outro ("Etiqueta impressa" vira "Está atrasado"): não conta como divergência.
            # comprador/nick (03/12/2026): lote antigo não tinha; não é divergência
            variaveis = {'source', 'status', 'ship_text', 'ship_date', 'ship_late', 'final', 'comprador', 'nick', 'enviado', 'embalado'}  # final: recalculado no lote; embalado: vem da bancada
            comparar = lambda x: {k: v for k, v in x.items() if k not in variaveis}
            if comparar(anterior) != comparar(item):
                raise ErroImportacao(f"Dados divergentes para o pedido {item['order']}. Inicie um novo lote e importe somente o relatório atualizado.")
            for k in variaveis - {'source', 'final'}:
                if k in item:
                    anterior[k] = item[k]
            duplicados += 1
        else:
            resultado[item['id']] = item
    return ordenar_separacao(finais_unicos(list(resultado.values()))), duplicados


CANAL_DA_LOJA = {'mercadoLivre': 'Mercado Livre', 'tiktok': 'TikTok Shop'}


def ids_do_item(item):
    # Todos os números que a loja pode mostrar para o mesmo pacote: venda, pacote, envio e rastreio.
    return {re.sub(r'\D', '', str(item.get(k) or '')) for k in ('order', 'package', 'code', 'tracking')} - {''}


def saidos_da_loja(itens, canal, abertos):
    # Pacotes (grupos) daquele canal sem nenhum número na lista de pedidos em aberto da loja.
    # Um item que bate mantém o pacote inteiro; outro canal nunca é tocado.
    abertos = {re.sub(r'\D', '', str(x)) for x in abertos} - {''}
    grupo = lambda i: i.get('group') or i['id']
    ficam = {grupo(i) for i in itens if i.get('channel') != canal or ids_do_item(i) & abertos}
    return [i for i in itens if grupo(i) not in ficam]


def selecionar_codigo(itens, texto):
    # Igualdade exata. Não tenta deduzir pelo nome, por parte de um ID ou pelo CEP.
    texto = texto.strip()
    if texto.startswith('LA,'):
        texto = texto[3:]
    if texto.startswith('{'):
        try:
            texto = str(json.loads(texto)['id'])
        except (ValueError, KeyError, TypeError):
            raise ErroImportacao('QR inválido. Digite o código de envio ou rastreio completo.')
    encontrados = [i for i in itens if texto and texto.upper() in
                   {str(i[k]).upper() for k in ['code', 'tracking', 'order', 'package']}]
    grupos = {i['group'] for i in encontrados}
    if not grupos:
        raise ErroImportacao('Código não encontrado nas planilhas importadas. Confira o número completo.')
    if len(grupos) > 1:
        raise ErroImportacao('O código identifica mais de um pacote. Use o envio/rastreio específico e confira a plataforma.')
    return [i['id'] for i in itens if i['group'] in grupos]


def pacotes_parciais(todos, escolhidos):
    total = Counter(i['group'] for i in todos)
    parcial = Counter(i['group'] for i in escolhidos)
    return [g for g, n in parcial.items() if n < total[g]]
