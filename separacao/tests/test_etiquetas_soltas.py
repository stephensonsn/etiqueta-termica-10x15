# Etiqueta impressa hoje sem pedido em planilha entra no lote (10/12/2026)
from datetime import date, datetime
from pathlib import Path
import sys
import unittest
from unittest import mock
from zoneinfo import ZoneInfo

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import app  # noqa: E402

HOJE = date(2026, 12, 10)


def etq(codigo, nome, quando, despachar='Despachar: segunda\n 14/dec', canal='mercadoLivre'):
    return {'id': codigo, 'canal': canal, 'estado': 'impresso', 'impressaEm': quando, 'nome': nome, 'despachar': despachar}


class TestEtiquetasSoltas(unittest.TestCase):
    def setUp(self):
        app.STATE.update(items=[], files=['vendas.xlsx'], warnings=[])
        app.PENDENTES.clear()
        self.vendas = {}
        self.p = [mock.patch.object(app, 'hoje', lambda: HOJE), mock.patch.object(app, 'guardar_lote', lambda: None),
                  mock.patch.object(app, 'vendas_da_ponte', lambda: self.vendas)]
        for x in self.p:
            x.start()

    def tearDown(self):
        for x in self.p:
            x.stop()
        app.STATE.update(items=[], files=[], warnings=[])

    def rodar(self, fila):
        with mock.patch.object(app, 'fila_da_ponte', lambda: list(fila)):  # como a real: da mais velha para a mais nova
            return app.incluir_etiquetas_soltas()

    def test_inclui_e_marca_copia(self):
        fila = [etq('48700065745', 'Cliente A', '2026-12-09T18:26:30Z', 'Despachar: quarta\n 9/dec'),
                etq('48700065745', 'Cliente A', '2026-12-10T13:15:07Z', 'Despachar: quarta\n 9/dec'),
                etq('48700014509', 'Cliente B', '2026-12-10T13:14:00Z'),
                etq('48700000000', 'Ontem', '2026-12-09T13:14:00Z'),
                {'id': 'TikTok 6c', 'rastreio': '06416280990', 'canal': 'tiktok', 'estado': 'impresso',
                 'impressaEm': '2026-12-10T11:33:36Z', 'nome': 'TONIO'},  # rastreio mal lido: fica fora
                {'id': 'TikTok NF 87', 'rastreio': '3300000027352', 'canal': 'tiktok', 'estado': 'impresso',
                 'impressaEm': '2026-12-10T11:33:57Z', 'nome': 'ANTONIO'}]
        self.assertTrue(self.rodar(fila))
        itens = {i['code']: i for i in app.STATE['items']}
        self.assertEqual(set(itens), {'48700065745', '48700014509', '3300000027352'})  # a de ontem não entra
        m = itens['48700065745']
        self.assertEqual((m['ship_date'], m['ship_late'], m['final']), ('2026-12-09', True, '65745'))
        self.assertIn('impressa de novo', m['variation'])
        self.assertEqual(itens['48700014509']['ship_date'], '2026-12-14')
        self.assertFalse(self.rodar(fila))  # idempotente

    def test_planilha_toma_o_lugar(self):
        fila = [etq('48700014509', 'Cliente B', '2026-12-10T13:14:00Z')]
        self.rodar(fila)
        real = app.completar({'channel': 'Mercado Livre', 'order': '2000', 'package': '', 'buyer': 'Cliente B', 'code': '48700014509',
                              'tracking': '', 'title': 'Botton', 'sku': '', 'product_id': 'MLB1', 'variation': '', 'quantity': 1})
        app.STATE['items'].append(real)
        self.rodar(fila)
        self.assertEqual([i['title'] for i in app.STATE['items']], ['Botton'])

    # 16/12/2026: produto lido na lista de vendas do ML pela extensão (dados inventados)
    def test_produto_da_lista_entra_completo(self):
        self.vendas = {'48700014509': {'pedidos': ['2000000000001'], 'produtos': [
            {'titulo': 'Squishy Teste', 'variacao': 'Cor: Azul · Tamanho: P', 'sku': 'SKU-TESTE-1', 'qtd': 2, 'anuncio': 'MLB1234567'},
            {'titulo': 'Chaveiro Teste', 'variacao': '', 'sku': '', 'qtd': 1, 'anuncio': 'MLB7654321'}]}}
        self.assertTrue(self.rodar([etq('48700014509', 'Cliente B', '2026-12-10T13:14:00Z')]))
        itens = app.STATE['items']
        self.assertEqual([(i['title'], i['quantity'], i['order']) for i in itens],
                         [('Squishy Teste', 2, '2000000000001'), ('Chaveiro Teste', 1, '2000000000001')])
        self.assertTrue(all(not i.get('avulsa') and i['da_lista'] for i in itens))
        self.assertEqual(itens[0]['variation'], 'Cor : Azul | Tamanho : P')  # mesmo formato da planilha
        self.assertEqual(len({i['group'] for i in itens}), 1)  # um pacote só
        self.assertFalse(self.rodar([etq('48700014509', 'Cliente B', '2026-12-10T13:14:00Z')]))  # idempotente

    def test_produto_chega_depois_troca_o_avulso(self):
        fila = [etq('48700014509', 'Cliente B', '2026-12-10T13:14:00Z')]
        self.rodar(fila)
        self.assertTrue(app.STATE['items'][0]['avulsa'])
        self.vendas = {'48700014509': {'pedidos': ['2000000000001'], 'produtos': [{'titulo': 'Squishy Teste', 'qtd': 1}]}}
        self.assertTrue(self.rodar(fila))
        self.assertEqual([(i['title'], bool(i.get('avulsa'))) for i in app.STATE['items']], [('Squishy Teste', False)])

    def test_planilha_toma_o_lugar_do_item_da_lista(self):
        fila = [etq('48700014509', 'Cliente B', '2026-12-10T13:14:00Z')]
        self.vendas = {'48700014509': {'pedidos': ['2000'], 'produtos': [{'titulo': 'Da lista', 'qtd': 1}]}}
        self.rodar(fila)
        real = app.completar({'channel': 'Mercado Livre', 'order': '2000', 'package': '', 'buyer': 'Cliente B', 'code': '48700014509',
                              'tracking': '', 'title': 'Da planilha', 'sku': '', 'product_id': 'MLB1', 'variation': '', 'quantity': 1})
        app.STATE['items'].append(real)
        self.rodar(fila)
        self.assertEqual([i['title'] for i in app.STATE['items']], ['Da planilha'])

    def test_sem_lote_nao_cria(self):
        app.STATE['files'] = []
        self.assertFalse(self.rodar([etq('48700014509', 'Cliente B', '2026-12-10T13:14:00Z')]))



class TestCodigoShopee(unittest.TestCase):
    # 17/12/2026: planilha da Shopee sem rastreio ganha o código pelo "ID pedido" lido na etiqueta impressa
    def setUp(self):
        self.item = app.completar({'channel': 'Shopee', 'order': '261201ABCD1234', 'package': '', 'buyer': 'Cliente S', 'code': '',
                                   'tracking': '', 'title': 'Produto', 'sku': 'X1', 'product_id': '', 'variation': '', 'quantity': 1})
        app.STATE.update(items=[self.item], files=['shopee.xlsx'], warnings=[])
        app.PENDENTES.clear()
        self.p = mock.patch.object(app, 'guardar_lote', lambda: None)
        self.p.start()

    def tearDown(self):
        self.p.stop()
        app.STATE.update(items=[], files=[], warnings=[])

    def rodar(self, fila):
        with mock.patch.object(app, 'fila_da_ponte', lambda: list(fila)):
            return app.codigos_shopee()

    def test_liga_pelo_pedido(self):
        ident = self.item['id']
        fila = [{'canal': 'shopee', 'pedido': '261201ABCD1234', 'rastreio': 'AA123456789BR'},
                {'canal': 'shopee', 'pedido': '261201ZZZZ9999', 'rastreio': 'AA999999999BR'},
                {'canal': 'shopee', 'pedido': '261201ABCD1234', 'rastreio': '0641'}]  # rastreio mal lido: ignorado
        self.assertTrue(self.rodar(fila))
        i = app.STATE['items'][0]
        self.assertEqual((i['code'], i['final'], i['id'], i['group']), ('AA123456789BR', '56789', ident, 'Shopee:AA123456789BR'))
        self.assertFalse(self.rodar(fila))  # idempotente

    def test_sem_pedido_lido_fica_como_esta(self):
        self.assertFalse(self.rodar([{'canal': 'shopee', 'rastreio': 'AA123456789BR'}]))
        self.assertEqual(app.STATE['items'][0]['code'], '')


if __name__ == '__main__':
    unittest.main()
