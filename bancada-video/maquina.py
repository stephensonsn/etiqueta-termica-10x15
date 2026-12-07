"""Máquina de estados da bancada: OCIOSO -> GRAVANDO -> (salva) -> OCIOSO ou próximo pedido.

Pura: recebe o tempo, as etiquetas lidas e o que a câmera viu (mãos e zonas), e devolve ações.
Não abre câmera nem grava nada; por isso dá para testar com sequências inventadas.

Ações devolvidas por passo():
  ("iniciar", info)       começa um vídeo para a etiqueta info {canal, rastreio, final}
  ("finalizar", motivo, g) salva o vídeo g (motivo: proximo | automatico | tempo_maximo | encerrado)
  ("marcar", texto)       grava uma marca de tempo no vídeo atual
"""
from dataclasses import dataclass, field


@dataclass
class Observacao:
    maos: int = 0                 # quantas mãos a câmera de cima vê
    maos_abertas: int = 0         # quantas estão abertas (dedos esticados)
    zonas: tuple = (0.0, 0.0, 0.0)  # movimento em esquerda, meio, direita (0 a 1)


@dataclass
class Gravacao:
    info: dict
    inicio: float
    marcas: list = field(default_factory=list)   # [(segundos desde o início, texto)]
    caixa_direita: bool = False
    vazio_desde: float | None = None
    ultima_mao_vazia: float = -1e9


class Maquina:
    def __init__(self, fim_automatico_seg=8, duracao_maxima_seg=600, zona_limiar=0.06,
                 confirmar_leituras=2, janela_confirmacao=1.5, ignorar_recente_seg=60):
        self.fim_auto = fim_automatico_seg
        self.dur_max = duracao_maxima_seg
        self.limiar = zona_limiar
        self.confirmar = confirmar_leituras
        self.janela = janela_confirmacao
        self.ignorar_recente = ignorar_recente_seg
        self.atual: Gravacao | None = None
        self._pendente = {}      # rastreio -> (primeira vez, quantas leituras)
        self._recentes = {}      # rastreio -> quando terminou

    @property
    def gravando(self):
        return self.atual is not None

    def _confirmado(self, t, info):
        r = info["rastreio"]
        primeira, n = self._pendente.get(r, (t, 0))
        if t - primeira > self.janela:
            primeira, n = t, 0
        n += 1
        self._pendente[r] = (primeira, n)
        if n >= self.confirmar:
            self._pendente.pop(r, None)
            return True
        return False

    def _encerrar(self, t, motivo, acoes):
        g = self.atual
        self._recentes[g.info["rastreio"]] = t
        self.atual = None
        acoes.append(("finalizar", motivo, g))

    def _marcar(self, t, texto, acoes):
        self.atual.marcas.append((round(t - self.atual.inicio, 1), texto))
        acoes.append(("marcar", texto))

    def passo(self, t, etiquetas=(), obs: Observacao | None = None):
        acoes = []
        self._recentes = {r: q for r, q in self._recentes.items() if t - q < self.ignorar_recente}

        # 1) etiqueta nova confirmada: salva o anterior e começa o próximo
        for info in etiquetas:
            r = info["rastreio"]
            if self.atual and r == self.atual.info["rastreio"]:
                continue                          # mesma etiqueta de novo: ignora
            if r in self._recentes:
                continue                          # acabou de ser gravada: a caixa ainda está na frente
            if not self._confirmado(t, info):
                continue
            if self.atual:
                self._encerrar(t, "proximo", acoes)
            self.atual = Gravacao(info=info, inicio=t)
            acoes.append(("iniciar", info))
            break

        if not self.atual:
            return acoes
        g = self.atual
        decorrido = t - g.inicio

        # 2) marcas do que a câmera viu
        if obs:
            if obs.maos >= 2 and obs.maos_abertas >= 2 and t - g.ultima_mao_vazia > 5:
                g.ultima_mao_vazia = t
                self._marcar(t, "Mãos vazias", acoes)
            direita = obs.zonas[2] >= self.limiar
            if direita and not g.caixa_direita and decorrido > 3:
                g.caixa_direita = True
                self._marcar(t, "Caixa à direita", acoes)
            parado = obs.maos == 0 and obs.zonas[1] < self.limiar
            if g.caixa_direita and parado:
                g.vazio_desde = g.vazio_desde if g.vazio_desde is not None else t
                if t - g.vazio_desde >= self.fim_auto:
                    self._encerrar(t, "automatico", acoes)
                    return acoes
            else:
                g.vazio_desde = None

        # 3) limite de tempo
        if decorrido >= self.dur_max:
            self._encerrar(t, "tempo_maximo", acoes)
        return acoes

    def encerrar(self, t):
        acoes = []
        if self.atual:
            self._encerrar(t, "encerrado", acoes)
        return acoes
