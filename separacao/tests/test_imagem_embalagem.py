import unittest

import embalagem
from pdf_checklist import IconeEmbalagem

PNG = b'\x89PNG\r\n\x1a\n' + b'x' * 20


class ImagemEmbalagem(unittest.TestCase):
    def setUp(self):
        embalagem.MEMORIA.update(embalagens=None, quando_nao_cabe=None)
        embalagem.IMAGENS_MEMORIA.clear()

    def test_envelopes_e_caixa_vem_com_imagem(self):
        for e in embalagem.carregar_embalagens():
            dado, por_cima = embalagem.imagem_da_embalagem(e)
            self.assertTrue(dado.startswith(b'\x89PNG'))
            self.assertFalse(por_cima)  # P, M e G já têm a letra desenhada
        dado, por_cima = embalagem.imagem_da_embalagem({'numero': None, 'tipo': 'caixa', 'sigla': 'CX'})
        self.assertTrue(dado and por_cima)  # caixa padrão: sigla escrita por cima

    def test_imagem_enviada_substitui_e_pode_voltar(self):
        embalagem.guardar_imagem(2, PNG)
        self.assertEqual(embalagem.imagem_da_embalagem({'numero': 2, 'tipo': 'envelope'}), (PNG, False))
        m = next(e for e in embalagem.embalagens_com_imagem() if e['numero'] == 2)
        self.assertTrue(m['imagem_propria'])
        embalagem.guardar_imagem(2, None)
        self.assertNotEqual(embalagem.imagem_da_embalagem({'numero': 2, 'tipo': 'envelope'})[0], PNG)

    def test_recusa_nao_png_e_embalagem_inexistente(self):
        with self.assertRaises(ValueError):
            embalagem.guardar_imagem(1, b'GIF89a')
        with self.assertRaises(ValueError):
            embalagem.guardar_imagem(99, PNG)

    def test_tamanho_fixo_no_a4(self):
        a = IconeEmbalagem({'numero': 1, 'tipo': 'envelope', 'sigla': 'P', 'volumes': 1}, 'Helvetica')
        b = IconeEmbalagem({'numero': 3, 'tipo': 'envelope', 'sigla': 'G', 'volumes': 1}, 'Helvetica')
        self.assertEqual(a.wrap(), b.wrap())


if __name__ == '__main__':
    unittest.main()
