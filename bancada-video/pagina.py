"""Página local da bancada (só 127.0.0.1), aberta em tela cheia no navegador do computador da bancada.

Telas (pagina.html): Entrar, Armazenamento (Google Drive ou só neste computador), Lote de hoje, Embalando,
Vídeos e reclamações e Câmeras. O login do Google volta em "/" (?code=&state=): GET de navegação, sem Origin.
Esta parte só serve dados: estado, lote, busca, câmera ao vivo (MJPEG), vídeo, kit de prova, Copiar link e Proteger.
"""
import json
import os
import re
import socket
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

import cv2

PASTA = os.path.dirname(os.path.abspath(__file__))
HTML = os.path.join(PASTA, "pagina.html")
ICONES = os.path.join(PASTA, "icones", "icones.js")
BIPE = os.path.join(PASTA, "sons", "bipe-leitor.mp3")   # som do leitor de código de barras (fora do git)
ROTULOS = {"gravado": "Na fila de envio", "enviado": "Na nuvem", "erro": "Erro",
           "youtube_apagado": "Apagado (passou de 90 dias)"}


def _resumo(v):
    estado = v.get("estado", "")
    rotulo = ROTULOS.get(estado, estado)
    rid = v.get("youtube_id", "")
    if rid.startswith("SIM-") and estado == "enviado":
        rotulo = "Teste, não enviado"
    if v.get("protegido") and estado != "youtube_apagado":
        rotulo = "Protegido"
    return {
        "id": v["id"], "final": v.get("final", ""), "rastreio": v.get("rastreio", ""), "canal": v.get("canal", ""),
        "pedido": v.get("pedido", ""), "comprador": v.get("comprador", ""), "itens": v.get("itens", []),
        "operador": v.get("operador", ""), "modalidade": v.get("modalidade", ""),
        "embalagem": __import__("leitor").texto_embalagem(v.get("embalagem")), "inicio": v.get("inicio", 0), "duracao": v.get("duracao", 0),
        "estado": estado, "rotulo": rotulo, "protegido": bool(v.get("protegido")), "simulado": rid.startswith("SIM-"),
        "na_nuvem": bool(rid) and not rid.startswith("SIM-") and estado == "enviado", "nuvem": v.get("nuvem", ""),
        "link": v.get("link", ""), "local": bool(v.get("arquivo") and os.path.exists(v["arquivo"])),
        "marcas": v.get("marcas", []), "erro": v.get("erro", ""),
    }


def criar_handler(bancada, log, login_drive=None, criar_canal=None):
    _conta_lida = [0.0]

    class H(BaseHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def _local(self):
            # a página só atende o próprio computador (o navegador da bancada); outra origem é recusada
            host = (self.headers.get("Host") or "").split(":")[0]
            origem = self.headers.get("Origin") or ""
            return host in ("127.0.0.1", "localhost") and (not origem or re.match(r"^http://(127\.0\.0\.1|localhost)(:\d+)?$", origem))

        def _json(self, dado, codigo=200):
            corpo = json.dumps(dado, ensure_ascii=False).encode()
            self.send_response(codigo)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(corpo)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(corpo)

        def _bytes(self, corpo, tipo, nome=None):
            self.send_response(200)
            self.send_header("Content-Type", tipo)
            self.send_header("Content-Length", str(len(corpo)))
            self.send_header("Cache-Control", "no-store")
            if nome:
                self.send_header("Content-Disposition", f'attachment; filename="{nome}"')
            self.end_headers()
            self.wfile.write(corpo)

        def _arquivo(self, caminho, tipo, nome=None):
            tamanho = os.path.getsize(caminho)
            ini, fim = 0, tamanho - 1
            m = re.match(r"bytes=(\d*)-(\d*)", self.headers.get("Range", ""))
            if m:
                ini = int(m.group(1) or 0)
                fim = min(int(m.group(2)) if m.group(2) else tamanho - 1, tamanho - 1)
                self.send_response(206)
                self.send_header("Content-Range", f"bytes {ini}-{fim}/{tamanho}")
            else:
                self.send_response(200)
            self.send_header("Content-Type", tipo)
            self.send_header("Accept-Ranges", "bytes")
            self.send_header("Content-Length", str(fim - ini + 1))
            if nome:
                self.send_header("Content-Disposition", f'attachment; filename="{nome}"')
            self.end_headers()
            with open(caminho, "rb") as f:
                f.seek(ini)
                falta = fim - ini + 1
                while falta > 0:
                    parte = f.read(min(1 << 16, falta))
                    if not parte:
                        break
                    try:
                        self.wfile.write(parte)
                    except (BrokenPipeError, ConnectionResetError):
                        return
                    falta -= len(parte)

        def _drive(self):
            """Armazenamento: destino escolhido, conta do Google (lida em segundo plano) e espaço do disco."""
            destino = bancada.cfg.get("nuvem", "drive")
            livre = None
            try:
                livre = __import__("shutil").disk_usage(bancada.cfg["pasta_videos"]).free
            except OSError:
                pass
            base = {"usa": destino in ("drive", "nenhuma"), "destino": destino, "disco_livre": livre,
                    "guardar_local_dias": bancada.cfg.get("local_guardar_dias", 30)}
            if not login_drive:
                return {**base, "conectado": False, "situacao": "", "conta": None, "credencial": False}
            if login_drive.conectado and destino == "drive" and bancada.envio.canal is None and criar_canal:
                bancada.envio.trocar_canal(criar_canal(), so_local=False)     # acabou de logar: começa a enviar
            conta = login_drive._conta
            if login_drive.conectado and conta is None and time.time() - _conta_lida[0] > 60:
                _conta_lida[0] = time.time()
                threading.Thread(target=login_drive.conta, daemon=True).start()
            credencial = bool(login_drive.cliente())
            return {**base, "conectado": login_drive.conectado, "situacao": login_drive.situacao, "conta": conta,
                    "credencial": credencial}

        def _mjpeg(self):
            self.send_response(200)
            self.send_header("Content-Type", "multipart/x-mixed-replace; boundary=quadro")
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            ultimo = None
            fim = time.time() + 3600                     # o navegador reabre sozinho depois de 1 h
            while time.time() < fim and not bancada.parar.is_set():
                img = bancada.ultima_previa
                if img is not None and img is not ultimo:
                    ultimo = img
                    ok, jpg = cv2.imencode(".jpg", img, [cv2.IMWRITE_JPEG_QUALITY, 70])
                    try:
                        self.wfile.write(b"--quadro\r\nContent-Type: image/jpeg\r\nContent-Length: "
                                         + str(len(jpg)).encode() + b"\r\n\r\n" + jpg.tobytes() + b"\r\n")
                    except (BrokenPipeError, ConnectionResetError, socket.error):
                        return
                time.sleep(0.2)

        def do_GET(self):
            if not self._local():
                return self.send_error(403)
            u = urlparse(self.path)
            q = parse_qs(u.query)
            if u.path == "/" and ("state" in q) and login_drive:
                # volta do Google: troca o código pelo token e leva para a tela Armazenamento
                try:
                    login_drive.retorno(q)
                    if bancada.cfg.get("nuvem") != "drive":
                        bancada.trocar_nuvem("drive")
                    elif criar_canal:
                        bancada.envio.trocar_canal(criar_canal(), so_local=False)
                    destino = "/#armazenamento=ok"
                except Exception as e:
                    log.warning("login do Google: %s", e)
                    from urllib.parse import quote
                    destino = "/#armazenamento=" + quote(str(e)[:200])
                self.send_response(303)
                self.send_header("Location", destino)
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                return
            if u.path == "/":
                with open(HTML, "rb") as f:
                    return self._bytes(f.read(), "text/html; charset=utf-8")
            if u.path == "/icones.js":
                with open(ICONES, "rb") as f:
                    return self._bytes(f.read(), "text/javascript; charset=utf-8")
            if u.path == "/bipe.mp3":
                if not os.path.exists(BIPE):
                    return self.send_error(404, "sem arquivo de bipe: a página usa o tom de reserva")
                with open(BIPE, "rb") as f:
                    return self._bytes(f.read(), "audio/mpeg")
            if u.path == "/api/estado":
                fila = [_resumo(v) for v in bancada.indice.todos()[:12]]
                mac = bancada.mac.resumo() if bancada.mac else {"situacao": "sem Mac", "logado": False, "endereco": ""}
                return self._json({"agora": bancada.estado(), "mac": mac, "drive": self._drive(), "ultimos": fila})
            if u.path == "/api/lote":
                pacotes = bancada.mac.lote.get("pacotes", []) if bancada.mac else []
                return self._json({"pacotes": pacotes, "quando": bancada.mac.lote.get("quando", 0) if bancada.mac else 0})
            if u.path == "/api/busca":
                termo = q.get("q", [""])[0]
                return self._json([_resumo(v) for v in bancada.indice.buscar(termo)[:50]])
            if u.path == "/api/cameras":
                return self._json({"cameras": bancada.lista_cameras(), "gravando": bool(bancada.maquina.atual)})
            m = re.match(r"^/camera/(\d{1,2})\.jpg$", u.path)
            if m:
                from cameras import foto_pequena
                jpg = foto_pequena(bancada.foto_camera(int(m.group(1))))
                if not jpg:
                    return self.send_error(404, "a câmera não mandou imagem")
                return self._bytes(jpg, "image/jpeg")
            if u.path == "/ao-vivo.mjpg":
                return self._mjpeg()
            if u.path == "/previa.jpg":
                img = bancada.ultima_previa
                if img is None:
                    return self.send_error(404)
                ok, jpg = cv2.imencode(".jpg", img, [cv2.IMWRITE_JPEG_QUALITY, 70])
                return self._bytes(jpg.tobytes(), "image/jpeg")
            m = re.match(r"^/(video|prova)/([\w.-]+)$", u.path)
            if m:
                v = bancada.indice.obter(m.group(2))
                if not v or not v.get("arquivo") or not os.path.exists(v["arquivo"]):
                    return self.send_error(404, "o vídeo não está mais neste computador")
                nome = f"embalagem-{v.get('pedido') or v.get('final')}"
                if m.group(1) == "video":
                    return self._arquivo(v["arquivo"], "video/mp4", nome + ".mp4" if q.get("baixar") else None)
                import prova
                try:
                    jpg = prova.gerar(v, v.get("link", ""))
                except Exception as e:
                    log.error("prova de %s não gerada: %s", v.get("final"), e)
                    return self.send_error(500, "não consegui montar a prova")
                log.info("prova baixada: %s %s", v.get("final"), v.get("pedido", ""))
                return self._bytes(jpg, "image/jpeg", nome + "-prova.jpg")
            self.send_error(404)

        def do_POST(self):
            if not self._local():
                return self.send_error(403)
            u = urlparse(self.path)
            n = int(self.headers.get("Content-Length") or 0)
            if n > 64 * 1024:
                return self._json({"erro": "pedido grande demais"}, 413)
            try:
                corpo = json.loads(self.rfile.read(n) or b"{}")
            except ValueError:
                return self._json({"erro": "JSON inválido"}, 400)
            try:
                if u.path == "/api/entrar":
                    if not bancada.mac or not bancada.mac.endereco:
                        return self._json({"erro": "o Mac ainda não foi encontrado na rede: ligue Configurações > Bancada na rede no painel"}, 400)
                    s = bancada.mac.entrar(str(corpo.get("usuario", "")).strip().lower(), str(corpo.get("senha", "")), socket.gethostname())
                    try:
                        bancada.mac.atualizar_lote()
                    except Exception as e:
                        log.warning("lote não veio logo depois do login: %s", e)
                    return self._json({"ok": True, "nome": s.get("nome", "")})
                if u.path in ("/api/senha/esqueci", "/api/senha/redefinir"):
                    if not bancada.mac or not bancada.mac.endereco:
                        return self._json({"erro": "o Mac ainda não foi encontrado na rede"}, 400)
                    if u.path.endswith("esqueci"):
                        return self._json(bancada.mac.esqueci(corpo.get("usuario", "")))
                    if len(str(corpo.get("senha", ""))) < 8:
                        return self._json({"erro": "a senha precisa de pelo menos 8 caracteres"}, 400)
                    if str(corpo.get("senha", "")) != str(corpo.get("repetir", corpo.get("senha", ""))):
                        return self._json({"erro": "as duas senhas não são iguais"}, 400)
                    return self._json(bancada.mac.redefinir(corpo.get("usuario", ""), corpo.get("codigo", ""), corpo.get("senha", "")))
                if u.path == "/api/sair":
                    if bancada.mac:
                        bancada.mac.sair()
                    return self._json({"ok": True})
                if u.path == "/api/lote/atualizar":
                    return self._json({"pacotes": bancada.mac.atualizar_lote().get("pacotes", [])} if bancada.mac else {"pacotes": []})
                if u.path == "/api/drive/login":
                    if not login_drive:
                        return self._json({"erro": "login do Google indisponível"}, 400)
                    return self._json({"url": login_drive.url_login()})
                if u.path == "/api/drive/desconectar":
                    if login_drive:
                        login_drive.desconectar()
                        bancada.envio.trocar_canal(None)
                    return self._json(self._drive())
                if u.path == "/api/armazenamento":
                    bancada.trocar_nuvem(str(corpo.get("destino", "")))
                    return self._json(self._drive())
                if u.path == "/api/mac/procurar":
                    if not bancada.mac or not bancada.mac.auto:
                        return self._json({"erro": "o endereço do Mac está fixo no config.json"}, 400)
                    threading.Thread(target=bancada.mac.procurar_mac, daemon=True).start()
                    return self._json({"ok": True})
                if u.path == "/api/mac/usar":
                    if not bancada.mac:
                        return self._json({"erro": "sem Mac"}, 400)
                    bancada.mac.usar(str(corpo.get("endereco", "")))
                    return self._json(bancada.mac.resumo())
                if u.path == "/api/cameras":
                    lado = corpo.get("lado")
                    novos = bancada.trocar_cameras(corpo.get("principal"), lado if lado not in ("", None) else None)
                    return self._json({"ok": True, "cameras": novos})
                if u.path == "/api/proteger":
                    if not bancada.indice.obter(corpo.get("id", "")):
                        return self._json({"erro": "vídeo não encontrado"}, 404)
                    return self._json(_resumo(bancada.envio.proteger(corpo["id"])))
                if u.path == "/api/link":
                    if not bancada.indice.obter(corpo.get("id", "")):
                        return self._json({"erro": "vídeo não encontrado"}, 404)
                    return self._json({"link": bancada.envio.link(corpo["id"])})
            except Exception as e:
                log.warning("página: %s falhou: %s", u.path, e)
                return self._json({"erro": str(e)}, 400)
            self.send_error(404)

    return H


def iniciar_pagina(bancada, porta, log, login_drive=None, criar_canal=None):
    srv = ThreadingHTTPServer(("127.0.0.1", porta), criar_handler(bancada, log, login_drive, criar_canal))
    srv.daemon_threads = True
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv
