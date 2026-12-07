"""Base dos scripts de treino da visão (rodam no Mac, nunca na bancada).

- Log em arquivo com data e hora em cada passo: visao-treino/logs/<script>.log
- Prazo pelo volume: base + tempo por unidade, com teto (nunca espera infinita)
- Nova tentativa com espera crescente nos passos de rede
- Pastas de dados e modelos ficam fora do git (o repositório é público)
"""
import logging
import os
import time

PASTA = os.path.dirname(os.path.abspath(__file__))
RAIZ = os.path.dirname(PASTA)
BANCADA = os.path.join(RAIZ, "bancada-video")
DADOS = os.path.join(PASTA, "dados")                       # vídeos, quadros, rótulos, referências (fora do git)
SAIDA = os.path.join(PASTA, "saida")                       # modelos treinados antes de publicar (fora do git)
REFERENCIAS = os.path.join(DADOS, "referencias")           # dados/referencias/<sku>/*.jpg
RECORTES = os.path.join(DADOS, "recortes")                 # cópia de bancada-video/dados-visao/recortes
QUADROS = os.path.join(DADOS, "quadros")
ROTULOS = os.path.join(DADOS, "rotulos.json")              # COCO: produto=1, embalagem=2
CLASSES = ("produto", "embalagem")


def iniciar_log(nome):
    os.makedirs(os.path.join(PASTA, "logs"), exist_ok=True)
    log = logging.getLogger(nome)
    if not log.handlers:
        log.setLevel(logging.INFO)
        fmt = logging.Formatter("%(asctime)s %(levelname)s %(message)s", "%Y-%m-%d %H:%M:%S")
        for h in (logging.FileHandler(os.path.join(PASTA, "logs", f"{nome}.log"), encoding="utf-8"), logging.StreamHandler()):
            h.setFormatter(fmt)
            log.addHandler(h)
    return log


def prazo(unidades, base=60, por_unidade=2.0, teto=6 * 3600):
    """Segundos permitidos para o passo, pelo volume."""
    return min(base + por_unidade * max(unidades, 0), teto)


def tentar(funcao, log, descricao, tentativas=4, espera=2.0):
    """Chama funcao(); falhou, espera 2, 4, 8... s e tenta de novo. Esgotou: levanta o último erro."""
    for n in range(1, tentativas + 1):
        try:
            return funcao()
        except Exception as e:
            if n == tentativas:
                log.error("%s: falhou %d vezes, desisto: %s", descricao, n, e)
                raise
            log.warning("%s: tentativa %d falhou (%s); nova em %.0f s", descricao, n, e, espera)
            time.sleep(espera)
            espera *= 2


class Prazo:
    """with Prazo(segundos, log, 'passo') as p: ... p.conferir() dentro dos laços."""

    def __init__(self, segundos, log, nome):
        self.fim, self.log, self.nome, self.segundos = time.time() + segundos, log, nome, segundos

    def __enter__(self):
        self.log.info("%s: começou (prazo %d s)", self.nome, self.segundos)
        self.inicio = time.time()
        return self

    def conferir(self):
        if time.time() > self.fim:
            raise TimeoutError(f"{self.nome} passou do prazo de {int(self.segundos)} s")

    def __exit__(self, tipo, erro, tb):
        dur = time.time() - self.inicio
        if erro:
            self.log.error("%s: parou depois de %.0f s: %s", self.nome, dur, erro)
        else:
            self.log.info("%s: terminou em %.0f s", self.nome, dur)
        return False


def imagens(pasta):
    if not os.path.isdir(pasta):
        return []
    return sorted(os.path.join(pasta, f) for f in os.listdir(pasta) if f.lower().endswith((".jpg", ".jpeg", ".png", ".webp")))
