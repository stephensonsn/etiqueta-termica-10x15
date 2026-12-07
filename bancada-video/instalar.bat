@echo off
rem Instala a bancada de video no Windows. Pode rodar de novo: so completa o que falta.
cd /d "%~dp0"
if not exist logs mkdir logs
if not exist modelos mkdir modelos
where py >nul 2>nul || (echo Instale o Python 3.12 em python.org e marque "Add to PATH" & pause & exit /b 1)
if not exist .venv py -3.12 -m venv .venv || py -3 -m venv .venv
.venv\Scripts\python -m pip install -q --upgrade pip
.venv\Scripts\python -m pip install -q -r requirements.txt || (echo Falhou a instalacao dos pacotes, veja a internet e rode de novo & pause & exit /b 1)
if not exist modelos\hand_landmarker.task curl -fsSL --retry 3 -o modelos\hand_landmarker.task https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/latest/hand_landmarker.task
if not exist config.json copy config.exemplo.json config.json
.venv\Scripts\python bancada.py cameras
echo Pronto. Para rodar: .venv\Scripts\python bancada.py
pause
