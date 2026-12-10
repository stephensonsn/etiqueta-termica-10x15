import copy
from datetime import date
import os
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from pedidos import (ErroImportacao, chave_item, finais_unicos, liberar_pelas_etiquetas, nome_proprio, ordenar_separacao, secoes_separacao, extrair_xlsx, importar_documento, mesclar,
                     pacotes_parciais, quantidade, selecionar_codigo, grades)
from pdf_checklist import gerar_pdf


ML = ['N.º de venda', 'Estado', 'Pacote de diversos produtos', 'Unidades',
      'Título do anúncio', 'Variação', 'SKU', '# de anúncio', 'Comprador',
      'Identificador do envio', 'Número de rastreamento', 'Unidades']
TT = ['Order ID', 'Package ID', 'Order Status', 'Product Name', 'Variation',
      'Seller SKU', 'SKU ID', 'Quantity', 'Recipient', 'Tracking ID']


def documento(linhas):
    return {'tables': [{'data': {'num_rows': len(linhas), 'num_cols': len(linhas[0]),
            'table_cells': [{'start_row_offset_idx': r, 'start_col_offset_idx': c, 'text': v}
                            for r, linha in enumerate(linhas) for c, v in enumerate(linha)]}}]}


def pacote_ml():
    return documento([ML,
        ['200000000000001', 'Pacote de 2 produtos', '', '', '', '', '', '', 'Cliente Exemplo', '48000000001', 'MEL48000000001FMDOF01', ''],
        ['200000000000002', 'Etiqueta impressa', 'Sim', '1.0', 'Kit 3 brinquedos', 'Azul', 'KIT3', 'MLB001', '', '', '', '99'],
        ['200000000000003', 'Etiqueta impressa', 'Sim', '2.0', 'Carrinho', 'Verde', 'CAR1', 'MLB002', '', '', '', '99'],
        ['200000000000004', 'Etiqueta impressa', 'Não', '1.0', 'Bola', 'Rosa', 'BOLA', 'MLB003', 'Outra Cliente', '48000000002', 'MEL48000000002FMDOF01', '99']])


def tiktok():
    return documento([TT, ['Platform unique order ID.'] + [''] * 9,
        ['587000000000000001', '1220000000000000001', 'A ser enviado', 'Brinquedo <A> & B', 'Azul', '',
         '1738000000000000001', '1', 'Cliente Teste', '3320000000001']])


class TestPedidos(unittest.TestCase):
    def test_pedido_de_cada_envio_para_a_busca_da_fila(self):
        vendas = []
        importar_documento(pacote_ml(), 'a.xlsx', vendas=vendas)
        importar_documento(tiktok(), 'b.xlsx', vendas=vendas)
        self.assertEqual([(v['code'], v['order'], v['package']) for v in vendas], [
            ('48000000001', '200000000000002', '200000000000001'), ('48000000001', '200000000000003', '200000000000001'),
            ('48000000002', '200000000000004', ''), ('3320000000001', '587000000000000001', '1220000000000000001')])

    def test_ml_pack_e_coluna_unidades_correta(self):
        itens, avisos = importar_documento(pacote_ml(), 'ml.xlsx')
        self.assertEqual(len(itens), 3)
        self.assertEqual([i['quantity'] for i in itens], [1, 2, 1])
        self.assertEqual(itens[0]['group'], itens[1]['group'])
        self.assertNotEqual(itens[1]['group'], itens[2]['group'])
        self.assertEqual(itens[1]['buyer'], 'Cliente Exemplo')
        self.assertEqual(itens[2]['buyer'], 'Outra Cliente')
        self.assertEqual(len(avisos), 1)  # só o aviso de relatório sem prazo de despacho
        self.assertIn('Descrição do status', avisos[0])

    def test_tiktok_ignora_descricao_preserva_ids(self):
        itens, avisos = importar_documento(tiktok(), 'tt.xlsx')
        self.assertEqual(len(itens), 1)
        self.assertEqual(itens[0]['order'], '587000000000000001')
        self.assertEqual(itens[0]['product_id'], '1738000000000000001')
        self.assertEqual(itens[0]['channel'], 'TikTok Shop')
        self.assertEqual(avisos, [])

    def test_final_igual_ao_da_etiqueta(self):
        ml, _ = importar_documento(pacote_ml(), 'ml.xlsx')
        tt, _ = importar_documento(tiktok(), 'tt.xlsx')
        self.assertEqual([i['final'] for i in ml + tt], ['00001', '00001', '00002', '0001'])

    def test_final_nunca_repete_no_lote(self):
        def it(canal, code):
            return dict(channel=canal, code=code, group=canal + code, id=code)
        lote = [it('TikTok Shop', '3320196502525'), it('TikTok Shop', '3320196412525'),
                it('Mercado Livre', '48680402525'), it('Mercado Livre', '48680450558'), it('TikTok Shop', '')]
        finais = [i['final'] for i in finais_unicos(lote)]
        usados = [f for f in finais if f]
        self.assertEqual(len(usados), len(set(usados)))
        for i in lote:
            for j in lote:
                if i is not j and i['final']:
                    self.assertFalse(j['code'].endswith(i['final']))
        self.assertEqual(finais[3:], ['50558', ''])  # quem não bate continua igual à letra grande da etiqueta
        # reimportar depois que o final cresceu não vira "dados divergentes"
        a, _ = importar_documento(tiktok(), 'tt.xlsx')
        b = [dict(a[0], id='x', order='1', code='4440000000001', group='TikTok Shop:4440000000001')]
        final, _ = mesclar(a, b)
        self.assertTrue(mesclar(final, copy.deepcopy(a))[1])
        self.assertTrue(gerar_pdf(a, (), {a[0]['code']: 'Outro Nome'}).startswith(b'%PDF'))

    def test_atrasado_entra_no_checklist(self):
        antes, _ = importar_documento(pacote_ml(), 'ml.xlsx')
        doc = pacote_ml()
        for cell in doc['tables'][0]['data']['table_cells']:
            if cell['text'] == 'Etiqueta impressa':
                cell['text'] = 'Está atrasado 2 dias'
        itens, _ = importar_documento(doc, 'ml.xlsx')
        self.assertEqual(len(itens), 3)
        self.assertTrue(all(i['ship_late'] and i['ship_date'] for i in itens))
        juntos, n = mesclar(antes, itens)  # o mesmo pedido, depois que atrasou
        self.assertEqual((len(juntos), n), (3, 3))
        self.assertTrue(all(i['ship_late'] for i in juntos))

    def test_cancelada_sai_do_lote_em_qualquer_ordem(self):
        pronto, _ = importar_documento(pacote_ml(), 'velha.xlsx')
        doc = pacote_ml()
        celulas = doc['tables'][0]['data']['table_cells']
        linha = next(c['start_row_offset_idx'] for c in celulas if c['text'] == 'Bola')
        for c in celulas:
            if c['start_row_offset_idx'] == linha and c['text'] == 'Etiqueta impressa':
                c['text'] = 'Venda cancelada. Não envie.'
        canc = set()
        novo, avisos = importar_documento(doc, 'nova.xlsx', canc)
        self.assertEqual(len(canc), 1)
        self.assertTrue(any(a.startswith('CANCELADA') and 'final 00002' in a for a in avisos))
        for a, b in [(pronto, novo), (novo, pronto), ([], pronto + novo)]:
            self.assertEqual({i['title'] for i in mesclar(a, b, canc)[0]}, {'Kit 3 brinquedos', 'Carrinho'})

    def test_tiktok_cancelamento_noutra_coluna(self):
        for coluna, valor in [('Cancelation/Return Type', 'Cancel'), ('Cancelled Time', '01/12/2026 10:00'), ('Order Substatus', 'Cancelado')]:
            doc = documento([TT + [coluna], ['Platform unique order ID.'] + [''] * 10,
                             ['587000000000000001', '1', 'A ser enviado', 'P', 'Azul', '', '173', '1', 'C', '3320000000001', valor]])
            canc = set()
            itens, _ = importar_documento(doc, 'tt.xlsx', canc)
            self.assertEqual((itens, len(canc)), ([], 1), coluna)

    def test_etiqueta_pronta_para_impressao_entra(self):
        doc = pacote_ml()
        for c in doc['tables'][0]['data']['table_cells']:
            if c['text'] == 'Etiqueta impressa':
                c['text'] = 'Etiqueta pronta para impressão'
        self.assertEqual(len(importar_documento(doc, 'ml.xlsx')[0]), 3)

    def test_ordem_por_sku_maior_quantidade_primeiro(self):
        def it(grupo, sku, q, **k):
            return dict(dict(channel='Mercado Livre', order=grupo, package='', buyer='C', code='4800000' + grupo, tracking='',
                             title='P ' + sku, sku=sku, product_id='MLB' + sku, variation='', quantity=q, group=grupo, id=grupo + sku,
                             ship_date='', final=grupo), **k)
        lote = [it('1001', 'A', 1), it('1002', 'B', 1), it('1003', 'A', 1), it('1004', 'B', 4), it('1005', 'A', 2),
                it('1006', 'A', 9), it('1006', 'B', 1), it('1007', 'b ', 1)]
        self.assertEqual([i['group'] for i in ordenar_separacao(lote)],
                         ['1004', '1002', '1007', '1005', '1001', '1003', '1006', '1006'])
        self.assertEqual(secoes_separacao(lote)[-1][1], None)  # pacote misto inteiro, no fim
        self.assertEqual(sorted(map(id, ordenar_separacao(lote))), sorted(map(id, lote)))  # ninguém some nem dobra
        # sem SKU: o anúncio e a variação separam os produtos
        x = [it('1', '', 1, product_id='M1', variation='Azul'), it('2', '', 1, product_id='M1', variation='Rosa'),
             it('3', '', 1, product_id='M1', variation='azul')]
        self.assertEqual([i['group'] for i in ordenar_separacao(x)], ['1', '3', '2'])
        # plataformas separadas, a de mais unidades primeiro, mesmo com SKU igual nas duas e planilhas juntadas
        tt = [it('2001', 'A', 30, channel='TikTok Shop'), it('2002', 'B', 1, channel='TikTok Shop')]
        um, _ = mesclar(lote[:3], tt[:1])
        junto, _ = mesclar(um, lote[3:] + tt[1:])
        outra, _ = mesclar(lote[3:] + tt[1:], lote[:3] + tt[:1])
        for l in (junto, outra):
            self.assertEqual([i['channel'] for i in l], ['TikTok Shop'] * 2 + ['Mercado Livre'] * 8)
            self.assertEqual([i['group'] for i in l][:4], ['2001', '2002', '1004', '1002'])
        self.assertTrue(gerar_pdf(junto).startswith(b'%PDF'))
        self.assertTrue(gerar_pdf(lote * 1).startswith(b'%PDF'))
        self.assertTrue(gerar_pdf([it(str(5000 + n), 'S%d' % (n % 7), 1 + n % 3) for n in range(120)]).startswith(b'%PDF'))

    def test_aguardando_cte_entra_quando_a_etiqueta_sai(self):
        doc = pacote_ml()
        for c in doc['tables'][0]['data']['table_cells']:
            if c['text'] == 'Etiqueta impressa':
                c['text'] = 'Emitindo o Conhecimento de Transporte (CT-e)'
        pend = []
        itens, _ = importar_documento(doc, 'ml.xlsx', set(), pend)
        self.assertEqual((itens, len(pend)), ([], 3))
        self.assertEqual(liberar_pelas_etiquetas(pend, {}), [])  # sem etiqueta impressa, não entra
        lib = liberar_pelas_etiquetas(pend, {'48000000002': {'despachar': 'Despachar: ter 1/dez, antes das 16:00 h'}}, date(2026, 11, 30))
        self.assertEqual([(i['title'], i['ship_date']) for i in lib], [('Bola', '2026-12-01')])
        lote, _ = mesclar([], lib)
        self.assertEqual(lote[0]['final'], '00002')
        # a planilha nova, já liberada, não duplica; cancelada depois da etiqueta não entra
        novo, _ = importar_documento(pacote_ml(), 'ml2.xlsx')
        self.assertEqual(len(mesclar(lote, novo)[0]), 3)
        self.assertEqual(mesclar([], lib, {chave_item(lib[0])})[0], [])
        # já despachado ou devolvido não é "esperando documento", mesmo com etiqueta antiga
        for st in ('A caminho', 'Entregue', 'Devolução a caminho'):
            d, p2 = copy.deepcopy(doc), []
            for c in d['tables'][0]['data']['table_cells']:
                if c['text'].startswith('Emitindo'):
                    c['text'] = st
            importar_documento(d, 'x.xlsx', set(), p2)
            self.assertEqual(p2, [], st)
        # 10/12/2026: "Para enviar no dia 7" espera a etiqueta (guardado com o produto; entra quando ela sair)
        d, p2 = copy.deepcopy(doc), []
        for c in d['tables'][0]['data']['table_cells']:
            if c['text'].startswith('Emitindo'):
                c['text'] = 'Para enviar no dia 7 de dezembro'
        importar_documento(d, 'x.xlsx', set(), p2)
        self.assertEqual(len(p2), 3)

    def test_lote_sobrevive_a_reiniciar(self):
        import tempfile
        import app
        with tempfile.TemporaryDirectory() as d:
            os.environ['SEPARACAO_LOTE'] = os.path.join(d, 'logs', 'lote.json')
            antes = (dict(app.STATE), list(app.PENDENTES), set(app.CANCELADAS))
            try:
                itens, _ = importar_documento(pacote_ml(), 'ml.xlsx')
                app.STATE.update(items=itens, files=['ml.xlsx'], warnings=['w'])
                app.PENDENTES[:] = itens[:1]
                app.CANCELADAS.update({chave_item(itens[2])})
                app.guardar_lote()
                if os.name != 'nt':  # no Windows não há modo 0600: a pasta já é só do usuário (%LOCALAPPDATA%)
                    self.assertEqual(os.stat(os.environ['SEPARACAO_LOTE']).st_mode & 0o777, 0o600)
                app.STATE.update(items=[], files=[], warnings=[]); app.PENDENTES.clear(); app.CANCELADAS.clear()
                app.carregar_lote()
                self.assertEqual((app.STATE['items'], app.STATE['files'], len(app.PENDENTES)), (itens, ['ml.xlsx'], 1))
                self.assertIn(chave_item(itens[2]), app.CANCELADAS)
                # velho demais ou arquivo quebrado: começa vazio, sem cair
                app.STATE.update(items=[]); os.utime(os.environ['SEPARACAO_LOTE'], (1, 1)); app.carregar_lote()
                self.assertEqual(app.STATE['items'], [])
                Path(os.environ['SEPARACAO_LOTE']).write_text('{quebrado'); app.carregar_lote()
                self.assertEqual(app.STATE['items'], [])
            finally:
                del os.environ['SEPARACAO_LOTE']
                app.STATE.update(antes[0]); app.PENDENTES[:] = antes[1]; app.CANCELADAS.clear(); app.CANCELADAS.update(antes[2])

    def test_nome_proprio(self):
        import json
        casos = Path(__file__).resolve().parents[2] / 'teste' / 'nomes-casos.json'
        if not casos.exists():
            self.skipTest('instalação sem a pasta teste')
        for entra, sai in json.loads(casos.read_text(encoding='utf-8')):
            self.assertEqual(nome_proprio(entra), sai)
            self.assertEqual(nome_proprio(sai), sai)

    def test_reimportar_nao_duplica(self):
        itens, _ = importar_documento(pacote_ml(), 'um.xlsx')
        copia = copy.deepcopy(itens)
        for i in copia:
            i['source'] = 'dois.xlsx'
        final, n = mesclar(itens, copia)
        self.assertEqual(len(final), 3)
        self.assertEqual(n, 3)
        self.assertEqual(sum(i['quantity'] for i in final), 4)

    def test_conflito_nao_altera_original(self):
        itens, _ = importar_documento(tiktok(), 'tt.xlsx')
        copia = copy.deepcopy(itens)
        copia[0]['quantity'] = 3
        with self.assertRaises(ErroImportacao):
            mesclar(itens, copia)
        self.assertEqual(itens[0]['quantity'], 1)

    def test_pacote_faltando_linha(self):
        doc = pacote_ml()
        for cell in doc['tables'][0]['data']['table_cells']:
            if cell['text'] == 'Pacote de 2 produtos':
                cell['text'] = 'Pacote de 3 produtos'
        with self.assertRaisesRegex(ErroImportacao, 'esperado'):
            importar_documento(doc, 'incompleto.xlsx')

    def test_cancelado_avisa_e_exclui(self):
        doc = tiktok()
        for cell in doc['tables'][0]['data']['table_cells']:
            if cell['text'] == 'A ser enviado':
                cell['text'] = 'Cancelado'
        itens, avisos = importar_documento(doc, 'cancelado.xlsx')
        self.assertEqual(itens, [])
        self.assertIn('CANCELADA, não separe, não envie', avisos[0])

    def test_status_desconhecido_nao_aparece_pronto(self):
        doc = tiktok()
        for cell in doc['tables'][0]['data']['table_cells']:
            if cell['text'] == 'A ser enviado':
                cell['text'] = 'Status futuro'
        itens, avisos = importar_documento(doc, 'status.xlsx')
        self.assertEqual(itens, [])
        self.assertEqual(len(avisos), 1)

    def test_qr_e_pedido_filho_selecionam_pacote(self):
        itens, _ = importar_documento(pacote_ml(), 'ml.xlsx')
        for codigo in ['48000000001', 'MEL48000000001FMDOF01', '200000000000001',
                       '200000000000002', 'LA,{"id":"48000000001","t":"lm"}']:
            self.assertEqual(len(selecionar_codigo(itens, codigo)), 2)

    def test_codigo_parcial_ou_nome_nao_casam(self):
        itens, _ = importar_documento(pacote_ml(), 'ml.xlsx')
        for codigo in ['480000', 'Cliente Exemplo', '', 'not-a-code']:
            with self.assertRaises(ErroImportacao):
                selecionar_codigo(itens, codigo)

    def test_parcial(self):
        itens, _ = importar_documento(pacote_ml(), 'ml.xlsx')
        self.assertEqual(len(pacotes_parciais(itens, itens[:1])), 1)
        self.assertEqual(pacotes_parciais(itens, itens[:2]), [])
        self.assertEqual(pacotes_parciais(itens, itens[2:]), [])

    def test_quantidade_invalida(self):
        for valor in ['', 'zero', '0', '-1', '1.5', 'NaN', 'Infinity']:
            with self.assertRaises(ErroImportacao):
                quantidade(valor)

    def test_formato_desconhecido(self):
        with self.assertRaises(ErroImportacao):
            importar_documento(documento([['Outro', 'Layout'], ['1', '2']]), 'outro.xlsx')

    def test_pdf_um_e_varios_itens_xml_seguro(self):
        a, _ = importar_documento(pacote_ml(), 'ml.xlsx')
        b, _ = importar_documento(tiktok(), 'tt.xlsx')
        for lista in [a[:1], a + b, (a + b) * 12]:
            self.assertTrue(gerar_pdf(lista).startswith(b'%PDF-'))
        with self.assertRaises(ValueError):
            gerar_pdf([])


    def test_ler_xlsx_sem_docling(self):
        # 03/12/2026: o pacote vai para computadores sem Docling; o XLSX é lido só com o Python
        import io, zipfile as zf
        from pedidos import ler_xlsx
        ns = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"'
        buf = io.BytesIO()
        with zf.ZipFile(buf, 'w') as z:
            z.writestr('[Content_Types].xml', '<Types/>')
            z.writestr('xl/workbook.xml', f'<workbook {ns} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="A" sheetId="1" r:id="rId1"/></sheets></workbook>')
            z.writestr('xl/_rels/workbook.xml.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>')
            z.writestr('xl/sharedStrings.xml', f'<sst {ns}><si><t>Order ID</t></si><si><r><t>Prod</t></r><r><t>uct Name</t></r></si></sst>')
            z.writestr('xl/worksheets/sheet1.xml', f'<worksheet {ns}><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>1</v></c></row>'
                       '<row r="2"><c r="A2"><v>587350241776600631</v></c><c r="B2"><v>2.0</v></c><c r="C2" t="inlineStr"><is><t>Kit</t></is></c></row></sheetData></worksheet>')
        doc = ler_xlsx(buf.getvalue())
        grade = next(grades(doc))
        self.assertEqual(grade, [['Order ID', '', 'Product Name'], ['587350241776600631', '2', 'Kit']])
        with self.assertRaises(ErroImportacao):
            ler_xlsx(b'nao e zip')

    @unittest.skipUnless(os.getenv('SEPARACAO_TESTAR_ARQUIVOS') == '1', 'Integração real opcional via Docling')
    def test_planilhas_reais_via_docling(self):
        arquivos = [Path.home() / 'Downloads/Para enviar pedido-2026-11-25-11_06.xlsx',
                    Path.home() / 'Downloads/20261125_Vendas_BR_Mercado_Libre_y_Mercado_Shops_2026-11-25_09-33hs_3829758279.xlsx']
        todos = []
        for arquivo in arquivos:
            itens, avisos = importar_documento(extrair_xlsx(arquivo.read_bytes()), arquivo.name)
            self.assertEqual(avisos, [])
            todos, _ = mesclar(todos, itens)
        self.assertEqual(len(todos), 11)
        self.assertEqual(sum(i['quantity'] for i in todos), 12)
        self.assertEqual(len({i['group'] for i in todos}), 10)
        self.assertEqual(len(selecionar_codigo(todos, '48622217652')), 2)


if __name__ == '__main__':
    unittest.main()


class TestNomesDiferentes(unittest.TestCase):
    # 07/12/2026: comprador só aparece quando primeiro ou último nome mudam
    def test_primeiro_e_ultimo_nome(self):
        from pedidos import nomes_diferentes
        self.assertFalse(nomes_diferentes('Fernando Lobo', 'Fernando Henrique Liermann Lobo'))
        self.assertFalse(nomes_diferentes('Jose da Silva', 'José Silva'))
        self.assertTrue(nomes_diferentes('Ana Silva', 'Maria Silva'))
        self.assertTrue(nomes_diferentes('Maria Beatriz', 'Lucas Rezende'))
        self.assertFalse(nomes_diferentes('', 'Lucas Rezende'))


SHP = ['ID do pedido', 'Status do pedido', 'Número de rastreamento', 'Data prevista de envio', 'Nome do Produto',
       'Nome da variação', 'Quantidade', 'Nome de usuário (comprador)', 'Nome do destinatário']


class TestShopee(unittest.TestCase):
    # Dados inventados e anônimos: o formato real da Shopee ainda precisa ser conferido com uma exportação de verdade.
    def test_shopee_entra_com_itens_prazo_e_cancelada(self):
        hoje = date.today().isoformat()
        doc = documento([SHP,
            ['2512070000AAA', 'A enviar', 'BR2600000000001', hoje + ' 23:59', 'Copo térmico', 'Azul', '2', 'comprador_teste', 'Cliente Teste'],
            ['2512070000AAA', 'A enviar', 'BR2600000000001', hoje + ' 23:59', 'Tampa', '', '1', 'comprador_teste', 'Cliente Teste'],
            ['2512070000BBB', 'Cancelado', 'BR2600000000002', '', 'Pote', '', '1', 'outro', 'Outra Pessoa'],
            ['2512070000CCC', 'A enviar', 'BR2600000000003', '01/12/2026', 'Pote', '', '3', 'atrasado', 'Pessoa Atrasada']])
        canceladas = set()
        itens, avisos = importar_documento(doc, 'shopee.xlsx', canceladas=canceladas)
        self.assertEqual(len(itens), 3)
        self.assertEqual({i['channel'] for i in itens}, {'Shopee'})
        self.assertEqual(itens[0]['buyer'], 'Cliente Teste')
        self.assertEqual(itens[0]['quantity'], 2)
        self.assertEqual(itens[0]['group'], itens[1]['group'], 'mesmo rastreio = mesmo pacote')
        self.assertEqual(itens[0]['ship_date'], hoje)
        self.assertTrue(itens[2]['ship_late'])
        self.assertEqual(len(canceladas), 1)
        self.assertTrue(any('CANCELADA' in a for a in avisos))

    def test_shopee_sem_coluna_obrigatoria_avisa(self):
        with self.assertRaises(ErroImportacao) as e:
            importar_documento(documento([['ID do pedido', 'Nome do Produto', 'Quantidade'], ['1', 'X', '1']]), 's.xlsx')
        self.assertIn('Status do pedido', str(e.exception))


class TestDespachadoPelaPlanilha(unittest.TestCase):
    # 10/12/2026: "A caminho" na planilha marca o pacote como despachado (nada vem da extensão)
    def test_a_caminho_vira_despachado(self):
        d = pacote_ml()
        for c in d['tables'][0]['data']['table_cells']:
            if c['text'] == 'Etiqueta impressa':
                c['text'] = 'A caminho'
        desp = {}
        itens, avisos = importar_documento(d, 'ml.xlsx', set(), [], None, None, desp)
        self.assertEqual(itens, [])
        self.assertTrue(desp and all(v == 'A caminho' for v in desp.values()))
        self.assertFalse(any('fora da separação' in a for a in avisos))
