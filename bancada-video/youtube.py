"""Guarda no YouTube (privado): fila de envio, playlist "Protegidos (reclamação)" e limpeza de 90 dias.

- CanalYouTube: API oficial (YouTube Data API v3), envio retomável, sempre privacyStatus=private.
- CanalSimulado: modo de teste. Não manda nada, grava em simulado.jsonl o que mandaria.
- Envio: o trabalho em segundo plano. Tudo com log, prazo pelo tamanho, novas tentativas com espera crescente,
  e reprocesso idempotente (o índice diz o que já foi).
"""
import json
import os
import threading
import time
import uuid
from datetime import datetime

ESCOPOS = ["https://www.googleapis.com/auth/youtube"]   # enviar, apagar e mexer na playlist
COTA_ESGOTADA = ("quotaExceeded", "uploadLimitExceeded", "dailyLimitExceeded")


class CotaEsgotada(Exception):
    pass


def titulo(item):
    dia = datetime.fromtimestamp(item["inicio"]).strftime("%d/%m %H:%M")
    pedido = f" | pedido {item['pedido']}" if item.get("pedido") else ""
    return f"Embalagem {item['final']}{pedido} | {item['rastreio']} | {dia}"


def descricao(item):
    ini = item["inicio"]
    linhas = [
        *([f"Pedido: {item['pedido']}"] if item.get("pedido") else []),
        f"Rastreio/envio: {item['rastreio']}",
        f"Final: {item['final']}",
        f"Canal: {item['canal']}{' ' + item['modalidade'] if item.get('modalidade') else ''}",
        *([f"Embalagem: {__import__('leitor').texto_embalagem(item['embalagem'])}"] if item.get("embalagem") else []),
        f"Início: {datetime.fromtimestamp(ini).strftime('%d/%m/%Y %H:%M:%S')}",
        f"Duração: {int(item.get('duracao', 0))} s",
        *([f"Embalado por: {item['operador']}"] if item.get("operador") else []),
        *(["", "Itens:", *[f"{i.get('quantidade', 1)} x {i.get('titulo', '')}{' - ' + i['variacao'] if i.get('variacao') else ''}"
                           for i in item.get("itens", [])]] if item.get("itens") else []),
        "",
        "Marcas:",
        *[f"{int(s) // 60}:{int(s) % 60:02d} {t} ({datetime.fromtimestamp(ini + s).strftime('%H:%M:%S')})"
          for s, t in item.get("marcas", [])],
        "",
        f"SHA-256 do arquivo original: {item.get('sha256', '')}",
        "Gravado pela bancada de vídeo. Sem dados do comprador.",
    ]
    return "\n".join(linhas)


def prazo_envio(tamanho_bytes):
    return min(120 + tamanho_bytes / 1e6 * 10, 3600)


# ---------------------------------------------------------------- canais

class CanalSimulado:
    def __init__(self, caminho, falhar=0):
        self.caminho, self.falhar = caminho, falhar
        self.protegidos = set()

    def _anotar(self, **d):
        with open(self.caminho, "a", encoding="utf-8") as f:
            f.write(json.dumps({"quando": time.time(), **d}, ensure_ascii=False) + "\n")

    def enviar(self, arquivo, titulo, descricao, prazo):
        if self.falhar > 0:
            self.falhar -= 1
            raise ConnectionError("falha simulada")
        vid = "SIM-" + uuid.uuid4().hex[:10]
        self._anotar(acao="enviar", arquivo=arquivo, titulo=titulo, descricao=descricao, id=vid)
        return vid

    def apagar(self, vid):
        self._anotar(acao="apagar", id=vid)

    def proteger(self, vid):
        self.protegidos.add(vid)
        self._anotar(acao="proteger", id=vid)

    def ids_protegidos(self):
        return set(self.protegidos)


class CanalYouTube:
    def __init__(self, segredo, token, nome_playlist, log=None):
        self.segredo, self.token, self.nome_playlist, self.log = segredo, token, nome_playlist, log
        self._api = None
        self._playlist = None

    def credenciais(self, interativo=False):
        from google.auth.transport.requests import Request
        from google.oauth2.credentials import Credentials
        cred = Credentials.from_authorized_user_file(self.token, ESCOPOS) if os.path.exists(self.token) else None
        if cred and cred.expired and cred.refresh_token:
            cred.refresh(Request())
        if not cred or not cred.valid:
            if not interativo:
                raise RuntimeError("YouTube sem login: rode  python bancada.py login")
            from google_auth_oauthlib.flow import InstalledAppFlow
            fluxo = InstalledAppFlow.from_client_secrets_file(self.segredo, ESCOPOS)
            cred = fluxo.run_local_server(host="127.0.0.1", port=0, open_browser=True)
        with open(self.token, "w") as f:
            f.write(cred.to_json())
        try:
            os.chmod(self.token, 0o600)
        except OSError:
            pass
        return cred

    def api(self):
        if self._api is None:
            from googleapiclient.discovery import build
            self._api = build("youtube", "v3", credentials=self.credenciais(), cache_discovery=False)
        return self._api

    @staticmethod
    def _motivo(e):
        try:
            return json.loads(e.content)["error"]["errors"][0]["reason"]
        except Exception:
            return ""

    def enviar(self, arquivo, titulo, descricao, prazo):
        from googleapiclient.errors import HttpError
        from googleapiclient.http import MediaFileUpload
        corpo = {"snippet": {"title": titulo[:100], "description": descricao[:4900], "categoryId": "22"},
                 "status": {"privacyStatus": "private", "selfDeclaredMadeForKids": False}}
        midia = MediaFileUpload(arquivo, mimetype="video/mp4", chunksize=8 * 1024 * 1024, resumable=True)
        pedido = self.api().videos().insert(part="snippet,status", body=corpo, media_body=midia)
        inicio, resposta = time.time(), None
        try:
            while resposta is None:
                if time.time() - inicio > prazo:
                    raise TimeoutError(f"envio passou de {prazo:.0f} s")
                _, resposta = pedido.next_chunk(num_retries=3)
        except HttpError as e:
            if self._motivo(e) in COTA_ESGOTADA:
                raise CotaEsgotada(self._motivo(e)) from e
            raise
        return resposta["id"]

    def apagar(self, vid):
        from googleapiclient.errors import HttpError
        try:
            self.api().videos().delete(id=vid).execute()
        except HttpError as e:
            if e.resp.status != 404:      # já não existe: está apagado
                raise

    def _id_playlist(self):
        if self._playlist:
            return self._playlist
        api = self.api()
        pg = None
        while True:
            r = api.playlists().list(part="snippet", mine=True, maxResults=50, pageToken=pg).execute()
            for p in r.get("items", []):
                if p["snippet"]["title"] == self.nome_playlist:
                    self._playlist = p["id"]
                    return self._playlist
            pg = r.get("nextPageToken")
            if not pg:
                break
        r = api.playlists().insert(part="snippet,status", body={
            "snippet": {"title": self.nome_playlist, "description": "Vídeos de embalagem com reclamação. Nunca apagar."},
            "status": {"privacyStatus": "private"}}).execute()
        self._playlist = r["id"]
        return self._playlist

    def proteger(self, vid):
        if vid in self.ids_protegidos():
            return
        self.api().playlistItems().insert(part="snippet", body={"snippet": {
            "playlistId": self._id_playlist(), "resourceId": {"kind": "youtube#video", "videoId": vid}}}).execute()

    def ids_protegidos(self):
        ids, pg = set(), None
        while True:
            r = self.api().playlistItems().list(part="contentDetails", playlistId=self._id_playlist(),
                                                maxResults=50, pageToken=pg).execute()
            ids.update(i["contentDetails"]["videoId"] for i in r.get("items", []))
            pg = r.get("nextPageToken")
            if not pg:
                return ids


# ---------------------------------------------------------------- trabalho em segundo plano

class Envio:
    def __init__(self, indice, canal, cfg, log, esperar=time.sleep):
        self.indice, self.canal, self.log, self.esperar = indice, canal, log, esperar
        yt = cfg["youtube"]
        self.tentativas = yt["tentativas"]
        self.por_dia = yt["envios_por_dia"]
        self.guardar_dias = yt["guardar_dias"]
        self.local_dias = cfg["local_dias_apos_envio"]
        # 17/12/2026: "só neste computador" (nuvem = nenhuma): o vídeo fica aqui e sai sozinho depois de N dias
        self.so_local = cfg.get("nuvem") == "nenhuma"
        self.guardar_local_dias = cfg.get("local_guardar_dias", 30)
        self.pausa_ate = 0.0
        self.nuvem = getattr(canal, "nome", "youtube") if canal else "nenhuma"
        if self.nuvem != "youtube":
            self.por_dia = 10_000                     # limite de 100/dia é só do YouTube
        self.espaco = None                            # (usado, limite) em bytes, quando a nuvem informa
        self.aviso_espaco = ""                        # "", "quase" (80%) ou "cheio" (95%: para de enviar)
        self._ultima_limpeza = None
        self._acordar = threading.Event()
        self._parar = threading.Event()

    def enviados_hoje(self, agora):
        hoje = datetime.fromtimestamp(agora).date()
        return sum(1 for v in self.indice.todos()
                   if v.get("enviado_em") and datetime.fromtimestamp(v["enviado_em"]).date() == hoje)

    def enviar_um(self, item, agora=None):
        agora = agora or time.time()
        arq = item.get("arquivo")
        if not arq or not os.path.exists(arq):
            self.indice.atualizar(item["id"], estado="erro", erro="arquivo não existe mais")
            self.log.error("envio %s: arquivo sumiu (%s)", item["final"], arq)
            return False
        prazo = prazo_envio(os.path.getsize(arq))
        for n in range(1, self.tentativas + 1):
            try:
                vid = self.canal.enviar(arq, titulo(item), descricao(item), prazo)
            except CotaEsgotada as e:
                self.pausa_ate = agora + 3600
                self.log.warning("cota do YouTube esgotada (%s); tento de novo em 1 h", e)
                return False
            except Exception as e:
                espera = min(5 * 2 ** (n - 1), 300)
                self.log.warning("envio %s tentativa %d/%d falhou: %s; espero %d s",
                                 item["final"], n, self.tentativas, e, espera)
                self.indice.atualizar(item["id"], tentativas=item.get("tentativas", 0) + n, erro=str(e)[:300])
                if n < self.tentativas:
                    self.esperar(espera)
                continue
            self.indice.atualizar(item["id"], estado="enviado", youtube_id=vid, nuvem=self.nuvem, enviado_em=time.time(), erro="")
            self.log.info("enviado %s (%s) -> %s %s", item["final"], item["rastreio"], self.nuvem, vid)
            if item.get("protegido"):
                self._proteger_no_canal(vid)
            return True
        self.log.error("envio %s desistiu depois de %d tentativas; volta na próxima rodada", item["final"], self.tentativas)
        return False

    def trocar_canal(self, canal, so_local=None):
        """Login da nuvem feito agora, ou troca de destino na página: passa a valer sem reiniciar a bancada."""
        if so_local is not None:
            self.so_local = so_local
        self.canal = canal
        self.nuvem = getattr(canal, "nome", "youtube") if canal else "nenhuma"
        self.acordar()

    def conferir_espaco(self):
        if not hasattr(self.canal, "cota"):
            return True
        try:
            usado, limite = self.canal.cota()
        except Exception as e:
            self.log.warning("não li o espaço da nuvem (%s); sigo enviando", e)
            return True
        self.espaco = (usado, limite)
        if not limite:
            self.aviso_espaco = ""
            return True
        frac = usado / limite
        antes, self.aviso_espaco = self.aviso_espaco, "cheio" if frac >= 0.95 else "quase" if frac >= 0.80 else ""
        if self.aviso_espaco != antes and self.aviso_espaco:
            self.log.warning("espaço da nuvem em %.0f%%%s", frac * 100, ": parei de enviar, a cópia fica no computador"
                             if self.aviso_espaco == "cheio" else "")
        return self.aviso_espaco != "cheio"

    def link(self, id_):
        """Libera o vídeo para quem tiver o link (só quando alguém clica em Copiar link)."""
        item = self.indice.obter(id_)
        if not item or not item.get("youtube_id") or item.get("youtube_id", "").startswith("SIM-"):
            raise RuntimeError("o vídeo ainda não foi para a nuvem")
        if item.get("link"):
            return item["link"]
        if item.get("nuvem") == "drive" and hasattr(self.canal, "link"):
            link = self.canal.link(item["youtube_id"])
        else:
            link = f"https://youtu.be/{item['youtube_id']}"
        self.indice.atualizar(id_, link=link)
        self.log.info("link liberado: %s %s", item.get("final"), link)
        return link

    def processar_fila(self, agora=None):
        agora = agora or time.time()
        if self.canal is None or agora < self.pausa_ate:
            return 0
        if not self.conferir_espaco():
            return 0
        feitos = 0
        pendentes = [v for v in self.indice.todos() if v.get("estado") == "gravado"]
        for item in sorted(pendentes, key=lambda v: v["inicio"]):
            if self._parar.is_set():
                break
            if self.enviados_hoje(agora) >= self.por_dia:
                self.log.warning("limite de %d envios por dia atingido; o resto vai amanhã", self.por_dia)
                break
            if self.enviar_um(item, agora):
                feitos += 1
            elif agora < self.pausa_ate:
                break
        return feitos

    def limpar(self, agora=None):
        """Apaga a cópia local já enviada (depois de N dias) e o vídeo do YouTube com mais de 90 dias.
        Só neste computador: apaga o vídeo com mais de local_guardar_dias (30), nunca o protegido (reclamação)."""
        agora = agora or time.time()
        locais = remotos = 0
        if self.so_local:
            for v in self.indice.todos():
                if (not v.get("local_apagado") and not v.get("protegido") and v.get("inicio")
                        and agora - v["inicio"] > self.guardar_local_dias * 86400):
                    arq = v.get("arquivo")
                    if arq and os.path.exists(arq):
                        os.remove(arq)
                    self.indice.atualizar(v["id"], local_apagado=True, apagado_por_prazo=True)
                    locais += 1
            if locais:
                self.log.info("limpeza (só neste computador): %d vídeos com mais de %d dias apagados", locais, self.guardar_local_dias)
            return locais, 0
        for v in self.indice.todos():
            arq = v.get("arquivo")
            if (v.get("estado") == "enviado" and not v.get("local_apagado") and v.get("enviado_em")
                    and agora - v["enviado_em"] > self.local_dias * 86400 and not v.get("protegido")):
                if arq and os.path.exists(arq):
                    os.remove(arq)
                self.indice.atualizar(v["id"], local_apagado=True)
                locais += 1
        if self.canal is None:
            return locais, 0
        velhos = [v for v in self.indice.todos()
                  if v.get("youtube_id") and not v.get("youtube_apagado") and not v.get("protegido")
                  and agora - v["inicio"] > self.guardar_dias * 86400]
        if velhos:
            try:
                protegidos = self.canal.ids_protegidos()      # protegido pelo Studio também vale
            except Exception as e:
                self.log.error("não li a playlist de protegidos (%s); não apago nada hoje", e)
                return locais, 0
            for v in velhos:
                if v["youtube_id"] in protegidos:
                    self.indice.atualizar(v["id"], protegido=True)
                    continue
                try:
                    self.canal.apagar(v["youtube_id"])
                except Exception as e:
                    self.log.error("não apaguei %s do YouTube: %s", v["youtube_id"], e)
                    continue
                self.indice.atualizar(v["id"], youtube_apagado=True, estado="youtube_apagado")
                remotos += 1
                self.log.info("apagado do YouTube (mais de %d dias): %s %s", self.guardar_dias, v["final"], v["youtube_id"])
        if locais or remotos:
            self.log.info("limpeza: %d cópias locais e %d vídeos do YouTube apagados", locais, remotos)
        return locais, remotos

    def _proteger_no_canal(self, vid):
        try:
            self.canal.proteger(vid)
        except Exception as e:
            self.log.error("não pus %s na playlist de protegidos: %s (o índice já marca como protegido)", vid, e)

    def proteger(self, id_):
        item = self.indice.atualizar(id_, protegido=True)
        self.log.info("protegido: %s %s", item.get("final"), item.get("rastreio"))
        if item.get("youtube_id"):
            self._proteger_no_canal(item["youtube_id"])
        return item

    def acordar(self):
        self._acordar.set()

    def laco(self):
        while not self._parar.is_set():
            try:
                self.processar_fila()
                hoje = datetime.now().date()
                if self._ultima_limpeza != hoje:
                    self.limpar()
                    self._ultima_limpeza = hoje
            except Exception as e:
                self.log.exception("erro no envio: %s", e)
            self._acordar.wait(60)
            self._acordar.clear()

    def iniciar(self):
        threading.Thread(target=self.laco, daemon=True).start()

    def parar(self):
        self._parar.set()
        self._acordar.set()
