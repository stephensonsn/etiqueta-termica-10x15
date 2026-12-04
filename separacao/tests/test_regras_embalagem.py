from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import embalagem
from embalagem import EMBALAGENS_PADRAO, escolher, regras_padrao, validar_regras
from pdf_checklist import gerar_pdf

EMB = [dict(e) for e in EMBALAGENS_PADRAO]
REGRAS = regras_padrao(EMB)


def item(titulo, qtd=1, grupo='g1', sku='X'):
    return {'channel': 'Mercado Livre', 'sku': sku, 'product_id': '', 'title': titulo, 'variation': '',
            'quantity': qtd, 'group': grupo, 'id': sku + grupo}


def sigla(itens, medidas=None, regras=REGRAS):
    return escolher(itens, medidas or {}, EMB, 'caixa', regras)['sigla']


class RegrasPorProduto(unittest.TestCase):
    def test_manteiga_ate_2_no_p_e_3_sobe(self):
        t = 'Squishy Manteiga Butter Antiestresse Macio'
        self.assertEqual(sigla([item(t, 1)]), 'P')
        self.assertEqual(sigla([item(t, 2)]), 'P')  # manteiga e squishy servem: empata em palavras, vale a primeira (manteiga)
        self.assertEqual(sigla([item(t, 3)]), 'M')

    def test_gummy_bear_2_no_p(self):
        self.assertEqual(sigla([item('Squishy Urso Gummy Bear Led Pisca', 2)]), 'P')
        self.assertEqual(sigla([item('Squishy Urso Gummy Bear Led Pisca', 3)]), 'M')

    def test_squishy_padrao_vai_no_m(self):
        self.assertEqual(sigla([item('Squishy mini 3 em 1 com led', 1)]), 'M')

    def test_mais_palavras_vence(self):
        regras = validar_regras([{'palavras': 'squishy', 'ate': 3, 'embalagem': 2}, {'palavras': 'squishy manteiga', 'ate': 2, 'embalagem': 1}])
        self.assertEqual(sigla([item('Squishy Manteiga', 1)], regras=regras), 'P')

    def test_regra_vence_escolha_gravada(self):
        chave = 'sku:X'
        medidas = {chave: {'fonte': 'escolha', 'embalagem': 2, 'qtd': 3}}
        self.assertEqual(sigla([item('Squishy Manteiga', 1)], medidas), 'P')

    def test_regra_de_embalagem_apagada_nao_vale(self):
        regras = validar_regras([{'palavras': 'manteiga', 'ate': 2, 'embalagem': 9}])
        r = escolher([item('Squishy Manteiga', 1)], {}, EMB, 'caixa', regras)
        self.assertTrue(r.get('faltam'))

    def test_palavra_inteira_e_sem_acento(self):
        regras = validar_regras([{'palavras': 'Pão', 'ate': 1, 'embalagem': 1}])
        self.assertEqual(sigla([item('Squishy PAO de forma', 1)], regras=regras), 'P')
        self.assertTrue(escolher([item('Squishy paozinho', 1)], {}, EMB, 'caixa', regras).get('faltam'))


class FlexTurboNoA4(unittest.TestCase):
    def test_modalidade_entra_no_pdf(self):
        it = {**item('Squishy', 1), 'id': 'a', 'code': '48700085259', 'final': '85259', 'buyer': 'Ana', 'tracking': '',
              'status': '', 'ship_date': ''}
        sem = gerar_pdf([it])
        com = gerar_pdf([it], modalidades={'48700085259': 'Flex'})
        self.assertGreater(len(com), len(sem))


if __name__ == '__main__':
    unittest.main()
