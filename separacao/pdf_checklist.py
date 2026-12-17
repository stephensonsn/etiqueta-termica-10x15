"""Checklist A4 com paginação legível, sem alterar as quantidades comerciais."""
from collections import Counter
from datetime import datetime
from io import BytesIO
import os
import re
from pathlib import Path
from xml.sax.saxutils import escape
from zoneinfo import ZoneInfo

import embalagem
from pedidos import finais_unicos, nome_proprio, nomes_diferentes, normalizar, ordenar_separacao
from reportlab.lib import colors
from reportlab.lib.enums import TA_CENTER, TA_RIGHT
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.lib.utils import ImageReader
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
VERMELHO = colors.HexColor('#B42318')


# Arial do sistema: Mac e Windows (nomes de arquivo diferentes); sem ela, a Helvetica embutida no ReportLab.
ARIAL = [(Path('/System/Library/Fonts/Supplemental/Arial.ttf'), Path('/System/Library/Fonts/Supplemental/Arial Bold.ttf')),
         (Path(os.environ.get('WINDIR', 'C:/Windows')) / 'Fonts' / 'arial.ttf', Path(os.environ.get('WINDIR', 'C:/Windows')) / 'Fonts' / 'arialbd.ttf')]


def fontes():
    for normal, negrito in ARIAL:
        if not (normal.exists() and negrito.exists()):
            continue
        if 'Checklist' not in pdfmetrics.getRegisteredFontNames():
            pdfmetrics.registerFont(TTFont('Checklist', str(normal)))
            pdfmetrics.registerFont(TTFont('Checklist-Bold', str(negrito)))
            pdfmetrics.registerFontFamily('Checklist', normal='Checklist', bold='Checklist-Bold')
        return 'Checklist', 'Checklist-Bold'
    return 'Helvetica', 'Helvetica-Bold'


class Check(Flowable):
    def __init__(self, marcado=False):
        super().__init__()
        self.width = self.height = 11
        self.marcado = marcado

    def draw(self):
        self.canv.setStrokeColor(INK)
        self.canv.setLineWidth(.8)
        self.canv.rect(0, 0, 11, 11, stroke=1, fill=0)
        if self.marcado:  # já conferido e entregue (reimpressão do dia)
            self.canv.setLineWidth(1.3)
            self.canv.lines([(2.2, 2.2, 8.8, 8.8), (2.2, 8.8, 8.8, 2.2)])


class IconeEmbalagem(Flowable):
    """Ícone da embalagem calculada para o pacote, sempre do mesmo tamanho (LADO_IMAGEM pontos, quadrado):
    a imagem 3D do envelope (P, M, G) ou da caixa, ou a que vocês enviaram em Configurações. A caixa que já vem
    não tem letra: a sigla (CX) é escrita por cima. "×N" ao lado quando vai em mais de um volume; caixa sob
    medida leva as medidas embaixo. Sem medida de algum produto: quadro tracejado com "?"."""

    LADO_IMAGEM = 24

    def __init__(self, emb, fonte):
        super().__init__()
        self.emb, self.fonte = emb or {}, fonte
        self.volumes = self.emb.get('volumes') or 1
        self.medidas = self.emb.get('medidas') if not self.emb.get('faltam') else None
        self.width = 46 if self.volumes > 1 else 30
        self.height = (self.LADO_IMAGEM + 1) + (8 if self.medidas else 0)

    def wrap(self, *_):
        return self.width, self.height

    def draw(self):
        c, e = self.canv, self.emb
        base = 8 if self.medidas else 0
        lado = self.LADO_IMAGEM
        c.setStrokeColor(INK)
        c.setFillColor(INK)
        c.setLineWidth(1)
        desconhecida = bool(e.get('faltam')) or not e.get('tipo')
        texto = '?' if desconhecida else str(e.get('sigla') or e.get('numero') or '?')
        dado, sigla_por_cima = (None, True) if desconhecida else embalagem.imagem_da_embalagem(e)
        if dado:
            c.drawImage(ImageReader(BytesIO(dado)), 1, base, lado, lado, mask='auto', preserveAspectRatio=True, anchor='c')
            if sigla_por_cima:
                c.setFillColor(colors.HexColor('#7A3A12'))
                c.setFont(self.fonte, 7 if len(texto) > 1 else 8.5)
                c.drawCentredString(1 + lado * 0.45, base + lado * 0.3, texto)
                c.setFillColor(INK)
        else:
            if desconhecida:
                c.setDash(2, 1.5)
            c.rect(3, base + 3, lado - 4, lado - 6, stroke=1, fill=0)
            c.setDash()
            c.setFont(self.fonte, 8.5 if len(texto) < 2 else 7)
            c.drawCentredString(1 + lado / 2, base + lado / 2 - 3, texto)
        if self.volumes > 1:
            c.setFont(self.fonte, 9)
            c.drawString(lado + 4, base + lado / 2 - 3, f'\u00d7{self.volumes}')
        if self.medidas:
            c.setFont(self.fonte, 6.3)
            c.drawString(0, 1, '\u00d7'.join(str(int(m)) for m in self.medidas))


MODALIDADES = {
    'Flex': 'Flex: entrega feita pela própria loja (motoboy ou entregador parceiro), no mesmo dia ou no seguinte. Separar primeiro.',
    'Turbo': 'Turbo: envio expresso, com o prazo mais curto (entrega em poucas horas). Separar antes de todos.',
}


COR_MODALIDADE = {'Flex': '#172B35', 'Turbo': '#C2410C'}  # Turbo em laranja: prazo mais curto


class SeloModalidade(Flowable):
    """Selo da modalidade na linha do pedido: preenchido, cantos arredondados, letra clara."""

    def __init__(self, m, fonte):
        super().__init__()
        self.m, self.fonte = m, fonte
        self.texto = m.upper()
        self.width = pdfmetrics.stringWidth(self.texto, fonte, 7) + 10
        self.height = 12

    def wrap(self, *_):
        return self.width, self.height

    def draw(self):
        c = self.canv
        c.setFillColor(colors.HexColor(COR_MODALIDADE[self.m]))
        c.roundRect(0, 1, self.width, 10, 3, stroke=0, fill=1)
        c.setFillColor(colors.white)
        c.setFont(self.fonte, 7)
        c.drawCentredString(self.width / 2, 3.6, self.texto)


class TrianguloAlerta(Flowable):
    # Sinal de alerta desenhado (não depende de fonte): triângulo vermelho com "!" branco.
    def __init__(self, lado=11):
        super().__init__()
        self.width = self.height = lado

    def draw(self):
        c, l = self.canv, self.width
        c.setFillColor(VERMELHO)
        caminho = c.beginPath()
        caminho.moveTo(0, 0); caminho.lineTo(l, 0); caminho.lineTo(l / 2, l * .9); caminho.close()
        c.drawPath(caminho, stroke=0, fill=1)
        c.setFillColor(colors.white)
        c.rect(l / 2 - .7, l * .32, 1.4, l * .34, stroke=0, fill=1)
        c.rect(l / 2 - .7, l * .12, 1.4, 1.4, stroke=0, fill=1)


def bloco_canceladas(alertas, largura, estilo, negrito):
    # 09/12/2026: venda cancelada em vermelho no papel. A etiqueta pode já ter saído e o pacote já estar separado:
    # quem confere pelo checklist precisa ver na hora que aquele pacote não pode ser despachado.
    titulo = ParagraphStyle('alerta_t', parent=estilo, fontName=negrito, fontSize=10, leading=12, textColor=VERMELHO)
    linha = ParagraphStyle('alerta_l', parent=estilo, fontSize=8.5, leading=10.5, textColor=VERMELHO)
    curto = lambda a: re.sub(r'^CANCELADA[^:]*:\s*|\s*Se a etiqueta já foi impressa.*$', '', ' '.join(str(a).split()))
    texto = lambda a: escape(curto(a))
    dados = [[TrianguloAlerta(), Paragraph(f'NÃO SEPARE, NÃO ENVIE: {len(alertas)} venda{"s" if len(alertas) != 1 else ""} cancelada{"s" if len(alertas) != 1 else ""}. Se a etiqueta já foi impressa, retire o pacote do envio.', titulo)]]
    dados += [[TrianguloAlerta(9), Paragraph(texto(a), linha)] for a in alertas]
    t = Table(dados, colWidths=[16, largura - 16], hAlign='LEFT')
    t.setStyle(TableStyle([('BOX', (0, 0), (-1, -1), 1.4, VERMELHO), ('BACKGROUND', (0, 0), (-1, -1), colors.HexColor('#FDECEC')),
                           ('LINEBELOW', (0, 0), (-1, -2), .6, colors.HexColor('#F2B8B5')), ('VALIGN', (0, 0), (-1, -1), 'MIDDLE'),
                           ('LEFTPADDING', (0, 0), (-1, -1), 5), ('RIGHTPADDING', (0, 0), (-1, -1), 5),
                           ('TOPPADDING', (0, 0), (-1, -1), 3), ('BOTTOMPADDING', (0, 0), (-1, -1), 3)]))
    return [t, Spacer(1, 7)]


def gerar_pdf(itens, parciais=(), nomes=None, embalagens=None, marcados=(), modalidades=None, alertas=()):
    if len({(i['group'], i.get('final')) for i in itens if i.get('final')}) != len({i.get('final') for i in itens if i.get('final')}):
        itens = finais_unicos([dict(i) for i in itens])
    if not itens:
        raise ValueError('Selecione pelo menos um produto.')
    itens = ordenar_separacao(itens)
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
        # 10/12/2026: etiqueta que já imprime vai hoje; prazo futuro aparece só como "envio até", com a hora
        data = item.get('ship_date') or ''
        hora = item.get('ship_hour') or ''
        ate = f'{data[8:]}/{data[5:7]}' + (f', {hora}' if hora else '') if data else ''
        # 10/12/2026: atraso escrito com a data do prazo perdido. 16/12/2026: só quando a loja diz que atrasou;
        # "hoje" numa planilha da véspera não é atraso (o Mercado Livre passa o prazo para o dia seguinte)
        if item.get('ship_late') and data and data < hoje_iso:
            return f'<font color="#B42318"><b>ATRASADO</b>: prazo era {data[8:]}/{data[5:7]}. Despachar hoje</font>'
        if item.get('ship_late') or (data and data <= hoje_iso):  # vencido conta como hoje (07/12/2026)
            return 'Despachar: <b>hoje</b>' + (f' até {hora}' if hora else '')
        if item.get('impressa'):
            return 'Despachar: <b>hoje</b>' + (f'<br/>Envio até {ate}' if ate else '')
        if not data:
            return 'Despacho: confira o prazo'
        return f'Envio até {ate}<br/><b>Pode ir hoje</b> se a etiqueta já imprime'
    modalidades = modalidades or {}

    def modalidade(item):
        m = modalidades.get(str(item.get('code')))
        return [Spacer(1, 2), SeloModalidade(m, negrito)] if m in MODALIDADES else []
    so_hoje = all(i.get('impressa') or (i.get('ship_date') and (i.get('ship_late') or i['ship_date'] <= hoje_iso)) for i in itens)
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
    if alertas:
        historia += bloco_canceladas(list(alertas), largura, estilo, negrito)
    if parciais:
        historia += [p(f'<b>SELEÇÃO PARCIAL: {len(parciais)} pacote(s) com produtos não incluídos neste checklist.</b>', estilo), Spacer(1, 7)]
    # Faixa por plataforma; dentro dela, produtos iguais (mesmo SKU) juntos, sem título: a descrição já diz. Uma linha por produto; o pacote (final, nome e conferências) ocupa as linhas de todos os produtos dele.
    canal_atual = None
    canal_est = ParagraphStyle('channel', parent=estilo, fontName=negrito, fontSize=11.5, leading=14, textColor=colors.white)
    canal_tot = ParagraphStyle('chtot', parent=canal_est, alignment=TA_RIGHT)
    dados = [[p('Final na etiqueta', cabecalho_c), p('Destinatário / etiqueta', cabecalho), p('Produto', cabecalho),
              p('Qtd.', cabecalho_c), p('Separado e embalado', cabecalho_c), p('Despachado', cabecalho_c)]]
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
            comandos += [('SPAN', (0, c), (1, c)), ('SPAN', (2, c), (5, c)), ('BACKGROUND', (0, c), (-1, c), colors.HexColor('#3F5A66')), ('NOSPLIT', (0, c), (-1, c + 1))]
        chave = item['group']
        primeira = chave not in inicio
        if primeira:
            inicio[chave] = len(dados)
            # o código inteiro, com o mesmo destaque da etiqueta impressa
            codigo = item['code'] or 'SEM CÓDIGO'
            final = item.get('final') or ''
            k = codigo.rfind(final) if final else -1  # Shopee: o final fica antes das letras (AP...56789BR)
            marcado = (f'{seguro(codigo[:k])}<b>{final}</b>{seguro(codigo[k + len(final):])}' if k >= 0 else f'<b>{seguro(codigo)}</b>')
            extra = f' · <b>{grupos[chave]} produtos</b>' if grupos[chave] > 1 else ''
            if chave in parciais:
                extra += '<br/><b>PACOTE INCOMPLETO</b>'
            celula = [p(f'{indices[chave]:02d}', ordem_est), p(f'<font size="{min(17, 92 / max(len(final), 1)):.1f}">{final}</font>' if final else 'ver<br/>código', destaque if final else cod_est)]
            if embalagens is not None:
                celula.append(IconeEmbalagem(embalagens.get(chave), negrito))
            # em destaque, o nome como está impresso na etiqueta; o comprador só aparece se for outra pessoa
            impresso = nome_proprio((nomes or {}).get(item['code'], ''))
            comprador = nome_proprio(item['buyer'])
            if impresso and comprador and nomes_diferentes(impresso, comprador):
                extra += f'<br/>Comprador: {seguro(comprador)}'
            rotulo = [p(seguro(impresso or comprador or 'Destinatário não informado'), nome_est),
                      p(f'{seguro(item["channel"])} {"envio" if item["channel"] == "Mercado Livre" else "rastreio"} {marcado}<br/>'
                        f'{despacho(item)}{extra}', pequeno)] + modalidade(item)
        else:
            celula, rotulo = '', ''
        referencia = ('SKU: ' + item['sku'] if item['sku'] else
                      ('Anúncio: ' if item['channel'] == 'Mercado Livre' else 'ID SKU: ') + (item['product_id'] or 'não informado'))
        detalhe = ' · '.join(x for x in (seguro(item['variation']) if item['variation'] else '', seguro(referencia)) if x)
        dados.append([celula, rotulo, [p(seguro(item['title'])), p(detalhe, pequeno)], p(str(item['quantity']), numero), Check(item.get('id') in marcados), Check(item.get('id') in marcados)])
        linha = len(dados) - 1
        if indices[chave] % 2:
            comandos.append(('BACKGROUND', (0, linha), (-1, linha), colors.HexColor('#F1F5F6')))
        comandos.append(('LINEABOVE', (0 if primeira else 2, linha), (-1, linha), .6 if primeira else .25, LINE))
    for chave, a in inicio.items():
        b = a + grupos[chave] - 1
        # o reportlab não divide célula mesclada entre páginas: só mescla e segura junto pacote que cabe na folha
        if 1 < grupos[chave] <= 10:
            comandos += [('SPAN', (0, a), (0, b)), ('SPAN', (1, a), (1, b)), ('NOSPLIT', (0, a), (-1, b))]
    tabela = Table(dados, colWidths=[66, 158, largura - 66 - 158 - 32 - 56 - 56, 32, 56, 56], repeatRows=1, hAlign='LEFT')
    # linhas verticais: separam a conferência de "Separado e embalado" da de "Despachado" (a faixa da
    # plataforma não é cortada: as duas colunas dela são uma célula só)
    faixas = {c[1][1] for c in comandos if c[0] == 'SPAN' and c[1][0] == 2}
    for linha in range(1, len(dados)):
        if linha not in faixas:
            comandos += [('LINEBEFORE', (4, linha), (4, linha), .9, MUTED), ('LINEBEFORE', (5, linha), (5, linha), 1.4, INK)]
    comandos += [('LINEBEFORE', (4, 0), (5, 0), .9, colors.white), ('BOX', (0, 0), (-1, -1), .6, MUTED)]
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
