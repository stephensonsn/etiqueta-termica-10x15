// Teste do Bluetooth clássico (SPP, porta serial pareada com PIN) na OIA-8370-B. 06/12/2026.
// O driver de Windows do fabricante imprime assim (REA: "SPP slave", BluetoothAuthenticateDevice).
// Uso: classico procurar            -> lista aparelhos clássicos por 15 s
//      classico parear <endereço>   -> pareia com PIN 1234
//      classico enviar <endereço> <arquivo> -> abre o canal serial (RFCOMM) e manda o arquivo, medindo o tempo
import Foundation
import IOBluetooth

func registrar(_ m: String) {
    let f = DateFormatter(); f.dateFormat = "yyyy-MM-dd HH:mm:ss"
    print("\(f.string(from: Date())) \(m)"); fflush(stdout)
}

final class Teste: NSObject, IOBluetoothDeviceInquiryDelegate, IOBluetoothDevicePairDelegate, IOBluetoothRFCOMMChannelDelegate {
    var inquiry: IOBluetoothDeviceInquiry?
    var par: IOBluetoothDevicePair?
    var canal: IOBluetoothRFCOMMChannel?
    var dados = Data(); var pos = 0; var inicio = Date()

    func procurar() {
        inquiry = IOBluetoothDeviceInquiry(delegate: self)
        inquiry?.inquiryLength = 15
        inquiry?.updateNewDeviceNames = true
        registrar("procurando aparelhos Bluetooth clássicos por 15 s (deixe a térmica ligada)")
        let r = inquiry?.start() ?? -1
        if r != kIOReturnSuccess { registrar("não deu para procurar (código \(r))"); exit(1) }
    }
    func deviceInquiryDeviceFound(_ s: IOBluetoothDeviceInquiry!, device d: IOBluetoothDevice!) {
        registrar("achei: \(d.name ?? "(sem nome)") \(d.addressString ?? "?") classe \(String(format: "0x%06X", d.classOfDevice))")
    }
    func deviceInquiryDeviceNameUpdated(_ s: IOBluetoothDeviceInquiry!, device d: IOBluetoothDevice!, devicesRemaining: UInt32) {
        registrar("nome: \(d.name ?? "(sem nome)") \(d.addressString ?? "?")")
    }
    func deviceInquiryComplete(_ s: IOBluetoothDeviceInquiry!, error: IOReturn, aborted: Bool) {
        registrar("busca terminou (\(s.foundDevices()?.count ?? 0) aparelhos)"); exit(0)
    }

    func parear(_ end: String) {
        guard let d = IOBluetoothDevice(addressString: end) else { registrar("endereço inválido"); exit(1) }
        par = IOBluetoothDevicePair(device: d); par?.delegate = self
        registrar("pareando com \(end)")
        let r = par?.start() ?? -1
        if r != kIOReturnSuccess { registrar("não começou o pareamento (código \(r))"); exit(1) }
    }
    func devicePairingPINCodeRequest(_ sender: Any!) {
        registrar("a térmica pediu PIN; mandando 1234")
        var pin = BluetoothPINCode()
        withUnsafeMutableBytes(of: &pin) { b in for (i, c) in "1234".utf8.enumerated() { b[i] = c } }
        (sender as? IOBluetoothDevicePair)?.replyPINCode(4, pinCode: &pin)
    }
    func devicePairingUserConfirmationRequest(_ sender: Any!, numericValue: BluetoothNumericValue) {
        registrar("pediu confirmação numérica \(numericValue); confirmando")
        (sender as? IOBluetoothDevicePair)?.replyUserConfirmation(true)
    }
    func devicePairingFinished(_ sender: Any!, error: IOReturn) {
        registrar(error == kIOReturnSuccess ? "pareada" : "pareamento falhou (código \(error))"); exit(error == kIOReturnSuccess ? 0 : 1)
    }

    func enviar(_ end: String, _ arq: String) {
        guard let d = IOBluetoothDevice(addressString: end), let b = FileManager.default.contents(atPath: arq) else { registrar("endereço ou arquivo inválido"); exit(1) }
        dados = b
        // canal serial (SPP): procura no SDP; sem resposta, tenta o canal 1
        var ch: BluetoothRFCOMMChannelID = 1
        if d.performSDPQuery(nil) == kIOReturnSuccess, let srv = d.getServiceRecord(for: IOBluetoothSDPUUID(uuid16: 0x1101)) {
            var c: BluetoothRFCOMMChannelID = 0
            if srv.getRFCOMMChannelID(&c) == kIOReturnSuccess { ch = c }
        }
        registrar("abrindo o canal serial \(ch) em \(end)")
        var canalAberto: IOBluetoothRFCOMMChannel?
        let r = d.openRFCOMMChannelAsync(&canalAberto, withChannelID: ch, delegate: self)
        canal = canalAberto
        if r != kIOReturnSuccess { registrar("não abriu o canal (código \(r))"); exit(1) }
        DispatchQueue.main.asyncAfter(deadline: .now() + 20) { registrar("canal não abriu em 20 s"); exit(1) }
    }
    func rfcommChannelOpenComplete(_ c: IOBluetoothRFCOMMChannel!, status: IOReturn) {
        if status != kIOReturnSuccess { registrar("canal falhou (código \(status))"); exit(1) }
        registrar("canal aberto (MTU \(c.getMTU())); enviando \(dados.count) bytes"); inicio = Date(); mandar(c)
    }
    func mandar(_ c: IOBluetoothRFCOMMChannel) {
        let mtu = Int(c.getMTU())
        while pos < dados.count {
            let fim = min(pos + mtu, dados.count)
            var pedaco = dados.subdata(in: pos..<fim)
            let r = pedaco.withUnsafeMutableBytes { c.writeSync($0.baseAddress, length: UInt16(fim - pos)) }
            if r != kIOReturnSuccess { registrar("falha ao escrever (código \(r)) em \(pos)"); exit(1) }
            pos = fim
        }
        let t = Date().timeIntervalSince(inicio)
        registrar(String(format: "enviado: %d bytes em %.1f s (%.0f KB/s)", dados.count, t, Double(dados.count) / 1024 / max(t, 0.001)))
        DispatchQueue.main.asyncAfter(deadline: .now() + 2) { c.close(); exit(0) }
    }
}

let a = CommandLine.arguments
let t = Teste()
switch a.count > 1 ? a[1] : "" {
case "procurar": t.procurar()
case "parear" where a.count > 2: t.parear(a[2])
case "enviar" where a.count > 3: t.enviar(a[2], a[3])
case "fechar" where a.count > 2:
    // solta a ligação clássica que o macOS deixou aberta (senão a térmica recusa o BLE)
    if let d = IOBluetoothDevice(addressString: a[2]) {
        registrar("ligação clássica aberta: \(d.isConnected() ? "sim" : "não"); fechando")
        let r = d.closeConnection(); registrar("fechada (código \(r))")
    }
    exit(0)
default: print("uso: classico procurar | parear <endereço> | enviar <endereço> <arquivo>"); exit(2)
}
RunLoop.main.run()
