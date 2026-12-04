import os
from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parent))
import embalagem
from embalagem import EMBALAGENS_PADRAO, embalagens_do_lote, escolher, registrar, registrar_planilha, validar_embalagens
from pedidos import chave_medida, importar_documento
from test_pedidos import documento

EMB = [dict(e) for e in EMBALAGENS_PADRAO]


def item(sku, qtd=1, grupo='g1', titulo=''):
    return {'channel': 'TikTok Shop', 'sku': sku, 'product_id': '', 'title': titulo or sku, 'variation': '',
            'quantity': qtd, 'group': grupo, 'id': sku + grupo}


def med(c, l, a, peso=None, fonte='anuncio'):
    d = {'medidas': [c, l, a], 'fonte': fonte}
    if peso is not None:
        d['peso'] = peso
    return d


class TestRegra(unittest.TestCase):
    def test_formula_do_envelope_plano(self):
        # largura + altura + 2,5 e comprimento + altura + 5: 14x10x1 pede 13,5 x 20, fecha no P (15x20)
        self.assertTrue(embalagem.cabe_no_envelope((14, 10, 1), [15, 20]))
        self.assertFalse(embalagem.cabe_no_envelope((14.5, 10, 1), [15, 20]))  # 14,5+1+5 = 20,5 > 20
        self.assertFalse(embalagem.cabe_no_envelope((14, 11.6, 1), [15, 20]))  # 11,6+1+2,5 = 15,1 > 15

    def test_pequeno_vai_no_envelope_p(self):
        r = escolher([item('SQ', 1)], {'sku:SQ': med(8, 6, 4, 0.05)}, EMB)
        self.assertEqual((r['sigla'], r['tipo'], r['volumes']), ('P', 'envelope', 1))

    def test_quantidade_sobe_de_envelope(self):
        m = {'sku:SQ': med(8, 6, 4)}
        self.assertEqual(escolher([item('SQ', 4)], m, EMB)['sigla'], 'M')
        self.assertEqual(escolher([item('SQ', 20)], m, EMB)['sigla'], 'G')

    def test_atacado_que_nao_fecha_vai_para_caixa_calculada(self):
        r = escolher([item('SQ', 400)], {'sku:SQ': med(8, 6, 4)}, EMB)
        self.assertEqual((r['tipo'], r['sigla']), ('caixa', 'CX'))
        self.assertEqual(len(r['medidas']), 3)
        self.assertTrue(r['nome'].startswith('Caixa '))

    def test_atacado_no_maior_envelope_em_volumes(self):
        r = escolher([item('SQ', 60)], {'sku:SQ': med(8, 6, 4)}, EMB, quando_nao_cabe='maior')
        self.assertEqual((r['sigla'], r['tipo']), ('G', 'envelope'))
        self.assertGreater(r['volumes'], 1)

    def test_produto_grande_demais_para_envelope_vira_caixa(self):
        r = escolher([item('BOLA')], {'sku:BOLA': med(30, 30, 30)}, EMB)
        self.assertEqual(r['tipo'], 'caixa')
        self.assertEqual(r['medidas'], [32, 32, 32])

    def test_so_peso_nao_basta(self):
        r = escolher([item('SQ')], {'sku:SQ': {'peso': 0.1, 'fonte': 'planilha'}}, EMB)
        self.assertIsNone(r['numero'])
        self.assertEqual([f['chave'] for f in r['faltam']], ['sku:SQ'])

    def test_sem_dado_fica_desconhecida(self):
        r = escolher([item('SQ'), item('NOVO')], {'sku:SQ': med(8, 6, 4)}, EMB)
        self.assertEqual([f['chave'] for f in r['faltam']], ['sku:NOVO'])

    def test_produtos_diferentes_empilhados(self):
        m = {'sku:A': med(12, 8, 2), 'sku:B': med(10, 9, 3)}
        self.assertEqual(escolher([item('A'), item('B')], m, EMB)['sigla'], 'M')  # 12x9x5: P não fecha

    def test_tiktok_usa_medida_lida_do_pedido_pelo_id_do_sku(self):
        i = dict(item('TT-SQ'), product_id='1738000000000000001')
        r = escolher([i], {'skuid:1738000000000000001': med(9, 7, 4)}, EMB)
        self.assertEqual(r['sigla'], 'P')

    def test_tiktok_peso_da_planilha_nao_esconde_medida_do_pedido(self):
        i = dict(item('TT-SQ'), product_id='1738000000000000001')
        m = {chave_medida(i): {'peso': 0.2, 'fonte': 'planilha'}, 'skuid:1738000000000000001': med(9, 7, 6, 0.2)}
        self.assertEqual(escolher([dict(i, quantity=3)], m, EMB)['sigla'], 'M')

    def test_foi_na_sacola_m_fica_m_ate_a_quantidade_que_coube(self):
        m = {'sku:SQ': {'embalagem': 2, 'qtd': 3, 'fonte': 'escolha'}}
        for q in (1, 2, 3):
            self.assertEqual(escolher([item('SQ', q)], m, EMB)['sigla'], 'M')  # nunca cai para o P
        self.assertEqual(escolher([item('SQ', 12)], m, EMB)['sigla'], 'G')
        self.assertEqual(escolher([item('SQ', 200)], m, EMB)['tipo'], 'caixa')

    def test_lote_por_pacote(self):
        m = {'sku:SQ': med(8, 6, 4)}
        r = embalagens_do_lote([item('SQ', 1, 'a'), item('SQ', 1, 'b'), item('SQ', 19, 'b')], m, EMB)
        self.assertEqual((r['a']['sigla'], r['b']['sigla']), ('P', 'G'))


class TestCadastro(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        os.environ['SEPARACAO_MEDIDAS_DIR'] = self.tmp.name
        embalagem.MEMORIA.update(embalagens=None, medidas=None, quando_nao_cabe=None)

    def tearDown(self):
        os.environ.pop('SEPARACAO_MEDIDAS_DIR', None)
        embalagem.MEMORIA.update(embalagens=None, medidas=None, quando_nao_cabe=None)
        self.tmp.cleanup()

    def test_fonte_fraca_nao_apaga_fonte_forte(self):
        registrar('sku:A', 'anuncio', peso=0.4, medidas=[10, 10, 5])
        self.assertFalse(registrar('sku:A', 'planilha', peso=0.9))
        self.assertTrue(registrar('sku:B', 'anuncio', medidas=[1, 1, 1]))
        self.assertTrue(registrar('sku:B', 'medida', medidas=[2, 2, 2]))  # medida feita por vocês vence o anúncio
        registrar('sku:C', 'planilha', peso=0.2)
        self.assertTrue(registrar('sku:C', 'escolha', embalagem=2, qtd=3))  # "foi na sacola M" vence o peso sozinho
        self.assertEqual(embalagem.carregar_medidas()['sku:C']['peso'], 0.2)
        self.assertFalse(registrar('sku:A', 'escolha', embalagem=5))
        embalagem.MEMORIA['medidas'] = None  # relê do disco
        self.assertEqual(embalagem.carregar_medidas()['sku:A']['peso'], 0.4)

    def test_planilha_tiktok_guarda_peso_por_unidade(self):
        tt = ['Order ID', 'Package ID', 'Order Status', 'Product Name', 'Variation', 'Seller SKU', 'SKU ID',
              'Quantity', 'Recipient', 'Tracking ID', 'Weight(kg)']
        doc = documento([tt, ['587000000000000001', '1220000000000000001', 'A ser enviado', 'Squishy', '', 'TT-SQ',
                              '1738000000000000001', '3', 'Cliente', '3320000000001', '0.6']])
        pesos = {}
        itens, _ = importar_documento(doc, 'b.xlsx', pesos=pesos)
        self.assertEqual(pesos, {chave_medida(itens[0]): (0.2, 'Squishy')})
        self.assertEqual(registrar_planilha(pesos), 1)
        self.assertNotIn('peso', itens[0])  # o item não muda: lote antigo não acusa divergência

    def test_embalagens_validadas(self):
        with self.assertRaises(ValueError):
            validar_embalagens([{'numero': 1, 'tipo': 'saco', 'medidas': [1, 1, 1], 'peso_max': 1}])
        with self.assertRaises(ValueError):
            validar_embalagens([{'numero': 1, 'tipo': 'caixa', 'medidas': [1, 1, 1], 'peso_max': 1},
                                {'numero': 1, 'tipo': 'caixa', 'medidas': [2, 2, 2], 'peso_max': 1}])
        lista = embalagem.guardar_embalagens([{'numero': '2', 'sigla': 'm', 'tipo': 'envelope', 'nome': ' Envelope  M ', 'medidas': ['20', '30,5']}], 'maior')
        self.assertEqual(lista, [{'numero': 2, 'sigla': 'M', 'tipo': 'envelope', 'nome': 'Envelope M', 'medidas': [20.0, 30.5], 'peso_max': None}])
        embalagem.MEMORIA.update(embalagens=None, quando_nao_cabe=None)
        self.assertEqual(embalagem.carregar_embalagens()[0]['nome'], 'Envelope M')
        self.assertEqual(embalagem.carregar_quando_nao_cabe(), 'maior')

    def test_cadastro_antigo_volta_aos_envelopes_reais(self):
        Path(self.tmp.name, 'embalagens.json').write_text('[{"numero": 1, "tipo": "caixa", "medidas": [1, 1, 1], "peso_max": 1}]')
        self.assertEqual([e['sigla'] for e in embalagem.carregar_embalagens()], ['P', 'M', 'G'])


if __name__ == '__main__':
    unittest.main()
