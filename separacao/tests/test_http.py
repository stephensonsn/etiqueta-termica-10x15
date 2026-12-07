import base64
from http.client import HTTPConnection
import json
from pathlib import Path
import sys
import threading
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import app
from test_pedidos import pacote_ml, tiktok
from pedidos import importar_documento


class TestHTTP(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = app.Servidor(('127.0.0.1', 0), app.Handler)
        cls.port = cls.server.server_port
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        cls.thread.join()

    def setUp(self):
        app.STATE.update(items=[], files=[], warnings=[])

    def call(self, route, data=None, token=True, origin=None, host=None):
        connection = HTTPConnection('127.0.0.1', self.port, timeout=10)
        headers = {'Content-Type': 'application/json'}
        if token:
            headers['X-Session-Token'] = app.TOKEN
        if origin:
            headers['Origin'] = origin
        if host:
            headers['Host'] = host
        connection.request('POST' if data is not None else 'GET', route,
                           json.dumps(data) if data is not None else None, headers)
        result = connection.getresponse()
        status, content_type, raw = result.status, result.getheader('Content-Type'), result.read()
        connection.close()
        return status, raw if content_type == 'application/pdf' else json.loads(raw)

    def test_health(self):
        status, data = self.call('/api/health')
        self.assertEqual(status, 200)
        self.assertEqual(data['app'], app.APP)

    def test_no_token(self):
        self.assertEqual(self.call('/api/reset', {}, token=False)[0], 403)

    def test_bad_origin(self):
        self.assertEqual(self.call('/api/reset', {}, origin='https://site.example')[0], 403)

    def test_bad_host(self):
        self.assertEqual(self.call('/api/health', host='evil.example')[0], 403)

    def test_empty_and_stale_selection(self):
        self.assertEqual(self.call('/api/pdf', {'ids': []})[0], 422)
        self.assertEqual(self.call('/api/pdf', {'ids': ['missing']})[0], 422)

    def test_partial_requires_confirmation(self):
        app.STATE['items'], _ = importar_documento(pacote_ml(), 'ml.xlsx')
        data = {'ids': [app.STATE['items'][0]['id']]}
        self.assertEqual(self.call('/api/pdf', data)[0], 422)
        status, pdf = self.call('/api/pdf', dict(data, allow_partial=True))
        self.assertEqual(status, 200)
        self.assertTrue(pdf.startswith(b'%PDF-'))

    def test_embalado_marca_pacote_inteiro_e_sobrevive_a_reimportar(self):
        from pedidos import mesclar
        app.STATE['items'], _ = importar_documento(pacote_ml(), 'ml.xlsx')
        grupo = app.STATE['items'][0]['group']
        self.assertEqual(self.call('/api/embalado', {'group': 'nao-existe'})[0], 422)
        status, r = self.call('/api/embalado', {'group': grupo, 'video': 'v1', 'link': 'https://x', 'operador': 'Ana'})
        self.assertEqual(status, 200)
        do_grupo = [i for i in app.STATE['items'] if i['group'] == grupo]
        self.assertEqual(r['itens'], len(do_grupo))
        self.assertTrue(all(i['embalado']['operador'] == 'Ana' for i in do_grupo))
        self.assertTrue(all('embalado' not in i for i in app.STATE['items'] if i['group'] != grupo))
        self.call('/api/embalado', {'group': grupo, 'video': 'v1', 'operador': 'Ana'})   # repetir não duplica
        novos, _ = importar_documento(pacote_ml(), 'ml2.xlsx')
        juntos, _ = mesclar(app.STATE['items'], novos)
        self.assertTrue(all(i.get('embalado') for i in juntos if i['group'] == grupo))

    def test_import_atomic(self):
        data = {'files': [{'name': 'ok.xlsx', 'data': base64.b64encode(b'fake').decode()},
                          {'name': 'invalid.txt', 'data': ''}]}
        with patch.object(app, 'extrair_xlsx', return_value=tiktok()):
            self.assertEqual(self.call('/api/import', data)[0], 422)
        self.assertEqual(app.STATE['items'], [])

    def test_import_duplicate_and_reset(self):
        data = {'files': [{'name': 'ok.xlsx', 'data': base64.b64encode(b'fake').decode()}]}
        with patch.object(app, 'extrair_xlsx', return_value=tiktok()):
            status, first = self.call('/api/import', data)
            self.assertEqual((status, first['added']), (200, 1))
            status, second = self.call('/api/import', data)
            self.assertEqual((status, second['duplicates'], second['added']), (200, 1, 0))
        self.assertEqual(self.call('/api/reset', {})[0], 200)
        self.assertEqual(app.STATE['items'], [])



class TestServidorSemDNS(unittest.TestCase):
    def test_abre_a_porta_sem_consultar_o_dns(self):
        # 03/12/2026: getfqdn levou ~35 s no Mac do GitHub e a separação não respondia a tempo
        with patch('socket.getfqdn', side_effect=AssertionError('consultou o DNS')):
            srv = app.Servidor(('127.0.0.1', 0), app.Handler)
        try:
            self.assertEqual(srv.server_name, '127.0.0.1')
            self.assertGreater(srv.server_port, 0)
        finally:
            srv.server_close()


if __name__ == '__main__':
    unittest.main()
