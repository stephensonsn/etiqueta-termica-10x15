"""Bancada de vídeo: grava a embalagem de cada pedido, ligada ao rastreio lido na etiqueta.

Uso:
  python bancada.py                  roda a bancada (câmeras da config)
  python bancada.py --fonte v.mp4    roda com um vídeo no lugar da câmera 1 (teste)
  python bancada.py cameras          lista as webcams que respondem
  python bancada.py login            login do YouTube (uma vez; quem faz é o dono da conta)
  python bancada.py enviar           manda agora o que está na fila
  python bancada.py limpar           apaga cópias locais enviadas e vídeos do YouTube com mais de 90 dias
  python bancada.py proteger 82641   protege (não apaga nunca) o vídeo desse final ou rastreio
"""
import argparse
import os
import platform
import re
import shutil
import signal
import socket
import subprocess
import sys
import threading
import time

import cv2

import leitor
from cameras import Camera, Previas, listar_cameras, listar_detalhes, montar
from cena import Cena
from visao import Visao
from comum import gravar_no_config, carregar_config, iniciar_log
from gravador import Gravador, codificador, desenhar_caixas, ffmpeg_exe
from indice import Indice, sha256
from maquina import Maquina
from youtube import CanalSimulado, CanalYouTube, Envio

PASTA_BANCADA = os.path.dirname(os.path.abspath(__file__))


def apito():
    try:
        if platform.system() == "Darwin":
            subprocess.Popen(["afplay", "/System/Library/Sounds/Tink.aiff"])
        elif platform.system() == "Windows":
            import winsound
            winsound.MessageBeep()
        elif shutil.which("paplay") and os.path.exists("/usr/share/sounds/freedesktop/stereo/complete.oga"):
            subprocess.Popen(["paplay", "/usr/share/sounds/freedesktop/stereo/complete.oga"])
        else:
            sys.stdout.write("\a")
            sys.stdout.flush()
    except Exception:
        pass


def criar_canal(cfg, log):
    """Drive: só envia depois do login pelo botão do Google (antes disso o vídeo fica na fila, no computador).
    YouTube (v1): desligado = modo de teste simulado. Nenhuma: só no computador."""
    if cfg.get("nuvem") == "drive":
        if os.path.exists(cfg["drive"]["token"]):
            from nuvem_drive import ApiDrive, CanalDrive
            return CanalDrive(ApiDrive(cfg["drive"]["token"]), log)
        return None
    if cfg.get("nuvem") == "nenhuma":
        return None
    yt = cfg["youtube"]
    if yt["ligado"]:
        return CanalYouTube(yt["segredo_cliente"], yt["token"], yt["playlist_protegidos"], log)
    return CanalSimulado(os.path.join(cfg["pasta_logs"], "simulado.jsonl"))


class Bancada:
    def __init__(self, cfg, log, fontes, envio=None, relogio=time.time, cena=None, mac=None, visao=None):
        self.cfg, self.log, self.fontes, self.relogio = cfg, log, fontes, relogio
        self.mac = mac                      # cliente da ponte do Mac (lote do dia, login, embalado); None = sem Mac
        self.eventos = []                   # bipes e avisos para a página: (instante, tipo, texto)
        if envio is None:
            indice = Indice(os.path.join(cfg["pasta_videos"], "indice.jsonl"))
            envio = Envio(indice, criar_canal(cfg, log), cfg, log)
        self.envio, self.indice = envio, envio.indice
        self.cena = cena or Cena(log)
        self.visao = visao or Visao(cfg, log)       # produtos na bancada; sem modelos fica desligada
        self.maquina = Maquina(cfg["fim_automatico_seg"], cfg["duracao_maxima_seg"], cfg["zona_limiar"])
        self.gravador = None
        self._fechando = []
        self._prox_analise = 0.0
        self.ultima_obs = None
        self.ultima_previa = None
        self._caixas, self._caixas_ate = [], 0.0       # quadrado com o pedido em volta da etiqueta lida
        self._prox_previa = 0.0
        self.parar = threading.Event()
        self.previas = Previas()                                    # fotos da tela Câmeras
        self.abrir_camera = lambda i: Camera(i, cfg["largura"], cfg["altura"], log)
        self._trava_cameras = threading.Lock()

    # ---- estado para a página
    def estado(self):
        g = self.maquina.atual
        agora = self.relogio()
        return {
            "gravando": bool(g),
            "final": g.info["final"] if g else "",
            "rastreio": g.info["rastreio"] if g else "",
            "canal": g.info["canal"] if g else "",
            "pedido": g.info.get("pedido", "") if g else "",
            "comprador": g.info.get("comprador", "") if g else "",
            "itens": g.info.get("itens", []) if g else [],
            "embalagem": leitor.texto_embalagem(g.info.get("embalagem")) if g else "",
            "embalagem_falta": bool(g and (g.info.get("embalagem") or {}).get("falta")),
            "modalidade": g.info.get("modalidade", "") if g else "",
            "no_lote": g.info.get("no_lote") if g else None,
            "cancelado": g.info.get("cancelado") if g else None,
            "group": g.info.get("group", "") if g else "",
            "inicio": g.inicio if g else 0,
            "operador": self.operador(),
            "eventos": self.eventos[-10:],
            "visao": self.visao.ligada,
            "conferencia": self.visao.parcial() if g else [],
            "alertas_visao": self.visao.alertas() if g else [],
            "cameras": len(self.fontes),
            "camera_ok": bool(self.fontes and getattr(self.fontes[0], "ok", True)),
            "cameras_escolhidas": [f.fonte for f in self.fontes if isinstance(getattr(f, "fonte", None), int)],
            "segundos": int(agora - g.inicio) if g else 0,
            "marcas": g.marcas if g else [],
            "maos": self.ultima_obs.maos if self.ultima_obs else 0,
            "zonas": self.ultima_obs.zonas if self.ultima_obs else (0, 0, 0),
            "youtube": self.cfg["youtube"]["ligado"],
            "nuvem": self.cfg.get("nuvem", "youtube"),
            "nuvem_ligada": self.envio.canal is not None,
            "aviso_espaco": self.envio.aviso_espaco,
            "espaco": self.envio.espaco,
            "pausa_envio_ate": self.envio.pausa_ate,
        }

    # ---- escolha da câmera pela página (16/12/2026)
    def em_uso(self):
        return {f.fonte: f for f in self.fontes if isinstance(getattr(f, "fonte", None), int) and getattr(f, "ok", True)}

    def trocar_nuvem(self, destino):
        """Armazenamento (17/12/2026): "drive" (recomendado) ou "nenhuma" (só neste computador, apaga em 30 dias).
        Vale na hora e fica no config.json. Recusa no meio de um pacote."""
        if destino not in ("drive", "nenhuma"):
            raise ValueError("destino: drive ou nenhuma")
        if self.maquina.atual:
            raise ValueError("termine o pacote antes de trocar onde guardar")
        if self.cfg.get("nuvem") == destino:
            return destino
        self.cfg["nuvem"] = destino
        arq = self.cfg.get("_arquivo")
        if arq:
            gravar_no_config(arq, "nuvem", destino)
        criar = getattr(self, "criar_canal", None)
        self.envio.trocar_canal(criar() if (criar and destino == "drive") else None, so_local=destino == "nenhuma")
        self.log.info("armazenamento: %s", "Google Drive" if destino == "drive" else "só neste computador")
        return destino

    def trocar_cameras(self, principal, lado=None):
        """Troca a câmera de cima (principal) e a de lado (opcional) com a bancada rodando.
        Recusa durante uma gravação; se a nova não abrir, volta para a anterior. Grava no config.json."""
        if self.maquina.atual:
            raise ValueError("termine o pacote antes de trocar a câmera")
        if not isinstance(principal, int) or principal < 0:
            raise ValueError("escolha a câmera de cima")
        if lado is not None and (not isinstance(lado, int) or lado < 0 or lado == principal):
            raise ValueError("a câmera de lado tem que ser outra")
        novos = [principal] + ([lado] if lado is not None else [])
        with self._trava_cameras:
            antigas = self.fontes
            reaproveita = dict(self.em_uso())
            abertas = []
            for i in novos:
                if i in reaproveita:
                    abertas.append(reaproveita.pop(i))
                    continue
                self.previas.soltar(i)
                cam = self.abrir_camera(i)
                if not cam.ok:
                    cam.fechar()
                    for c in abertas:
                        if c not in antigas:
                            c.fechar()
                    self.log.warning("câmera %d não abriu; ficou a escolha anterior", i)
                    raise ValueError(f"a câmera {i + 1} não abriu; ficou a escolha anterior")
                abertas.append(cam)
            self.fontes = abertas
            for f in antigas:
                if f not in abertas:
                    f.fechar()
        if self.cfg.get("_arquivo"):
            gravar_no_config(self.cfg["_arquivo"], "cameras", novos)
        self.cfg["cameras"] = novos
        self._abrem_cache = None
        self.log.info("câmeras trocadas pela página: de cima %d, de lado %s", principal, lado if lado is not None else "nenhuma")
        self._evento("aviso", "Câmera trocada")
        return novos

    def lista_cameras(self):
        """Câmeras do computador com nome, se abre e o papel atual."""
        from cameras import nomes_das_cameras
        uso = self.em_uso()
        nomes = nomes_das_cameras()
        livres = [i for i in range(len(nomes) or 4) if i not in uso]   # com os nomes, só testa as que existem
        detalhes = listar_detalhes(abre=sorted(set(uso) | set(self._abrem(livres))), nomes=nomes)
        escolha = [f.fonte for f in self.fontes if isinstance(getattr(f, "fonte", None), int)]
        for d in detalhes:
            d["papel"] = "cima" if escolha[:1] == [d["indice"]] else "lado" if d["indice"] in escolha[1:] else ""
        return detalhes

    def _abrem(self, indices):
        """Quais câmeras livres abrem (testa uma a uma, sem mexer nas que estão gravando). Cache de 30 s."""
        agora = time.time()
        if getattr(self, "_abrem_cache", None) and agora - self._abrem_cache[0] < 30:
            return [i for i in indices if i in self._abrem_cache[1]]
        ok = set()
        for i in indices:
            if self.previas.indice == i:
                ok.add(i)
                continue
            cam = self.abrir_camera(i)
            for _ in range(10):
                if not cam.ok or cam.ler() is not None:
                    break
                time.sleep(0.05)
            if cam.ok and cam.ler() is not None:
                ok.add(i)
            cam.fechar()
        self._abrem_cache = (agora, ok)
        return [i for i in indices if i in ok]

    def foto_camera(self, indice):
        return self.previas.quadro(indice, self.em_uso())

    def operador(self):
        return self.mac.operador if self.mac else ""

    def _evento(self, tipo, texto=""):
        self.eventos = (self.eventos + [(self.relogio(), tipo, texto)])[-30:]

    # ---- ações da máquina
    def _iniciar(self, info, agora):
        info["operador"] = self.operador()
        if info.get("cancelado"):
            # cancelado depois de impresso: grava assim mesmo (é a prova de que não foi enviado), mas avisa forte
            motivo = (info["cancelado"] or {}).get("motivo", "") if isinstance(info["cancelado"], dict) else ""
            self.log.warning("CANCELADO lido na bancada: %s %s (%s)", info["canal"], info["rastreio"], motivo or "sem motivo")
            self._evento("cancelado", f"{info['final']} foi cancelado: não embale")
        else:
                self._evento("lida" if info.get("no_lote", True) is not False else "fora_lote",
                         info["final"] if info.get("no_lote", True) is not False else f"{info['final']} não está no lote de hoje")
        self.visao.novo_pedido(info)
        self.gravador = Gravador(self.cfg["pasta_videos"], self.cfg["largura"], self.cfg["altura"],
                                 self.cfg["fps_gravacao"], self.cfg.get("loja", ""), self.log)
        caminho = self.gravador.abrir(info, agora)
        self.log.info("gravando %s %s (%s) -> %s", info["canal"], info["rastreio"], info["final"], os.path.basename(caminho))
        if self.cfg["som"] and self.cfg.get("janela"):
            apito()                         # sem a página aberta, o apito sai pelo próprio computador

    def _finalizar(self, motivo, g, agora):
        grav, self.gravador = self.gravador, None
        if not grav:
            return
        conferencia = self.visao.fechar()
        if conferencia:
            self.log.info("conferência de %s: %s", g.info["final"], "; ".join(conferencia))
            if self.visao.avisa(conferencia):
                g.marcas.append((round(agora - g.inicio, 1), "Conferência: " + "; ".join(conferencia)))
                self._evento("conferencia", f"{g.info['final']}: " + "; ".join(conferencia))

        def fechar():
            arquivo = grav.fechar()
            if not arquivo:
                self.log.error("vídeo de %s não foi salvo", g.info["rastreio"])
                return
            item = {
                "id": os.path.splitext(os.path.basename(arquivo))[0],
                "arquivo": arquivo, **g.info,
                "inicio": g.inicio, "fim": agora, "duracao": round(agora - g.inicio, 1),
                "marcas": g.marcas, "motivo": motivo, "conferencia": conferencia,
                "sha256": sha256(arquivo), "tamanho": os.path.getsize(arquivo),
            }
            self.indice.adicionar(item)
            self._evento("salvo", g.info["final"])
            if self.mac and g.info.get("group"):
                self.mac.avisar_embalado(g.info["group"], item["id"])
            self.log.info("salvo %s (%s, %.0f s, %s) motivo=%s", g.info["final"], g.info["rastreio"],
                          item["duracao"], f"{item['tamanho'] / 1e6:.1f} MB", motivo)
            self.envio.acordar()

        fio = threading.Thread(target=fechar, daemon=False)
        fio.start()
        self._fechando = [f for f in self._fechando if f.is_alive()] + [fio]

    def _aplicar(self, acoes, agora):
        for acao in acoes:
            if acao[0] == "finalizar":
                self._finalizar(acao[1], acao[2], agora)
            elif acao[0] == "iniciar":
                self._iniciar(acao[1], agora)
            elif acao[0] == "marcar":
                self.log.info("marca: %s", acao[1])
                self._evento("marca", acao[1])

    # ---- um passo do laço
    def passo(self):
        agora = self.relogio()
        quadros = [f.ler() for f in self.fontes]
        principal = quadros[0]
        if principal is None:
            return False
        etiquetas, obs = [], None
        if agora >= self._prox_analise:
            self._prox_analise = agora + 1 / self.cfg["fps_analise"]
            for i, q in enumerate(quadros):
                if q is not None:
                    achadas = leitor.etiquetas_na_imagem(q, self.cfg["etiquetas"], self.cfg["digitos_final"],
                                                         self.mac.procurar if self.mac else None)
                    etiquetas += achadas
                    if i == 0:
                        caixas = [self._caixa(e) for e in achadas]
                        if caixas:                          # some 0,6 s depois que a etiqueta sai da câmera
                            self._caixas, self._caixas_ate = caixas, agora + 0.6
            obs = self.ultima_obs = self.cena.analisar(principal, agora)
            self.visao.enviar(principal)
        self._aplicar(self.maquina.passo(agora, etiquetas, obs), agora)

        quadro = montar(principal, quadros[1] if len(quadros) > 1 else None, self.cfg["largura"], self.cfg["altura"])
        caixas = (self._caixas if agora < self._caixas_ate else []) + (self.visao.caixas() if self.visao.ligada else [])
        if self.gravador and self.maquina.atual:
            self.gravador.escrever(quadro, agora, self.maquina.atual.marcas, caixas)
        if agora >= self._prox_previa:
            self._prox_previa = agora + 0.2                 # câmera ao vivo na página a 5 quadros/s
            self.ultima_previa = self._desenhar_tela(quadro, caixas)
        return True

    def _caixa(self, e):
        """Cantos da etiqueta na escala do quadro gravado + o texto do rótulo."""
        sx, sy = self.cfg["largura"] / e["tamanho"][0], self.cfg["altura"] / e["tamanho"][1]
        cantos = [(int(x * sx), int(y * sy)) for x, y in e["cantos"]]
        partes = [f"Pedido {e['pedido']}" if e.get("pedido") else e.get("canal", ""), f"final {e['final']}"]
        if e.get("cancelado"):
            return cantos, f"CANCELADO · final {e['final']} · não embale", "cancelado"
        if e.get("no_lote") is False:
            partes.append("fora do lote")
        return cantos, " · ".join(p for p in partes if p), e.get("no_lote") is not False

    def _desenhar_tela(self, quadro, caixas=None):
        """Câmera ao vivo da página: o quadro com as três áreas (separado, embalando, pronto)
        e o quadrado com o pedido em volta da etiqueta lida."""
        tela = desenhar_caixas(quadro.copy(), caixas) if caixas else quadro.copy()
        h, w = tela.shape[:2]
        for x in (w // 3, 2 * w // 3):
            cv2.line(tela, (x, 0), (x, h), (255, 255, 255), 1)
        return tela

    def encerrar(self):
        self.visao.parar.set()
        self._aplicar(self.maquina.encerrar(self.relogio()), self.relogio())
        for f in self._fechando:
            f.join(timeout=320)

    def rodar(self):
        janela = self.cfg["janela"]
        intervalo = 1 / max(self.cfg["fps_gravacao"], 1) / 2
        sinal = os.path.join(PASTA_BANCADA, "parar.sinal")   # o instalador pede para fechar (Windows não tem SIGTERM)
        prox_sinal = 0.0
        try:
            while not self.parar.is_set():
                if time.time() >= prox_sinal:
                    prox_sinal = time.time() + 1
                    if os.path.exists(sinal):
                        self.log.info("pedido para fechar (atualização): salvando e saindo")
                        break
                self.previas.vigiar()
                if not self.passo():
                    if all(getattr(f, "arquivo", False) and not f.ok for f in self.fontes[:1]):
                        self.log.info("fim do vídeo de teste")
                        break
                    time.sleep(0.05)
                    continue
                if janela and self.ultima_previa is not None:
                    cv2.imshow("Bancada", self.ultima_previa)
                    if cv2.waitKey(1) & 0xFF in (ord("q"), 27):
                        break
                time.sleep(intervalo)
        except KeyboardInterrupt:
            pass
        finally:
            self.encerrar()
            if janela:
                cv2.destroyAllWindows()


def recuperar_parciais(bancada):
    """Vídeo que ficou .part (queda de energia, travou): vira .mp4 e entra na fila, sem duplicar."""
    cfg, log = bancada.cfg, bancada.log
    for raiz, _, arqs in os.walk(cfg["pasta_videos"]):
        for nome in arqs:
            m = re.match(r"(\d{8}-\d{6})_(\w+)_(\w+)\.mp4\.part$", nome)
            if not m:
                continue
            parcial = os.path.join(raiz, nome)
            final = parcial[:-5]
            info = (leitor.pelo_lote(m.group(3), bancada.mac.procurar if bancada.mac else None)
                    or leitor.classificar(m.group(3), cfg["etiquetas"], cfg["digitos_final"])
                    or {"canal": "", "rastreio": m.group(3), "final": m.group(2)})
            if os.path.getsize(parcial) < 1024:
                log.warning("parcial sem conserto, deixado como está: %s", parcial)
                continue
            os.replace(parcial, final)
            inicio = time.mktime(time.strptime(m.group(1), "%Y%m%d-%H%M%S"))
            fim = os.path.getmtime(final)
            bancada.indice.adicionar({"id": os.path.splitext(os.path.basename(final))[0], "arquivo": final, **info,
                                      "inicio": inicio, "fim": fim, "duracao": round(fim - inicio, 1), "marcas": [],
                                      "motivo": "recuperado", "sha256": sha256(final), "tamanho": os.path.getsize(final)})
            log.warning("recuperado vídeo interrompido: %s", os.path.basename(final))


def autoteste(cfg, log, fontes):
    ok = True
    for i, f in enumerate(fontes, 1):
        if not f.ok:
            log.error("câmera %d (%s) não abriu", i, f.fonte)
            # 16/12/2026: sem a câmera de cima a bancada sobe assim mesmo e a página abre a tela Câmeras
    livre = shutil.disk_usage(cfg["pasta_videos"]).free / 1e9
    if livre < 2:
        log.error("disco quase cheio: %.1f GB livres", livre)
        ok = False
    else:
        log.info("disco: %.1f GB livres", livre)
    log.info("ffmpeg: %s | codificador: %s", ffmpeg_exe(), codificador()[0])
    if cfg.get("nuvem") == "drive":
        if not os.path.exists(cfg["drive"]["token"]):
            log.warning("Google Drive sem login: os vídeos ficam no computador até conectar pela página (Armazenamento)")
    elif cfg.get("nuvem") == "nenhuma":
        log.warning("só neste computador: os vídeos ficam aqui e saem sozinhos depois de %d dias (reclamação nunca)",
                    cfg.get("local_guardar_dias", 30))
    elif not cfg["youtube"]["ligado"]:
        log.warning("YouTube DESLIGADO (modo de teste): os envios vão para logs/simulado.jsonl")
    elif not os.path.exists(cfg["youtube"]["token"]):
        log.warning("YouTube sem login: rode  python bancada.py login")
    return ok


def main(argv=None):
    ap = argparse.ArgumentParser(description="Bancada de vídeo da embalagem")
    ap.add_argument("comando", nargs="?", default="rodar",
                    choices=["rodar", "cameras", "login", "enviar", "limpar", "proteger"])
    ap.add_argument("alvo", nargs="?", help="final ou rastreio (proteger)")
    ap.add_argument("--fonte", action="append", help="vídeo ou índice de câmera no lugar da config (pode repetir)")
    ap.add_argument("--config", help="outro config.json")
    ap.add_argument("--sem-janela", action="store_true")
    a = ap.parse_args(argv)

    cfg = carregar_config(a.config)
    if a.sem_janela:
        cfg["janela"] = False
    log = iniciar_log(cfg["pasta_logs"])

    if a.comando == "cameras":
        lista = listar_detalhes()
        if not lista:
            print("Nenhuma câmera encontrada.")
        for d in lista:
            print(f"  {d['indice']}: {d['nome']}" + ("" if d["abre"] else "  (não abriu)"))
        print("Escolha na tela Câmeras da página, ou ponha o número em \"cameras\" no config.json.")
        return 0
    if a.comando == "login":
        yt = cfg["youtube"]
        if not os.path.exists(yt["segredo_cliente"]):
            print(f"Falta o arquivo {yt['segredo_cliente']} (veja o LEIA-ME, passo do Google).")
            return 1
        CanalYouTube(yt["segredo_cliente"], yt["token"], yt["playlist_protegidos"], log).credenciais(interativo=True)
        print("Login feito. Agora ponha \"ligado\": true em youtube no config.json.")
        return 0

    indice = Indice(os.path.join(cfg["pasta_videos"], "indice.jsonl"))
    envio = Envio(indice, criar_canal(cfg, log), cfg, log)
    if a.comando == "enviar":
        print("enviados:", envio.processar_fila())
        return 0
    if a.comando == "limpar":
        print("apagados (local, YouTube):", envio.limpar())
        return 0
    if a.comando == "proteger":
        achados = indice.buscar(a.alvo or "")
        if not achados:
            print("nenhum vídeo com", a.alvo)
            return 1
        for v in achados:
            envio.proteger(v["id"])
            print("protegido:", v["final"], v["rastreio"], v.get("youtube_id", "(ainda não enviado)"))
        return 0

    # 17/12/2026: a bancada liga com o Windows e pelo atalho; uma segunda cópia não abre (a câmera já está em uso)
    with socket.socket() as s:
        s.settimeout(1)
        if s.connect_ex(("127.0.0.1", cfg["pagina_porta"])) == 0:
            print(f"A bancada já está aberta: http://127.0.0.1:{cfg['pagina_porta']}")
            return 0
    try:
        os.remove(os.path.join(PASTA_BANCADA, "parar.sinal"))
    except OSError:
        pass
    origens = [int(x) if str(x).isdigit() else x for x in (a.fonte or cfg["cameras"])]
    fontes = [Camera(o, cfg["largura"], cfg["altura"], log) for o in origens]
    fontes = [fontes[0]] + [f for f in fontes[1:] if f.ok]
    if not fontes[0].ok:
        log.error("a câmera de cima não abriu: escolha outra na tela Câmeras da página")
    if not autoteste(cfg, log, fontes):
        return 2
    # 17/12/2026: endereço vazio ou "auto" acha a ponte sozinho (neste computador ou na rede); "nenhum" desliga
    mac = None
    if str(cfg["mac"].get("endereco", "auto")).strip().lower() != "nenhum":
        from mac import ClienteMac
        mac = ClienteMac(cfg["mac"].get("endereco", "auto"), cfg["pasta_logs"], log, cfg["mac"].get("intervalo_seg", 30))
        mac.iniciar()
    b = Bancada(cfg, log, fontes, envio=envio, mac=mac)
    recuperar_parciais(b)
    signal.signal(signal.SIGTERM, lambda *_: b.parar.set())     # desligar pelo sistema também salva o vídeo
    envio.iniciar()
    from pagina import iniciar_pagina
    # 17/12/2026: login pelo botão do Google; a credencial vem do Mac (Bancada na rede). Existe nos dois destinos,
    # porque a tela Armazenamento troca entre Drive e "só neste computador" sem reiniciar.
    from nuvem_drive import LoginGoogle
    login_drive = LoginGoogle(cfg["drive"]["token"], (lambda novo=False: mac.google_cliente(novo)) if mac else (lambda novo=False: None),
                              cfg["pagina_porta"], log)
    b.criar_canal = lambda: criar_canal(cfg, log)
    iniciar_pagina(b, cfg["pagina_porta"], log, login_drive, lambda: criar_canal(cfg, log))
    log.info("bancada pronta: mostre a etiqueta para a câmera. Página: http://127.0.0.1:%d", cfg["pagina_porta"])
    b.rodar()
    b.envio.parar()
    if mac:
        mac.parar()
    for f in fontes:
        f.fechar()
    return 0


if __name__ == "__main__":
    sys.exit(main())
