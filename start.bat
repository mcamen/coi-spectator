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

rem ---------------------------------------------------------------------------
rem Einstellungen
rem ---------------------------------------------------------------------------
set PORT=8080
rem Tailscale Funnel beim Start ein- und beim Beenden ausschalten (on/off).
rem Mit "off" laeuft das Dashboard nur lokal.
set FUNNEL=on
rem Oeffentlicher HTTPS-Port des Funnels (443, 8443 oder 10000).
set FUNNEL_HTTPS=443

rem Optionale Einstellungen (Beispiele, ohne "rem" aktivieren):
rem set TITLE=Mein Let's Play
rem set SCREENSHOT=off

rem Fuer Tailscale Funnel / Tunnel (siehe docs\tailscale.md):
set HOST=127.0.0.1
set TRUST_PROXY=1

rem ---------------------------------------------------------------------------
rem Tailscale Funnel starten
rem ---------------------------------------------------------------------------
set FUNNEL_ACTIVE=
if /i not "%FUNNEL%"=="on" goto :server

set "TAILSCALE=tailscale"
where tailscale >nul 2>nul
if errorlevel 1 set "TAILSCALE=%ProgramFiles%\Tailscale\tailscale.exe"
if not "%TAILSCALE%"=="tailscale" if not exist "%TAILSCALE%" (
	echo [Funnel] Tailscale wurde nicht gefunden. Das Dashboard laeuft nur lokal.
	goto :server
)

echo [Funnel] Schalte Tailscale Funnel fuer Port %PORT% ein ...
"%TAILSCALE%" funnel --bg --https=%FUNNEL_HTTPS% %PORT%
if errorlevel 1 (
	echo [Funnel] Der Funnel konnte nicht gestartet werden. Das Dashboard laeuft nur lokal.
	echo [Funnel] Siehe docs\tailscale.md, Abschnitt "HTTPS und Funnel freischalten".
	goto :server
)
set FUNNEL_ACTIVE=1
echo.
"%TAILSCALE%" funnel status
echo.

:server
echo Starte Spectator-Dashboard auf http://localhost:%PORT%/
echo.
echo Zum Beenden Strg+C druecken und die Frage "Batchvorgang abbrechen" mit N beantworten.
if defined FUNNEL_ACTIVE echo Nur so wird der Funnel wieder ausgeschaltet. Beim Schliessen ueber das X bleibt er an.
echo.
start "" /b cmd /c "timeout /t 2 >nul & start http://localhost:%PORT%/"
node server\server.js

echo.
echo Server wurde beendet.

if not defined FUNNEL_ACTIVE goto :end
echo [Funnel] Schalte Tailscale Funnel aus ...
"%TAILSCALE%" funnel --https=%FUNNEL_HTTPS% off
if errorlevel 1 (
	echo [Funnel] Ausschalten fehlgeschlagen. Bitte von Hand ausfuehren: tailscale funnel reset
) else (
	echo [Funnel] Der Funnel ist aus, das Dashboard ist nicht mehr oeffentlich erreichbar.
)

:end
pause
