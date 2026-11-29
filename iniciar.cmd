@echo off
rem Inicia o allAuto (só nesta máquina). Ctrl+C encerra e apaga as sessões da memória.
cd /d "%~dp0app"
if not exist node_modules (
  echo Instalando dependências fixas...
  call npm ci --no-fund --no-audit || exit /b 1
)
call npm start
