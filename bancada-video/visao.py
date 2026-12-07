"""Reconhecer os produtos na bancada em tempo real (07/12/2026), com modelos de licença livre.

Duas etapas, leves no processador:
1. Detector (YOLOX-Nano, Apache-2.0, em ONNX): acha "produto" e "embalagem" no quadro, 3 a 5 vezes por segundo,
   numa linha de execução separada. A gravação a 10 quadros/s não espera por ele.
2. Identificador (DINOv2-S, Apache-2.0, em ONNX): cada recorte de produto vira um vetor e é comparado com o
   catálogo (vetores das fotos de referência de cada SKU). Produto novo não precisa de treino: só das fotos.

Contagem: um rastreador por sobreposição (código próprio) segue cada produto. Produto que some na área do meio
(ou dentro da embalagem) conta como "foi para a caixa". Ao fechar o pacote, compara com itens[].quantidade.
Nunca bloqueia a gravação: é aviso. "Não vi" nunca vira "faltou com certeza".

Sem os modelos em modelos/, a visão fica desligada e o resto da bancada segue igual (como o cena.py).
Arquivos (fora do git, o repositório é público):
  modelos/visao-detector.onnx   modelos/visao-ident.onnx   dados-visao/catalogo.npz   dados-visao/recortes/<sku>/
"""
import json
import os
import threading
import time

import cv2
import numpy as np

PASTA = os.path.dirname(os.path.abspath(__file__))
MODELO_DETECTOR = os.path.join(PASTA, "modelos", "visao-detector.onnx")
MODELO_IDENT = os.path.join(PASTA, "modelos", "visao-ident.onnx")
CATALOGO = os.path.join(PASTA, "dados-visao", "catalogo.npz")
RECORTES = os.path.join(PASTA, "dados-visao", "recortes")
CLASSES = ("produto", "embalagem")


# ---------------------------------------------------------------- ONNX (onnxruntime se houver; senão OpenCV)
class _Rede:
    def __init__(self, caminho):
        self.ort = None
        try:
            import onnxruntime as ort
            self.ort = ort.InferenceSession(caminho, providers=["CPUExecutionProvider"])
            self.entrada = self.ort.get_inputs()[0].name
        except ImportError:
            self.cv = cv2.dnn.readNetFromONNX(caminho)

    def rodar(self, blob):
        if self.ort:
            return self.ort.run(None, {self.entrada: blob})[0]
        self.cv.setInput(blob)
        return self.cv.forward()


def letterbox(img, lado):
    """Redimensiona mantendo a proporção e completa com cinza (como o YOLOX treina). Devolve (img, escala)."""
    h, w = img.shape[:2]
    r = min(lado / h, lado / w)
    peq = cv2.resize(img, (int(w * r), int(h * r)), interpolation=cv2.INTER_LINEAR)
    fundo = np.full((lado, lado, 3), 114, dtype=np.uint8)
    fundo[:peq.shape[0], :peq.shape[1]] = peq
    return fundo, r


def decodificar_yolox(saida, lado, passos=(8, 16, 32)):
    """Saída crua do YOLOX (N, 5+C) em grade -> caixas (cx, cy, w, h) em pixels da imagem de entrada."""
    grades, deslocs = [], []
    for p in passos:
        n = lado // p
        yv, xv = np.meshgrid(np.arange(n), np.arange(n), indexing="ij")
        grades.append(np.stack((xv, yv), 2).reshape(-1, 2))
        deslocs.append(np.full((n * n, 1), p))
    grades, deslocs = np.concatenate(grades), np.concatenate(deslocs)
    s = saida.copy()
    s[:, :2] = (s[:, :2] + grades) * deslocs
    s[:, 2:4] = np.exp(s[:, 2:4]) * deslocs
    return s


class Detector:
    """YOLOX-Nano exportado com --decode_in_inference desligado (saída em grade). lado = 416."""

    def __init__(self, caminho=MODELO_DETECTOR, lado=416, limiar=0.35):
        self.rede, self.lado, self.limiar = _Rede(caminho), lado, limiar

    def detectar(self, quadro):
        img, r = letterbox(quadro, self.lado)
        blob = img.transpose(2, 0, 1)[None].astype(np.float32)
        s = np.asarray(self.rede.rodar(blob))[0]
        if s.shape[0] < s.shape[1]:
            s = s.T
        s = decodificar_yolox(s, self.lado)
        notas = s[:, 4:5] * s[:, 5:]
        classe, nota = notas.argmax(1), notas.max(1)
        ok = nota >= self.limiar
        s, classe, nota = s[ok], classe[ok], nota[ok]
        caixas = [[(cx - w / 2) / r, (cy - h / 2) / r, w / r, h / r] for cx, cy, w, h in s[:, :4]]
        manter = cv2.dnn.NMSBoxes(caixas, nota.tolist(), self.limiar, 0.45) if caixas else []
        saida = []
        for i in np.array(manter).flatten():
            x, y, w, h = caixas[int(i)]
            saida.append({"caixa": (int(x), int(y), int(x + w), int(y + h)), "classe": CLASSES[int(classe[i]) % len(CLASSES)],
                          "nota": float(nota[i])})
        return saida


class Identificador:
    """DINOv2-S em ONNX (entrada 224, normalização ImageNet) + catálogo de vetores por SKU."""
    MEDIA = np.array([0.485, 0.456, 0.406], dtype=np.float32)
    DESVIO = np.array([0.229, 0.224, 0.225], dtype=np.float32)

    def __init__(self, caminho=MODELO_IDENT, catalogo=CATALOGO):
        self.rede = _Rede(caminho)
        self.skus, self.vetores = [], np.zeros((0, 1), np.float32)
        if catalogo:                                            # sem catálogo: só gera vetores (gerar_catalogo.py)
            d = np.load(catalogo, allow_pickle=False)
            self.skus = [str(s) for s in d["skus"]]
            self.vetores = d["vetores"].astype(np.float32)      # (n, dim), um ou mais por SKU, normalizados

    def vetor(self, recorte):
        img = cv2.cvtColor(cv2.resize(recorte, (224, 224)), cv2.COLOR_BGR2RGB).astype(np.float32) / 255
        blob = ((img - self.MEDIA) / self.DESVIO).transpose(2, 0, 1)[None]
        v = np.asarray(self.rede.rodar(blob)).reshape(-1)
        return v / (np.linalg.norm(v) + 1e-9)

    def comparar(self, recorte):
        """{sku: semelhança máxima} contra todo o catálogo."""
        sims = self.vetores @ self.vetor(recorte)
        melhor = {}
        for sku, s in zip(self.skus, sims.tolist()):
            if s > melhor.get(sku, -1):
                melhor[sku] = s
        return melhor


# ---------------------------------------------------------------- rastreador e contagem (sem modelo; testável)
def iou(a, b):
    x1, y1, x2, y2 = max(a[0], b[0]), max(a[1], b[1]), min(a[2], b[2]), min(a[3], b[3])
    inter = max(0, x2 - x1) * max(0, y2 - y1)
    area = lambda c: max(0, c[2] - c[0]) * max(0, c[3] - c[1])
    return inter / (area(a) + area(b) - inter + 1e-9)


class Trilha:
    def __init__(self, n, caixa, agora):
        self.id, self.caixa, self.visto, self.inicio, self.vezes = n, caixa, agora, agora, 1
        self.votos = {}            # sku -> soma das semelhanças
        self.na_embalagem = False

    def votar(self, sims):
        for sku, s in sims.items():
            self.votos[sku] = self.votos.get(sku, 0.0) + s

    def media(self, sku):
        return self.votos.get(sku, 0.0) / max(self.vezes, 1)


class Rastreador:
    """Liga cada caixa à trilha de maior sobreposição. Trilha que não aparece por `sumir` s é encerrada."""

    def __init__(self, sumir=1.0, minimo_iou=0.25):
        self.sumir, self.minimo_iou = sumir, minimo_iou
        self.trilhas, self._n = [], 0

    def atualizar(self, caixas, agora):
        """caixas: [(x1,y1,x2,y2)]. Devolve (trilhas de cada caixa na mesma ordem, trilhas encerradas)."""
        pares = sorted(((iou(t.caixa, c), ti, ci) for ti, t in enumerate(self.trilhas) for ci, c in enumerate(caixas)), reverse=True)
        usadas_t, usadas_c, por_caixa = set(), set(), {}
        for v, ti, ci in pares:
            if v < self.minimo_iou or ti in usadas_t or ci in usadas_c:
                continue
            t = self.trilhas[ti]
            t.caixa, t.visto, t.vezes = caixas[ci], agora, t.vezes + 1
            usadas_t.add(ti)
            usadas_c.add(ci)
            por_caixa[ci] = t
        for ci, c in enumerate(caixas):
            if ci not in por_caixa:
                self._n += 1
                por_caixa[ci] = Trilha(self._n, c, agora)
                self.trilhas.append(por_caixa[ci])
        ligadas = [por_caixa[i] for i in range(len(caixas))]
        encerradas = [t for t in self.trilhas if agora - t.visto > self.sumir]
        self.trilhas = [t for t in self.trilhas if agora - t.visto <= self.sumir]
        return ligadas, encerradas


class Conferencia:
    """Contagem de um pacote. itens: [{sku, titulo, variacao, quantidade}] do lote."""

    def __init__(self, itens, largura, limiar=0.55, margem=0.05, minimo_vezes=3):
        # chave do produto na forma do nome da pasta do catálogo (dados-visao/recortes/<chave>)
        self.itens = [{**i, "sku": _seguro(i["sku"])} for i in itens or [] if i.get("sku")]
        self.esperado = {}
        for i in self.itens:
            self.esperado[i["sku"]] = self.esperado.get(i["sku"], 0) + int(i.get("quantidade") or 1)
        self.nomes = {i["sku"]: (i.get("titulo", "") + (f" {i['variacao']}" if i.get("variacao") else "")).strip() for i in self.itens}
        self.largura, self.limiar, self.margem, self.minimo_vezes = largura, limiar, margem, minimo_vezes
        self.vistos = {}           # sku -> quantos foram para a caixa
        self.sem_nome = 0          # produtos que foram para a caixa sem reconhecer
        self.errados = []          # skus de fora do pedido que foram para a caixa

    def rotulo(self, t):
        """(sku ou None, situação) da trilha: True = item do pedido, False = produto de fora, None = não reconhecido."""
        if not t.votos:
            return None, None
        dentro = max(self.esperado, key=t.media, default=None) if self.esperado else None
        fora = max((s for s in t.votos if s not in self.esperado), key=t.media, default=None)
        md, mf = (t.media(dentro) if dentro else 0.0), (t.media(fora) if fora else 0.0)
        if fora and mf >= self.limiar and mf > md + self.margem:
            return fora, False
        if dentro and md >= self.limiar:
            return dentro, True
        return None, None

    def no_meio(self, caixa):
        cx = (caixa[0] + caixa[2]) / 2
        return self.largura / 3 <= cx <= 2 * self.largura / 3

    def encerrar(self, t):
        """Trilha sumiu: conta se sumiu no meio (ou dentro da embalagem) e foi vista o bastante."""
        if t.vezes < self.minimo_vezes or not (t.na_embalagem or self.no_meio(t.caixa)):
            return
        sku, ok = self.rotulo(t)
        if ok is True:
            self.vistos[sku] = self.vistos.get(sku, 0) + 1
        elif ok is False:
            self.errados.append(sku)
        else:
            self.sem_nome += 1

    def parcial(self):
        return [{"sku": s, "titulo": self.nomes.get(s, s), "esperados": q, "vistos": self.vistos.get(s, 0)}
                for s, q in self.esperado.items()]

    def resultado(self, nomes_catalogo=None):
        """Textos para a marca do vídeo e o índice. Vazio = bateu (ou nada para conferir)."""
        nomes_catalogo = nomes_catalogo or {}
        avisos = []
        for s, q in self.esperado.items():
            v = self.vistos.get(s, 0)
            if v < q:
                avisos.append(f"não vi {q - v} {self.nomes.get(s, s)}")
            elif v > q:
                avisos.append(f"{v - q} {self.nomes.get(s, s)} a mais")
        for s in sorted(set(self.errados)):
            avisos.append(f"produto de fora do pedido: {nomes_catalogo.get(s, s)}")
        return avisos


# ---------------------------------------------------------------- a visão inteira (linha de execução própria)
class Visao:
    def __init__(self, cfg, log, detector=None, identificador=None, relogio=time.time, em_fio=True):
        c = cfg.get("visao", {})
        self.cfg, self.log, self.relogio = c, log, relogio
        self.largura, self.altura = cfg["largura"], cfg["altura"]
        self.detector, self.identificador = detector, identificador
        if self.detector is None and c.get("ligado", True) and os.path.exists(c.get("detector", MODELO_DETECTOR)):
            try:
                self.detector = Detector(c.get("detector", MODELO_DETECTOR), limiar=c.get("limiar_deteccao", 0.35))
                if os.path.exists(c.get("identificador", MODELO_IDENT)) and os.path.exists(c.get("catalogo", CATALOGO)):
                    self.identificador = Identificador(c.get("identificador", MODELO_IDENT), c.get("catalogo", CATALOGO))
            except Exception as e:                      # modelo corrompido: segue sem visão, avisa no log
                log.warning("visão desligada: %s", e)
                self.detector = self.identificador = None
        self.ligada = self.detector is not None
        self.nomes_catalogo = self._nomes(c.get("catalogo", CATALOGO))
        self.rastreador = Rastreador(c.get("sumir_seg", 1.0))
        self.conf = None
        self.pedido = None
        self._ultimas = []                                # [(caixa, texto, situação)] na escala do quadro analisado
        self._escala = (1.0, 1.0)
        self._quadro, self._trava = None, threading.Lock()
        self._acordar = threading.Event()
        self.parar = threading.Event()
        self.coletados = {}
        if self.ligada:
            log.info("visão ligada: detector%s", " + identificador" if self.identificador else " (sem catálogo: só quadrados)")
            if em_fio:
                threading.Thread(target=self._laco, daemon=True).start()

    @staticmethod
    def _nomes(catalogo):
        arq = os.path.splitext(catalogo)[0] + "-nomes.json"
        try:
            with open(arq, encoding="utf-8") as f:
                return json.load(f)
        except (OSError, ValueError):
            return {}

    # -- pacote
    def novo_pedido(self, info):
        if not self.ligada:                      # sem detector, nada para conferir (nunca diz "não vi")
            return
        with self._trava:
            self.pedido = info
            self.conf = Conferencia(info.get("itens"), self.largura, self.cfg.get("limiar_produto", 0.55))
            self.rastreador = Rastreador(self.cfg.get("sumir_seg", 1.0))

    def fechar(self):
        """Fecha o pacote: encerra as trilhas abertas e devolve os avisos (lista de textos)."""
        with self._trava:
            conf, self.conf, self.pedido = self.conf, None, None
            if not conf:
                return []
            for t in self.rastreador.trilhas:
                conf.encerrar(t)
            self.rastreador = Rastreador(self.cfg.get("sumir_seg", 1.0))
            return conf.resultado(self.nomes_catalogo)

    def parcial(self):
        c = self.conf
        return c.parcial() if c else []

    def alertas(self):
        """Avisos ao vivo para a tela (só os ligados no config)."""
        c = self.conf
        if not c:
            return []
        saida = []
        if self.cfg.get("avisar_errado"):
            saida += [f"Produto de fora do pedido: {self.nomes_catalogo.get(s, s)}" for s in sorted(set(c.errados))]
        return saida

    def avisa(self, avisos):
        """A conferência do fim vira marca e aviso só com o aviso correspondente ligado."""
        conta = self.cfg.get("avisar_contagem") and any(not a.startswith("produto de fora") for a in avisos)
        errado = self.cfg.get("avisar_errado") and any(a.startswith("produto de fora") for a in avisos)
        return bool(conta or errado)

    # -- quadros
    def enviar(self, quadro):
        """Chamado pelo laço da bancada: guarda só o quadro mais novo (nunca espera)."""
        if self.ligada:
            self._quadro = quadro
            self._acordar.set()

    def _laco(self):
        intervalo = 1 / max(self.cfg.get("fps", 4), 1)
        while not self.parar.is_set():
            self._acordar.wait(1.0)
            self._acordar.clear()
            q, self._quadro = self._quadro, None
            if q is None:
                continue
            inicio = time.time()
            try:
                self.processar(q, self.relogio())
            except Exception as e:
                self.log.warning("visão: quadro não analisado: %s", e)
            time.sleep(max(0.0, intervalo - (time.time() - inicio)))

    def processar(self, quadro, agora):
        dets = self.detector.detectar(quadro)
        embal = [d["caixa"] for d in dets if d["classe"] == "embalagem"]
        prods = [d["caixa"] for d in dets if d["classe"] == "produto"]
        h, w = quadro.shape[:2]
        with self._trava:
            trilhas, encerradas = self.rastreador.atualizar(prods, agora)
            caixas = []
            for t, c in zip(trilhas, prods):
                if self.identificador:
                    rec = quadro[max(c[1], 0):c[3], max(c[0], 0):c[2]]
                    if rec.size:
                        t.votar(self.identificador.comparar(rec))
                        self._coletar(rec)
                t.na_embalagem = any(iou(c, e) > 0 and _dentro(c, e) for e in embal)
                caixas.append((c, *self._texto(t)))
            if self.conf:
                for t in encerradas:
                    self.conf.encerrar(t)
            caixas += [(e, "Embalagem", "embalagem") for e in embal]
            self._ultimas, self._escala = caixas, (self.largura / w, self.altura / h)
        return caixas

    def _texto(self, t):
        if not self.conf or not self.identificador:
            return "Produto", None
        sku, ok = self.conf.rotulo(t)
        if ok is True:
            return self.conf.nomes.get(sku, sku), True
        if ok is False:
            return f"Produto errado? {self.nomes_catalogo.get(sku, sku)}", False
        return "Produto não reconhecido", None

    def caixas(self):
        """Quadrados para desenhar no quadro gravado: [(cantos, texto, situação)]."""
        sx, sy = self._escala
        saida = []
        for (x1, y1, x2, y2), texto, sit in self._ultimas:
            cantos = [(int(x1 * sx), int(y1 * sy)), (int(x2 * sx), int(y1 * sy)), (int(x2 * sx), int(y2 * sy)), (int(x1 * sx), int(y2 * sy))]
            saida.append((cantos, texto, sit))
        return saida

    # -- coleta para o catálogo: pedido de um SKU só, o produto na mão só pode ser aquele
    def _coletar(self, recorte):
        p = self.pedido
        skus = {i.get("sku") for i in (p or {}).get("itens", []) if i.get("sku")}
        if len(skus) != 1 or not self.cfg.get("coletar", True):
            return
        sku = skus.pop()
        pasta = os.path.join(self.cfg.get("pasta_recortes", RECORTES), _seguro(sku))
        n = self.coletados.get(sku)
        if n is None:
            n = len(os.listdir(pasta)) if os.path.isdir(pasta) else 0
        if n >= self.cfg.get("recortes_por_sku", 30) or recorte.shape[0] < 40 or recorte.shape[1] < 40:
            self.coletados[sku] = n
            return
        os.makedirs(pasta, exist_ok=True)
        cv2.imwrite(os.path.join(pasta, f"{int(time.time() * 1000)}.jpg"), recorte, [cv2.IMWRITE_JPEG_QUALITY, 85])
        self.coletados[sku] = n + 1


def _dentro(c, e, folga=0.6):
    """O produto está pelo menos `folga` dentro da embalagem."""
    x1, y1, x2, y2 = max(c[0], e[0]), max(c[1], e[1]), min(c[2], e[2]), min(c[3], e[3])
    inter = max(0, x2 - x1) * max(0, y2 - y1)
    return inter >= folga * max(1, (c[2] - c[0]) * (c[3] - c[1]))


def _seguro(s):
    return "".join(ch if ch.isalnum() or ch in "-_" else "_" for ch in str(s))[:60] or "sem-sku"
