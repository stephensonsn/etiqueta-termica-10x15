# Lote que se limpa sozinho (02/12/2026): a extensão manda os pedidos ainda em aberto no Mercado Livre e no
# TikTok; o que saiu da fila da loja fica marcado como enviado até o fim do dia (04/12) e sai no dia seguinte.
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import app
from pedidos import ErroImportacao, importar_documento, mesclar, saidos_da_loja
from test_pedidos import pacote_ml, tiktok


def lote():
    ml, _ = importar_documento(pacote_ml(), 'ml.xlsx')
    tt, _ = importar_documento(tiktok(), 'tt.xlsx')
    return mesclar(ml, tt)[0]


class TestSincronizar(unittest.TestCase):
    def setUp(self):
        self.antes = (dict(app.STATE), list(app.PENDENTES), set(app.CANCELADAS), dict(app.FORA))
        app.STATE.update(items=lote(), files=['ml.xlsx', 'tt.xlsx'], warnings=['Mercado Livre: pedido 200000000000004 sem prazo'])
        app.PENDENTES.clear(); app.CANCELADAS.clear(); app.FORA.clear()

    def tearDown(self):
        app.STATE.update(self.antes[0]); app.PENDENTES[:] = self.antes[1]
        app.CANCELADAS.clear(); app.CANCELADAS.update(self.antes[2]); app.FORA.clear(); app.FORA.update(self.antes[3])

    def canais(self):
        return sorted({(i['channel'], i['order']) for i in app.STATE['items']})

    def test_pacote_inteiro_fica_se_um_numero_bate(self):
        itens = app.STATE['items']
        # pacote 200000000000001 (2 produtos) aparece só pelo número do envio: fica inteiro
        self.assertEqual({i['order'] for i in saidos_da_loja(itens, 'Mercado Livre', ['48000000001'])}, {'200000000000004'})
        # outro canal nunca sai pela lista do Mercado Livre
        self.assertFalse(any(i['channel'] == 'TikTok Shop' for i in saidos_da_loja(itens, 'Mercado Livre', [])))

    def test_enviado_fica_ate_o_fim_do_dia_e_lote_zera_no_dia_seguinte(self):
        dia = 1796400000  # 04/12/2026 ~ 13h em São Paulo
        r = app.sincronizar({'loja': 'mercadoLivre', 'pedidos': ['#48000000001']}, agora=dia)
        self.assertEqual((r['liberados'], r['aguardando']), (0, 1))  # primeira falta: só anota
        r = app.sincronizar({'loja': 'mercadoLivre', 'pedidos': ['48000000001']}, agora=dia + 100)
        self.assertEqual(r['liberados'], 1)
        # continua no lote, marcado como enviado: a busca pelo final ainda acha
        self.assertIn(('Mercado Livre', '200000000000004'), self.canais())
        self.assertTrue(all(i.get('enviado') for i in app.STATE['items'] if i['order'] == '200000000000004'))
        self.assertFalse(any('200000000000004' in w for w in app.STATE['warnings'] if 'sem prazo' in w))
        # o resto do ML e o TikTok saem no mesmo dia: tudo enviado, nada apagado
        app.sincronizar({'loja': 'mercadoLivre', 'pedidos': [], 'completo': True}, agora=dia + 200)
        app.sincronizar({'loja': 'mercadoLivre', 'pedidos': [], 'completo': True}, agora=dia + 300)
        app.sincronizar({'loja': 'tiktok', 'pedidos': ['999'], 'completo': True}, agora=dia + 300)
        app.sincronizar({'loja': 'tiktok', 'pedidos': ['999']}, agora=dia + 400)
        self.assertEqual(len(self.canais()), 4)
        self.assertTrue(all(i.get('enviado') for i in app.STATE['items']))
        # no dia seguinte: lote zerado como no "Iniciar novo lote"
        self.assertTrue(app.limpar_enviados(dia + 86400))
        self.assertEqual((app.STATE['items'], app.STATE['files'], app.STATE['warnings']), ([], [], []))

    def test_voltou_a_aparecer_esquece(self):
        app.sincronizar({'loja': 'tiktok', 'pedidos': ['1']}, agora=1000)
        app.sincronizar({'loja': 'tiktok', 'pedidos': ['587000000000000001']}, agora=1100)  # leitura ruim corrigida
        r = app.sincronizar({'loja': 'tiktok', 'pedidos': ['1']}, agora=1150)
        self.assertEqual(r['liberados'], 0)
        self.assertIn(('TikTok Shop', '587000000000000001'), self.canais())

    def test_lista_vazia_sem_confirmacao_nao_apaga(self):
        for t in (1000, 2000):
            r = app.sincronizar({'loja': 'mercadoLivre', 'pedidos': []}, agora=t)
            self.assertEqual(r['liberados'], 0)
        self.assertEqual(len(self.canais()), 4)

    def test_loja_invalida(self):
        with self.assertRaises(ErroImportacao):
            app.sincronizar({'loja': 'shopee', 'pedidos': []})


if __name__ == '__main__':
    unittest.main()
