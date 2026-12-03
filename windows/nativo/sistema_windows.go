//go:build windows

// Impressoras do Windows (para a folha A4 da separação) e notificação do sistema.
package main

import (
	"encoding/json"
	"fmt"
	"os/exec"
	"strings"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
)

var (
	winspool             = windows.NewLazySystemDLL("winspool.drv")
	procEnumPrintersW    = winspool.NewProc("EnumPrintersW")
	procGetDefaultPrintW = winspool.NewProc("GetDefaultPrinterW")
)

const (
	printerEnumLocal       = 0x2
	printerEnumConnections = 0x4
)

type printerInfo4 struct {
	nome      *uint16
	servidor  *uint16
	atributos uint32
}

// impressoras: JSON { filas: [...], padrao } com todas as filas do Windows; a ponte tira as térmicas
func impressoras() {
	filas := []string{}
	var precisa, total uint32
	flags := uint32(printerEnumLocal | printerEnumConnections)
	procEnumPrintersW.Call(uintptr(flags), 0, 4, 0, 0, uintptr(unsafe.Pointer(&precisa)), uintptr(unsafe.Pointer(&total)))
	if precisa > 0 {
		buf := make([]byte, precisa)
		r, _, _ := procEnumPrintersW.Call(uintptr(flags), 0, 4, uintptr(unsafe.Pointer(&buf[0])), uintptr(precisa), uintptr(unsafe.Pointer(&precisa)), uintptr(unsafe.Pointer(&total)))
		if r != 0 {
			tam := unsafe.Sizeof(printerInfo4{})
			for i := uint32(0); i < total; i++ {
				p := (*printerInfo4)(unsafe.Pointer(&buf[uintptr(i)*tam]))
				if nome := windows.UTF16PtrToString(p.nome); nome != "" {
					filas = append(filas, nome)
				}
			}
		}
	}
	padrao := ""
	var n uint32
	procGetDefaultPrintW.Call(0, uintptr(unsafe.Pointer(&n)))
	if n > 0 {
		b := make([]uint16, n)
		if r, _, _ := procGetDefaultPrintW.Call(uintptr(unsafe.Pointer(&b[0])), uintptr(unsafe.Pointer(&n))); r != 0 {
			padrao = windows.UTF16ToString(b)
		}
	}
	j, _ := json.Marshal(map[string]any{"filas": filas, "padrao": padrao})
	fmt.Println(string(j))
}

// avisar <título> <assunto> <texto>: notificação do Windows pelo PowerShell do sistema (sem janela).
// O texto vai por variável de ambiente, nunca montado dentro do comando.
func avisar(args []string) {
	for len(args) < 3 {
		args = append(args, "")
	}
	script := `$ErrorActionPreference='Stop'
[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null
$x = New-Object Windows.Data.Xml.Dom.XmlDocument
$x.LoadXml('<toast><visual><binding template="ToastGeneric"><text/><text/></binding></visual></toast>')
$t = $x.GetElementsByTagName('text')
$t.Item(0).AppendChild($x.CreateTextNode($env:AVISO_TITULO + ' - ' + $env:AVISO_ASSUNTO)) | Out-Null
$t.Item(1).AppendChild($x.CreateTextNode($env:AVISO_TEXTO)) | Out-Null
$app = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\WindowsPowerShell\v1.0\powershell.exe'
[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($app).Show((New-Object Windows.UI.Notifications.ToastNotification $x))`
	cmd := exec.Command("powershell.exe", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script)
	cmd.Env = append(cmd.Environ(), "AVISO_TITULO="+limpar(args[0]), "AVISO_ASSUNTO="+limpar(args[1]), "AVISO_TEXTO="+limpar(args[2]))
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: windows.CREATE_NO_WINDOW}
	if err := cmd.Run(); err != nil {
		sair(3, "notificação não saiu: "+err.Error())
	}
}

func limpar(s string) string {
	s = strings.Map(func(r rune) rune {
		if r < 32 {
			return ' '
		}
		return r
	}, s)
	if len([]rune(s)) > 200 {
		s = string([]rune(s)[:200])
	}
	return s
}
