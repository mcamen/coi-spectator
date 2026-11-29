@echo off
rem Copyright (c) 2026 Marcus Camen <mcamen@mcamen.de>
setlocal
title CoI Spectator Server
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
	echo Node.js wurde nicht gefunden. Bitte von https://nodejs.org installieren.
	pause
	exit /b 1
)

rem ---------------------------------------------------------------------------
rem Einstellungen. Eigene Werte gehoeren in start.local.bat (Vorlage:
rem start.local.bat.example), die wird nicht ins Repository uebernommen.
rem ---------------------------------------------------------------------------
set PORT=8080
rem Tailscale Funnel: on = oeffentlich im Internet, serve = nur im eigenen Tailnet,
rem off = nur lokal. Der Funnel gehoert zum Server-Prozess und endet immer mit ihm:
rem bei Strg+C, beim Schliessen des Fensters, bei einem Absturz und beim Neustart.
rem Standard ist off: oeffentlich wird das Dashboard nur, wenn man es bewusst einschaltet.
set FUNNEL=off
rem Oeffentlicher HTTPS-Port des Funnels (443, 8443 oder 10000).
set FUNNEL_HTTPS=443


rem Fuer Tailscale Funnel / Tunnel (siehe docs\tailscale.md):
set HOST=127.0.0.1
set TRUST_PROXY=1

if exist "%~dp0start.local.bat" call "%~dp0start.local.bat"

echo Starte Spectator-Dashboard auf http://localhost:%PORT%/
echo Zum Beenden Strg+C druecken oder dieses Fenster schliessen.
echo.
start "" /b cmd /c "timeout /t 2 >nul & start http://localhost:%PORT%/"
node server\server.js

echo.
echo Server wurde beendet.

rem Sicherheitsnetz: entfernt eine dauerhaft gespeicherte Freigabe, falls es doch eine gibt.
if /i "%FUNNEL%"=="off" goto :end
set "TAILSCALE=tailscale"
where tailscale >nul 2>nul
if errorlevel 1 set "TAILSCALE=%ProgramFiles%\Tailscale\tailscale.exe"
"%TAILSCALE%" funnel --https=%FUNNEL_HTTPS% off >nul 2>nul
"%TAILSCALE%" serve --https=%FUNNEL_HTTPS% off >nul 2>nul
echo Der Funnel ist aus.

:end
pause
