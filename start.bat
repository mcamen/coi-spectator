@echo off
setlocal
title CoI Spectator Server
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
	echo Node.js wurde nicht gefunden. Bitte von https://nodejs.org installieren.
	pause
	exit /b 1
)

rem Optionale Einstellungen (Beispiele, ohne "rem" aktivieren):
rem set PORT=8080
rem set TITLE=Mein Let's Play
rem set SCREENSHOT=off
rem Fuer Tailscale Funnel / Tunnel (siehe docs\tailscale.md):
rem set HOST=127.0.0.1
rem set TRUST_PROXY=1

echo Starte Spectator-Dashboard auf http://localhost:8080/
echo Zum Beenden dieses Fenster schliessen oder Strg+C druecken.
echo.
start "" /b cmd /c "timeout /t 2 >nul & start http://localhost:8080/"
node server\server.js

echo.
echo Server wurde beendet.
pause
