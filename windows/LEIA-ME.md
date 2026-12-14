# Windows

Versão Windows da ponte de etiquetas. O código da ponte (`src/`, `separacao/`, `extensao-chrome/`) é o mesmo do Mac;
o que muda entre os dois fica em `src/plataforma.js`.

| Arquivo | Para quê |
|---|---|
| `nativo/` | `etiqueta-nativo.exe` (Go): supervisor (papel do launchd), cabo USB direto, Bluetooth 4.0, impressoras do Windows, notificação |
| `empacotar.ps1` | monta `build/windows/app` com Node, Python + ReportLab, SumatraPDF e o etiqueta-nativo (SHA-256 conferido) |
| `etiqueta-termica.iss` | Inno Setup: instala por usuário, sem administrador |
| `instalar.ps1` | backup, troca, tarefa "ao entrar no Windows", `/saude` e volta sozinho se falhar |
| `desinstalar.ps1` | para tudo, tira a tarefa, mantém ou apaga os dados |
| `TESTE-WINDOWS.md` | roteiro de teste no PC com a impressora |
| `atualizar.ps1` | atualiza um computador já instalado para a última release, com uma linha no PowerShell |
| `NOTAS.md` | texto da release |

Gerar o instalador: GitHub → Actions → **Instalador Windows** → Run workflow (versão; "publicar" desligado = só artefato).
Uma tag `vX.Y.Z` gera e anexa à release.

Compilar e testar o etiqueta-nativo no Mac:

```bash
cd windows/nativo && go test ./... && GOOS=windows go vet ./...
```

Atualizar uma ponte instalada com o código do repositório (no Windows): `powershell -ExecutionPolicy Bypass -File scripts\atualizar-ponte.ps1`.
