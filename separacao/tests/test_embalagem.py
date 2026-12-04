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


class TestRegra(unittest.TestCase):
    def test_pequeno_e_leve_vai_em_envelope(self):
        r = escolher([item('SQ', 1)], {'sku:SQ': {'peso': 0.12, 'fonte': 'planilha'}}, EMB)
        self.assertEqual((r['numero'], r['tipo'], r['volumes']), (1, 'envelope', 1))

    def test_quantidade_pesa_e_sobe_de_embalagem(self):
        med = {'sku:SQ': {'peso': 0.12, 'fonte': 'planilha'}}
        self.assertEqual(escolher([item('SQ', 6)], med, EMB)['numero'], 2)  # 0,72 kg: envelope grande
        r = escolher([item('SQ', 20)], med, EMB)  # 2,4 kg: caixa
        self.assertEqual((r['tipo'], r['numero']), ('caixa', 4))

    def test_medida_que_nao_cabe_no_envelope_vai_para_caixa(self):
        med = {'sku:JOGO': {'peso': 0.3, 'medidas': [22, 15, 8], 'fonte': 'anuncio'}}
        r = escolher([item('JOGO')], med, EMB)
        self.assertEqual(r['tipo'], 'caixa')
        self.assertEqual(r['numero'], 4)  # 22x15x8 só cabe na M

    def test_acima_da_maior_embalagem_divide_em_volumes(self):
        r = escolher([item('PESADO', 3)], {'sku:PESADO': {'peso': 4.0, 'fonte': 'anuncio'}}, EMB)
        self.assertEqual((r['numero'], r['volumes']), (5, 3))

    def test_sem_dado_fica_desconhecida(self):
        r = escolher([item('SQ'), item('NOVO')], {'sku:SQ': {'peso': 0.1, 'fonte': 'planilha'}}, EMB)
        self.assertIsNone(r['numero'])
        self.assertEqual([f['chave'] for f in r['faltam']], ['sku:NOVO'])

    def test_escolha_manual_de_1_unidade_vale_para_mais_unidades(self):
        med = {'sku:BOLA': {'embalagem': 3, 'fonte': 'escolha'}}  # 1 bola = caixa P
        self.assertEqual(escolher([item('BOLA', 1)], med, EMB)['numero'], 3)
        self.assertGreater(escolher([item('BOLA', 2)], med, EMB)['numero'], 3)

    def test_tiktok_usa_medida_lida_do_pedido_pelo_id_do_sku(self):
        i = dict(item('TT-SQ'), product_id='1738000000000000001')
        med = {'skuid:1738000000000000001': {'peso': 0.2, 'medidas': [9, 7, 18], 'fonte': 'anuncio'}}
        r = escolher([i], med, EMB)
        self.assertEqual(r['tipo'], 'caixa')  # 18 cm de altura não cabe em envelope de 3 cm
        self.assertEqual(r['numero'], 4)

    def test_lote_por_pacote(self):
        med = {'sku:SQ': {'peso': 0.1, 'fonte': 'planilha'}}
        r = embalagens_do_lote([item('SQ', 1, 'a'), item('SQ', 1, 'b'), item('SQ', 9, 'b')], med, EMB)
        self.assertEqual((r['a']['numero'], r['b']['numero']), (1, 2))


class TestCadastro(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        os.environ['SEPARACAO_MEDIDAS_DIR'] = self.tmp.name
        embalagem.MEMORIA.update(embalagens=None, medidas=None)

    def tearDown(self):
        os.environ.pop('SEPARACAO_MEDIDAS_DIR', None)
        embalagem.MEMORIA.update(embalagens=None, medidas=None)
        self.tmp.cleanup()

    def test_fonte_fraca_nao_apaga_fonte_forte(self):
        registrar('sku:A', 'anuncio', peso=0.4, medidas=[10, 10, 5])
        self.assertFalse(registrar('sku:A', 'planilha', peso=0.9))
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
        lista = embalagem.guardar_embalagens([{'numero': '2', 'tipo': 'caixa', 'nome': ' Caixa  X ', 'medidas': ['10', '8,5', 4], 'peso_max': '2'}])
        self.assertEqual(lista, [{'numero': 2, 'tipo': 'caixa', 'nome': 'Caixa X', 'medidas': [10.0, 8.5, 4.0], 'peso_max': 2.0}])
        embalagem.MEMORIA['embalagens'] = None
        self.assertEqual(embalagem.carregar_embalagens()[0]['nome'], 'Caixa X')


if __name__ == '__main__':
    unittest.main()
