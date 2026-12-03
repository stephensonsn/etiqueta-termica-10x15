//go:build windows

// etiqueta-nativo.exe: as partes da ponte de etiquetas que precisam do Windows, num só executável.
//
//	servico                       supervisor: mantém a ponte (node) e o conector Bluetooth no ar
//	usb --listar | --estado | --servidor | <arquivo>   cabo USB direto (mesmo protocolo do conector-usb do Mac)
//	bluetooth <config.json>       conector Bluetooth 4.0 (BLE) da OIA-8370-B
//	impressoras                   impressoras do Windows em JSON (folha A4 da separação)
//	avisar <título> <assunto> <texto>   notificação do Windows
//
// Compilado como programa de janela (-H windowsgui): não abre console. Quem chama com canais
// (a ponte) recebe a saída normalmente.
package main

import (
	"fmt"
	"os"
)

func main() {
	if len(os.Args) < 2 {
		sair(1, "uso: etiqueta-nativo servico | usb | bluetooth <config.json> | impressoras | avisar")
	}
	args := os.Args[2:]
	switch os.Args[1] {
	case "servico":
		servico()
	case "usb":
		usb(args)
	case "bluetooth":
		if len(args) < 1 {
			sair(2, "uso: etiqueta-nativo bluetooth <caminho do config.json>")
		}
		conectorBluetooth(args[0])
	case "impressoras":
		impressoras()
	case "avisar":
		avisar(args)
	case "versao", "--versao":
		fmt.Println(versao)
	default:
		sair(1, "comando desconhecido: "+os.Args[1])
	}
}

var versao = "dev" // trocada no build: -ldflags "-X main.versao=0.5.0"

func sair(codigo int, msg string) {
	fmt.Fprintln(os.Stderr, msg)
	os.Exit(codigo)
}
