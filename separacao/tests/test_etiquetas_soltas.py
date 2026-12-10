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
        self.p = [mock.patch.object(app, 'hoje', lambda: HOJE), mock.patch.object(app, 'guardar_lote', lambda: None)]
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

    def test_sem_lote_nao_cria(self):
        app.STATE['files'] = []
        self.assertFalse(self.rodar([etq('48700014509', 'Cliente B', '2026-12-10T13:14:00Z')]))


if __name__ == '__main__':
    unittest.main()
