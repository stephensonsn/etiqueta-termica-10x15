// Leitor de texto local (Vision, do próprio macOS): nada sai do computador.
// Uso: leitor-texto <imagem.png>... -> JSON: uma lista de linhas por imagem, de cima para baixo.
// x0/x1 em fração da largura: servem para saber se a linha foi quebrada no meio da palavra.
import Foundation
import Vision
import ImageIO

var saida: [[[String: Any]]] = []
for caminho in CommandLine.arguments.dropFirst() {
  guard let fonte = CGImageSourceCreateWithURL(URL(fileURLWithPath: caminho) as CFURL, nil),
        let img = CGImageSourceCreateImageAtIndex(fonte, 0, nil) else { exit(2) }
  let pedido = VNRecognizeTextRequest()
  pedido.recognitionLevel = .accurate
  pedido.recognitionLanguages = ["pt-BR"]
  pedido.usesLanguageCorrection = false // não "corrige" nome de rua nem de gente
  do { try VNImageRequestHandler(cgImage: img).perform([pedido]) } catch { exit(3) }
  let obs = (pedido.results ?? []).sorted { $0.boundingBox.midY > $1.boundingBox.midY }
  saida.append(obs.compactMap { o in
    guard let t = o.topCandidates(1).first else { return nil }
    return ["t": t.string, "x0": o.boundingBox.minX, "x1": o.boundingBox.maxX,
            "y0": 1 - o.boundingBox.maxY, "y1": 1 - o.boundingBox.minY]
  })
}
print(String(data: try! JSONSerialization.data(withJSONObject: saida), encoding: .utf8)!)
