"""Checklist A4 com paginação legível, sem alterar as quantidades comerciais."""
from collections import Counter
from datetime import datetime
from io import BytesIO
from pathlib import Path
from xml.sax.saxutils import escape
from zoneinfo import ZoneInfo

from pedidos import chave_produto, finais_unicos, normalizar, secoes_separacao
from reportlab.lib import colors
from reportlab.lib.enums import TA_CENTER, TA_RIGHT
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import Flowable, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

# Margens: folga dos lados para a impressora não cortar; em cima e embaixo só o que ela precisa,
# com cabeçalho e rodapé de uma linha, para caber mais pacotes por folha.
LADO = 12 * mm
TOPO = 9 * mm
RODAPE = 7 * mm
BASE = 12 * mm


INK = colors.HexColor('#172B35')
MUTED = colors.HexColor('#465D67')
LINE = colors.HexColor('#CCD5D9')


def fontes():
    pasta = Path('/System/Library/Fonts/Supplemental')
    if (pasta / 'Arial.ttf').exists():
        if 'Checklist' not in pdfmetrics.getRegisteredFontNames():
            pdfmetrics.registerFont(TTFont('Checklist', str(pasta / 'Arial.ttf')))
            pdfmetrics.registerFont(TTFont('Checklist-Bold', str(pasta / 'Arial Bold.ttf')))
            pdfmetrics.registerFontFamily('Checklist', normal='Checklist', bold='Checklist-Bold')
        return 'Checklist', 'Checklist-Bold'
    return 'Helvetica', 'Helvetica-Bold'


class Check(Flowable):
    def __init__(self):
        super().__init__()
        self.width = self.height = 11

    def draw(self):
        self.canv.setStrokeColor(INK)
        self.canv.setLineWidth(.8)
        self.canv.rect(0, 0, 11, 11, stroke=1, fill=0)


def gerar_pdf(itens, parciais=(), nomes=None):
    if len({(i['group'], i.get('final')) for i in itens if i.get('final')}) != len({i.get('final') for i in itens if i.get('final')}):
        itens = finais_unicos([dict(i) for i in itens])
    if not itens:
        raise ValueError('Selecione pelo menos um produto.')
    secoes = secoes_separacao(itens)
    itens = [i for _, _, lista in secoes for i in lista]
    normal, negrito = fontes()
    estilo = ParagraphStyle('body', fontName=normal, fontSize=8.5, leading=10.5, textColor=INK)
    pequeno = ParagraphStyle('small', parent=estilo, fontSize=7.1, leading=8.8, textColor=MUTED)
    numero = ParagraphStyle('quantity', parent=estilo, fontName=negrito, fontSize=13, leading=15, alignment=TA_CENTER)
    cabecalho = ParagraphStyle('head', parent=pequeno, fontName=negrito, fontSize=7.5, leading=9, textColor=colors.white)
    cabecalho_c = ParagraphStyle('headc', parent=cabecalho, fontSize=6.6, leading=7.8, alignment=TA_CENTER)
    destaque = ParagraphStyle('final', parent=numero, fontSize=17, leading=19)
    ordem_est = ParagraphStyle('order', parent=pequeno, fontSize=6.5, leading=7.5, alignment=TA_CENTER)
    cod_est = ParagraphStyle('nocode', parent=pequeno, alignment=TA_CENTER)
    nome_est = ParagraphStyle('name', parent=estilo, fontName=negrito, fontSize=10, leading=11.5)
    p = lambda text, style=estilo: Paragraph(text, style)
    seguro = lambda text: escape(' '.join(str(text).split()))
    grupos = Counter(i['group'] for i in itens)
    indices = {key: n for n, key in enumerate(grupos, 1)}
    agora = datetime.now(ZoneInfo('America/Sao_Paulo'))
    plataformas = ' e '.join(dict.fromkeys(i['channel'] for i in itens))
    hoje_iso = agora.date().isoformat()

    def despacho(item):
        data = item.get('ship_date') or ''
        if not data:
            return 'Despacho: confira o prazo'
        if item.get('ship_late') or data < hoje_iso:
            return '<b>DESPACHO ATRASADO</b>'
        return 'Despachar: <b>hoje</b>' if data == hoje_iso else f'Despachar: {data[8:]}/{data[5:7]}'
    so_hoje = all(i.get('ship_date') and (i.get('ship_late') or i['ship_date'] <= hoje_iso) for i in itens)
    direita = ParagraphStyle('right', parent=estilo, alignment=TA_RIGHT)
    plural = lambda n, um, varios: f'{n} {um if n == 1 else varios}'
    largura = A4[0] - 2 * LADO
    topo = Table([[p(f'<font name="{negrito}" size="11">Separação e conferência</font>  {"Despacho de hoje, " if so_hoje else ""}{agora:%d/%m/%Y}'),
                   p(f'<b>{plural(len(grupos), "pacote", "pacotes")} · {plural(len(itens), "item", "itens")} · '
                     f'{plural(sum(i["quantity"] for i in itens), "unidade", "unidades")}</b>', direita)]],
                 colWidths=[largura * .62, largura * .38], hAlign='LEFT')
    topo.setStyle(TableStyle([('LEFTPADDING', (0, 0), (-1, -1), 0), ('RIGHTPADDING', (0, 0), (-1, -1), 0),
                              ('VALIGN', (0, 0), (-1, -1), 'MIDDLE'), ('TOPPADDING', (0, 0), (-1, -1), 0), ('BOTTOMPADDING', (0, 0), (-1, -1), 4)]))
    historia = [topo]
    if parciais:
        historia += [p(f'<b>SELEÇÃO PARCIAL: {len(parciais)} pacote(s) com produtos não incluídos neste checklist.</b>', estilo), Spacer(1, 7)]
    # Por plataforma e, dentro dela, uma seção por produto (mesmo SKU), da maior quantidade para a menor. Uma linha por produto; o pacote (final, nome e conferências) ocupa as linhas de todos os produtos dele.
    mistos = [i for _, chave, lista in secoes if chave is None for i in lista]
    abre = {id(lista[0]): (chave, lista) for _, chave, lista in secoes}  # 1º item de cada seção
    canal_atual = None
    canal_est = ParagraphStyle('channel', parent=estilo, fontName=negrito, fontSize=11.5, leading=14, textColor=colors.white)
    canal_tot = ParagraphStyle('chtot', parent=canal_est, alignment=TA_RIGHT)
    titulo_sec = ParagraphStyle('section', parent=estilo, fontName=negrito, fontSize=10, leading=12)
    total_sec = ParagraphStyle('sectot', parent=titulo_sec, alignment=TA_RIGHT)
    dados = [[p('Final na etiqueta', cabecalho_c), p('Destinatário / etiqueta', cabecalho), p('Produto', cabecalho),
              p('Qtd.', cabecalho_c), p('Separado e embalado', cabecalho_c), p('Despa-<br/>chado', cabecalho_c)]]
    comandos = [('BACKGROUND', (0, 0), (-1, 0), INK), ('VALIGN', (0, 0), (-1, -1), 'MIDDLE'),
                ('LEFTPADDING', (0, 0), (-1, -1), 5), ('RIGHTPADDING', (0, 0), (-1, -1), 5),
                ('TOPPADDING', (0, 0), (-1, -1), 4), ('BOTTOMPADDING', (0, 0), (-1, -1), 4),
                ('ALIGN', (0, 0), (0, -1), 'CENTER'), ('ALIGN', (3, 0), (-1, -1), 'CENTER')]
    inicio = {}
    for item in itens:
        novo_canal = item['channel'] != canal_atual
        if novo_canal:
            canal_atual = item['channel']
            do_canal = [i for i in itens if i['channel'] == canal_atual]
            dados.append([p(seguro(canal_atual), canal_est), '',
                          p(f'{plural(sum(i["quantity"] for i in do_canal), "unidade", "unidades")} '
                            f'<font name="{normal}" size="8">em {plural(len({i["group"] for i in do_canal}), "pacote", "pacotes")}</font>', canal_tot), '', '', ''])
            c = len(dados) - 1
            comandos += [('SPAN', (0, c), (1, c)), ('SPAN', (2, c), (5, c)), ('BACKGROUND', (0, c), (-1, c), colors.HexColor('#3F5A66'))]
        if id(item) in abre:
            produto, lista = abre[id(item)]
            un, pac = sum(i['quantity'] for i in lista), len({i['group'] for i in lista})
            if produto is None:
                nome, total = 'Pacotes com produtos diferentes', plural(pac, 'pacote', 'pacotes')
            else:
                # o título que mais aparece; o mesmo SKU pode ter anúncios com nomes diferentes
                nome = Counter(i['title'] for i in lista).most_common(1)[0][0]
                ref = lista[0]['sku'] or lista[0]['variation'] or lista[0]['product_id']
                nome = f'{seguro(nome)} <font name="{normal}" size="7.5" color="#465D67">{seguro(("SKU " if lista[0]["sku"] else "") + (ref or ""))}</font>'
                total = f'{plural(un, "unidade", "unidades")} <font name="{normal}" size="7.5">em {plural(pac, "pacote", "pacotes")}</font>'
                extra = sum(i['quantity'] for i in mistos if i['channel'] == item['channel'] and chave_produto(i) == produto)
                if extra:
                    total += f'<br/><font name="{normal}" size="7">mais {extra} no fim, com outros produtos</font>'
            dados.append([p(nome, titulo_sec), '', '', p(total, total_sec), '', ''])
            c = len(dados) - 1
            comandos += [('SPAN', (0, c), (2, c)), ('SPAN', (3, c), (5, c)), ('BACKGROUND', (0, c), (-1, c), colors.HexColor('#D5DEE2')),
                         ('NOSPLIT', (0, c - 1 if novo_canal else c), (-1, c + 1))]
        chave = item['group']
        primeira = chave not in inicio
        if primeira:
            inicio[chave] = len(dados)
            # o código inteiro, com o mesmo destaque da etiqueta impressa
            codigo = item['code'] or 'SEM CÓDIGO'
            final = item.get('final') or ''
            marcado = (f'{seguro(codigo[:-len(final)])}<b>{final}</b>' if final and codigo.endswith(final) else f'<b>{seguro(codigo)}</b>')
            extra = f' · <b>{grupos[chave]} produtos</b>' if grupos[chave] > 1 else ''
            if chave in parciais:
                extra += '<br/><b>PACOTE INCOMPLETO</b>'
            celula = [p(f'{indices[chave]:02d}', ordem_est), p(f'<font size="{min(17, 92 / max(len(final), 1)):.1f}">{final}</font>' if final else 'ver<br/>código', destaque if final else cod_est)]
            # em destaque, o nome como está impresso na etiqueta; o comprador só aparece se for outra pessoa
            impresso = (nomes or {}).get(item['code'], '')
            comprador = item['buyer'] or ''
            if impresso and comprador and normalizar(impresso) != normalizar(comprador):
                extra += f'<br/>Comprador: {seguro(comprador)}'
            rotulo = [p(seguro(impresso or comprador or 'Destinatário não informado'), nome_est),
                      p(f'{seguro(item["channel"])} {"envio" if item["channel"] == "Mercado Livre" else "rastreio"} {marcado}<br/>'
                        f'{despacho(item)}{extra}', pequeno)]
        else:
            celula, rotulo = '', ''
        referencia = ('SKU: ' + item['sku'] if item['sku'] else
                      ('Anúncio: ' if item['channel'] == 'Mercado Livre' else 'ID SKU: ') + (item['product_id'] or 'não informado'))
        detalhe = ' · '.join(x for x in (seguro(item['variation']) if item['variation'] else '', seguro(referencia)) if x)
        dados.append([celula, rotulo, [p(seguro(item['title'])), p(detalhe, pequeno)], p(str(item['quantity']), numero), Check(), Check()])
        linha = len(dados) - 1
        if indices[chave] % 2:
            comandos.append(('BACKGROUND', (0, linha), (-1, linha), colors.HexColor('#F1F5F6')))
        comandos.append(('LINEABOVE', (0 if primeira else 2, linha), (-1, linha), .6 if primeira else .25, LINE))
    for chave, a in inicio.items():
        b = a + grupos[chave] - 1
        # o reportlab não divide célula mesclada entre páginas: só mescla e segura junto pacote que cabe na folha
        if 1 < grupos[chave] <= 10:
            comandos += [('SPAN', (0, a), (0, b)), ('SPAN', (1, a), (1, b)), ('NOSPLIT', (0, a), (-1, b))]
    tabela = Table(dados, colWidths=[66, 158, largura - 66 - 158 - 32 - 50 - 40, 32, 50, 40], repeatRows=1, hAlign='LEFT')
    tabela.setStyle(TableStyle(comandos))
    historia += [tabela, Spacer(1, 6), p('Separado e embalado por: ____________________ &nbsp; Despachado por: ____________________ &nbsp; Hora: ________', pequeno)]

    def rodape(canvas, doc):
        canvas.setStrokeColor(LINE)
        canvas.line(LADO, RODAPE + 3 * mm, A4[0] - LADO, RODAPE + 3 * mm)
        canvas.setFillColor(MUTED)
        canvas.setFont(normal, 6)
        canvas.drawString(LADO, RODAPE, f'Gerado em {agora:%d/%m/%Y %H:%M}. O número grande é o mesmo da etiqueta impressa. Kit conta como 1 unidade.')
        canvas.drawRightString(A4[0] - LADO, RODAPE, f'Página {doc.page}')

    buffer = BytesIO()
    doc = SimpleDocTemplate(buffer, pagesize=A4, rightMargin=LADO - 6, leftMargin=LADO - 6,  # o quadro do reportlab já tem 6 pontos por dentro
                           
                            topMargin=TOPO, bottomMargin=BASE, title='Checklist de separação', author='')
    doc.build(historia, onFirstPage=rodape, onLaterPages=rodape)
    return buffer.getvalue()
