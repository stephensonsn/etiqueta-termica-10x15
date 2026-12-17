"""Cliente do Mac com um servidor falso: login, lote, procura pela etiqueta, embalado sem duplicar, sem rede."""
import json
import logging
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import leitor
from mac import ClienteMac, ErroMac

PACOTE = {"group": "Shopee:BR2600000000001", "canal": "Shopee", "pedido": "2512070000AAA", "pacote": "", "comprador": "Cliente Teste",
          "final": "0001", "rastreio": "BR2600000000001", "codigo": "BR2600000000001", "embalado": None,
          "itens": [{"titulo": "Copo", "variacao": "Azul", "quantidade": 2}]}


class Falso:
    def __init__(self):
        self.embalados, self.lote_chamadas = [], 0
        dono = self

        class H(BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def _r(self, cod, obj):
                b = json.dumps(obj).encode()
                self.send_response(cod)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(b)))
                self.end_headers()
                self.wfile.write(b)

            def do_POST(self):
                corpo = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                if self.path == "/bancada/entrar":
                    if corpo["senha"] != "senha-de-teste":
                        return self._r(401, {"erro": "usuário ou senha não conferem"})
                    return self._r(200, {"token": "a" * 64, "usuario": "ana", "nome": "Ana", "expira": (time.time() + 3600) * 1000})
                if self.headers.get("Authorization") != "Bearer " + "a" * 64:
                    return self._r(401, {"erro": "entre de novo"})
                dono.embalados.append(corpo)
                return self._r(200, {"ok": True})

            def do_GET(self):
                if self.headers.get("Authorization") != "Bearer " + "a" * 64:
                    return self._r(401, {"erro": "entre de novo"})
                dono.lote_chamadas += 1
                return self._r(200, {"pacotes": [PACOTE], "total": 1, "embalados": 0})

        self.srv = ThreadingHTTPServer(("127.0.0.1", 0), H)
        threading.Thread(target=self.srv.serve_forever, daemon=True).start()
        self.endereco = f"http://127.0.0.1:{self.srv.server_address[1]}"


def test_login_lote_procura_e_embalado(tmp_path):
    f = Falso()
    m = ClienteMac(f.endereco, str(tmp_path), logging.getLogger("t"))
    try:
        m.entrar("ana", "errada")
        assert False, "senha errada não entra"
    except ErroMac as e:
        assert "não conferem" in str(e)
    m.entrar("ana", "senha-de-teste")
    assert m.logado and m.operador == "ana"
    assert "senha-de-teste" not in (tmp_path / "sessao-mac.json").read_text(), "senha nunca vai para o disco"
    m.atualizar_lote()
    assert m.procurar("BR2600000000001")["pedido"] == "2512070000AAA"
    assert m.procurar("2512070000AAA")["final"] == "0001", "acha também pelo número do pedido"
    assert m.procurar("123") is None

    info = leitor.identificar("BR2600000000001", [], 5, m.procurar)
    assert info["no_lote"] and info["comprador"] == "Cliente Teste" and info["itens"][0]["quantidade"] == 2
    fora = leitor.identificar("AB123456789BR", [{"canal": "Correios", "padrao": "^[A-Z]{2}\\d{9}BR$"}], 5, m.procurar)
    assert fora["canal"] == "Correios" and fora["no_lote"] is False
    assert leitor.identificar("7891234567890", [], 5, m.procurar) is None, "EAN do produto não dispara"

    m.avisar_embalado(PACOTE["group"], "video1")
    m.avisar_embalado(PACOTE["group"], "video1")
    assert len(m.fila) == 1, "o mesmo vídeo não entra duas vezes"
    assert m.lote["pacotes"][0]["embalado"]["video"] == "video1", "a tela já mostra embalado"
    assert m.enviar_fila() == 1 and f.embalados[0]["video"] == "video1"
    assert m.fila == []

    # cópia do lote em disco: outro cliente (bancada reiniciada, sem rede) ainda reconhece a etiqueta
    f.srv.shutdown()
    f.srv.server_close()
    m2 = ClienteMac(f.endereco, str(tmp_path), logging.getLogger("t"))
    assert m2.procurar("BR2600000000001")
    m2.avisar_embalado(PACOTE["group"], "video2")
    try:
        m2.enviar_fila()
    except ErroMac:
        pass
    assert len(ClienteMac(f.endereco, str(tmp_path), logging.getLogger("t")).fila) == 1, "pendente fica em disco"


def test_sem_endereco_funciona_sem_lote(tmp_path):
    m = ClienteMac("", str(tmp_path), logging.getLogger("t"), procurar=lambda: [])
    assert m.procurar("BR2600000000001") is None
    assert m.resumo()["situacao"] == "procurando o Mac na rede" and m.resumo()["auto"]


def test_gravar_ao_mesmo_tempo_nao_quebra(tmp_path):
    """Login e atualização automática gravam o lote juntos: cada um usa seu próprio arquivo temporário."""
    import threading as th
    alvo = str(tmp_path / "lote-cache.json")
    erros = []

    def grava(n):
        try:
            for i in range(50):
                ClienteMac._gravar(alvo, {"n": n, "i": i})
        except Exception as e:
            erros.append(e)
    fios = [th.Thread(target=grava, args=(n,)) for n in range(4)]
    [f.start() for f in fios]
    [f.join() for f in fios]
    assert not erros and json.loads(open(alvo).read())["i"] == 49
