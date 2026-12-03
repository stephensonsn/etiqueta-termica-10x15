//go:build windows

// Supervisor: faz no Windows o papel do launchd no Mac. A tarefa agendada "ao entrar no Windows" roda
// `etiqueta-nativo servico`, que mantém no ar, sem janela:
//   - a ponte: runtime\node.exe src\servidor.js (log em logs\servico.log)
//   - o conector Bluetooth: etiqueta-nativo bluetooth config.json (log em logs\bluetooth.log)
//
// Caiu: sobe de novo com espera crescente (10 s, 20 s, 40 s, teto 60 s). A ponte sem responder
// /saude por 3 conferências seguidas (1 por minuto) é reiniciada. Os filhos ficam num "job" do
// Windows: se o supervisor morrer, eles morrem junto (não sobra ponte órfã segurando a porta).
// Sinais por arquivo em logs\: reiniciar-bluetooth.sinal (a ponte pede) e parar.sinal (instalador).
package main

import (
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"sync"
	"syscall"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

type filho struct {
	nome    string
	cmd     func() *exec.Cmd
	log     string
	mu      sync.Mutex
	atual   *exec.Cmd
	falhas  int
	parando bool
}

var job windows.Handle

func criarJob() {
	h, err := windows.CreateJobObject(nil, nil)
	if err != nil {
		return
	}
	info := windows.JOBOBJECT_EXTENDED_LIMIT_INFORMATION{}
	info.BasicLimitInformation.LimitFlags = windows.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
	if _, err := windows.SetInformationJobObject(h, windows.JobObjectExtendedLimitInformation, uintptr(unsafe.Pointer(&info)), uint32(unsafe.Sizeof(info))); err == nil {
		job = h
	}
}

func colocarNoJob(p *os.Process) {
	if job == 0 || p == nil {
		return
	}
	h, err := windows.OpenProcess(windows.PROCESS_SET_QUOTA|windows.PROCESS_TERMINATE, false, uint32(p.Pid))
	if err == nil {
		windows.AssignProcessToJobObject(job, h)
		windows.CloseHandle(h)
	}
}

// log com tamanho limitado: passou de 5 MB, guarda o anterior como .1
func abrirLog(caminho string) *os.File {
	if st, err := os.Stat(caminho); err == nil && st.Size() > 5*1024*1024 {
		os.Rename(caminho, caminho+".1")
	}
	f, err := os.OpenFile(caminho, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o644)
	if err != nil {
		return nil
	}
	return f
}

func (f *filho) rodar(reg func(string, ...any)) {
	for {
		f.mu.Lock()
		if f.parando {
			f.mu.Unlock()
			return
		}
		cmd := f.cmd()
		if cmd == nil { // programa ausente nesta instalação: confere de novo em 1 minuto
			f.mu.Unlock()
			time.Sleep(time.Minute)
			continue
		}
		saida := abrirLog(f.log)
		if saida != nil {
			cmd.Stdout, cmd.Stderr = saida, saida
		}
		cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: windows.CREATE_NO_WINDOW}
		inicio := time.Now()
		err := cmd.Start()
		if err == nil {
			f.atual = cmd
			colocarNoJob(cmd.Process)
			reg("%s iniciado (processo %d)", f.nome, cmd.Process.Pid)
		}
		f.mu.Unlock()
		if err == nil {
			err = cmd.Wait()
		}
		if saida != nil {
			saida.Close()
		}
		f.mu.Lock()
		f.atual = nil
		parando := f.parando
		if time.Since(inicio) > 5*time.Minute {
			f.falhas = 0 // rodou bem por um tempo: recomeça a contagem
		}
		f.falhas++
		espera := esperaReinicio(f.falhas)
		f.mu.Unlock()
		if parando {
			return
		}
		reg("%s saiu (%v); sobe de novo em %s", f.nome, err, espera)
		time.Sleep(espera)
	}
}

func (f *filho) reiniciar() {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.atual != nil && f.atual.Process != nil {
		f.atual.Process.Kill()
	}
	f.falhas = 0
}

func (f *filho) parar() {
	f.mu.Lock()
	f.parando = true
	if f.atual != nil && f.atual.Process != nil {
		f.atual.Process.Kill()
	}
	f.mu.Unlock()
}

func portaDaPonte(cfg string) int {
	_, porta := lerConfigBle(cfg)
	if p, err := strconv.Atoi(os.Getenv("ETIQUETA_PORTA")); err == nil && p > 0 {
		return p
	}
	return porta
}

func servico() {
	r := raiz()
	logs := filepath.Join(r, "logs")
	os.MkdirAll(logs, 0o755)
	regArq := abrirLog(filepath.Join(logs, "supervisor.log"))
	var regMu sync.Mutex
	reg := func(formato string, args ...any) {
		regMu.Lock()
		defer regMu.Unlock()
		linha := fmt.Sprintf("%s %s\n", time.Now().Format("2006-01-02 15:04:05"), fmt.Sprintf(formato, args...))
		if regArq != nil {
			regArq.WriteString(linha)
		}
	}

	// uma instância só por usuário
	nomeMutex, _ := windows.UTF16PtrFromString(`Local\EtiquetaTermicaServico`)
	if _, err := windows.CreateMutex(nil, false, nomeMutex); err == windows.ERROR_ALREADY_EXISTS {
		reg("supervisor já está rodando; esta cópia sai")
		return
	}
	os.Remove(filepath.Join(logs, "parar.sinal"))
	criarJob()
	cfg := filepath.Join(r, "config.json")
	exe, _ := os.Executable()
	node := filepath.Join(r, "runtime", "node.exe")
	reg("supervisor %s iniciado em %s", versao, r)

	ponte := &filho{nome: "ponte", log: filepath.Join(logs, "servico.log"), cmd: func() *exec.Cmd {
		if _, err := os.Stat(node); err != nil {
			reg("ERRO: %s não existe; reinstale o programa", node)
			return nil
		}
		c := exec.Command(node, filepath.Join(r, "src", "servidor.js"))
		c.Dir = r
		return c
	}}
	bt := &filho{nome: "conector Bluetooth", log: filepath.Join(logs, "bluetooth.log"), cmd: func() *exec.Cmd {
		return exec.Command(exe, "bluetooth", cfg)
	}}
	go ponte.rodar(reg)
	go bt.rodar(reg)

	cliente := &http.Client{Timeout: 3 * time.Second}
	semSaude := 0
	for n := 1; ; n++ {
		time.Sleep(time.Second)
		if _, err := os.Stat(filepath.Join(logs, "parar.sinal")); err == nil {
			reg("pedido de parada recebido; encerrando a ponte e o conector")
			os.Remove(filepath.Join(logs, "parar.sinal"))
			ponte.parar()
			bt.parar()
			time.Sleep(time.Second)
			return
		}
		if _, err := os.Stat(filepath.Join(logs, "reiniciar-bluetooth.sinal")); err == nil {
			os.Remove(filepath.Join(logs, "reiniciar-bluetooth.sinal"))
			reg("a ponte pediu para reiniciar o conector Bluetooth")
			bt.reiniciar()
		}
		if n%60 == 0 { // conferência de saúde a cada minuto
			resp, err := cliente.Get(fmt.Sprintf("http://127.0.0.1:%d/saude", portaDaPonte(cfg)))
			if err == nil {
				io.Copy(io.Discard, resp.Body)
				resp.Body.Close()
			}
			if err != nil || resp.StatusCode != 200 {
				semSaude++
				reg("ponte sem responder /saude (%d de 3): %v", semSaude, err)
				if semSaude >= 3 {
					reg("reiniciando a ponte")
					ponte.reiniciar()
					semSaude = 0
				}
			} else {
				semSaude = 0
			}
		}
	}
}
