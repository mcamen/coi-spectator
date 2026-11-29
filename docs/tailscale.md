# Dashboard per Tailscale Funnel veröffentlichen (Windows)

Tailscale Funnel macht **einen** lokalen Port unter einer öffentlichen HTTPS-Adresse erreichbar, z. B.
`https://stream-pc.tail1234.ts.net`. Zuschauer brauchen dafür weder Tailscale noch ein Konto. Deine Heim-IP
wird nicht veröffentlicht, und es gibt keine Router-Portfreigabe.

> Veröffentlicht wird nur das Dashboard (Port 8080). Das Spiel-API auf Port 3073 bleibt privat.
> Die Schritte unten wurden nach der Tailscale-Dokumentation zusammengestellt, aber nicht auf deinem Rechner getestet.
> Menüs und Texte der Tailscale-Oberfläche können je nach Version abweichen; im Zweifel gilt die offizielle
> Doku unter <https://tailscale.com/kb/1223/funnel>.

## 1. Tailscale installieren und anmelden

1. Von <https://tailscale.com/download> den Windows-Client installieren.
2. Anmelden (Google, Microsoft, GitHub, Apple …). Der kostenlose Tarif „Personal" reicht.
3. Im Tray-Symbol muss „Connected" stehen.

Prüfen in PowerShell:

```powershell
tailscale version
tailscale status
```

Wird `tailscale` nicht gefunden, die Konsole neu öffnen oder den vollen Pfad
`C:\Program Files\Tailscale\tailscale.exe` verwenden.

## 2. Rechnernamen festlegen

Der Rechnername wird Teil der öffentlichen Adresse **und** taucht in öffentlichen Zertifikatsverzeichnissen auf.
Verwende deshalb einen neutralen Namen, keinen mit deinem Klarnamen.

- Admin-Konsole: <https://login.tailscale.com/admin/machines> → Rechner → „Edit machine name" → z. B. `coi-stream`.
- Die Adresse lautet dann `https://coi-stream.<dein-tailnet>.ts.net`. Der Tailnet-Name steht in der Admin-Konsole
  unter **DNS**. Dort kannst du ihn auch einmalig zufällig neu würfeln lassen.

## 3. HTTPS und Funnel freischalten

In der Admin-Konsole <https://login.tailscale.com/admin/dns>:

1. **MagicDNS** aktivieren (meist schon an).
2. Unter „HTTPS Certificates" auf **Enable HTTPS** klicken und bestätigen.

Funnel selbst wird per Richtlinie erlaubt. Am einfachsten geht es so:

```powershell
tailscale funnel 8080
```

Ist Funnel noch nicht erlaubt, zeigt der Befehl einen Link zur Admin-Konsole. Dort bestätigen, danach den Befehl
wiederholen. Manuell geht es unter **Access controls**: Die Richtlinie braucht für deinen Rechner das Attribut `funnel`
(`nodeAttrs`). Ein Beispiel steht in der Tailscale-Doku zu Funnel.

## 4. Dashboard-Server passend starten

Tailscale reicht die Verbindung von deinem eigenen Rechner an `localhost:8080` durch. Damit das Rate-Limit
jeden Zuschauer einzeln sieht und niemand das Dashboard am Tunnel vorbei erreicht, starte den Server so:

```powershell
$env:HOST = "127.0.0.1"
$env:TRUST_PROXY = "1"
npm start
```

Mit `start.bat` sind `HOST=127.0.0.1` und `TRUST_PROXY=1` schon gesetzt.

Erklärung:
- `TRUST_PROXY=1` liest die Zuschauer-IP aus `X-Forwarded-For`. Nur damit gilt das Limit von 120 Anfragen pro
  Minute je Zuschauer. Reicht der Tunnel die IP nicht weiter, kommen alle Anfragen vom eigenen Rechner und werden
  gar nicht begrenzt. Das Dashboard funktioniert dann trotzdem, aber ohne diesen Schutz.
- `HOST=127.0.0.1` bindet den Server nur an den eigenen Rechner. Erreichbar ist er dann ausschließlich über den
  Tunnel (und lokal für dich), nicht mehr aus dem Heimnetz. Dann kann auch niemand die Header fälschen.

Lokal testen: <http://localhost:8080/>

## Kurzweg: `start.bat`

`start.bat` erledigt die Schritte 4, 5 und 7 selbst, sobald der Funnel eingeschaltet ist. Dazu in `start.local.bat`
(Vorlage `start.local.bat.example`) `set FUNNEL=on` eintragen; im Repository ist er aus, damit niemand sein Dashboard
versehentlich veröffentlicht. `start.bat` startet den Server dann mit `HOST=127.0.0.1`, `TRUST_PROXY=1` und
`FUNNEL=on`, der Server startet den Funnel selbst und zeigt die öffentliche Adresse im Fenster an.

**Der Funnel endet immer zusammen mit dem Server.** Er läuft als Kindprozess des Servers im Vordergrund-Modus von
Tailscale; Tailscale speichert dabei nichts dauerhaft. Das gilt bei:

- Strg+C oder Schließen des Fensters über das X,
- einem Absturz oder hartem Beenden des Servers (z. B. über den Task-Manager),
- Abmelden, Herunterfahren und Neustart des Rechners.

Zusätzlich räumt der Server beim Start und `start.bat` nach dem Beenden eine eventuell dauerhaft gespeicherte
Freigabe auf diesem Port ab (Überbleibsel von `tailscale funnel --bg`).

Einstellungen in `start.local.bat`:

- `set FUNNEL=on` – öffentlich im Internet
- `set FUNNEL=serve` – nur für Geräte im eigenen Tailnet, gut zum Testen
- `set FUNNEL=off` – nur lokal, Tailscale wird nicht angefasst (Standard)
- `set FUNNEL_HTTPS=443` – öffentlicher Port (443, 8443 oder 10000)

Wer den Funnel wie in Schritt 5 von Hand mit `--bg` startet, muss ihn auch von Hand wieder ausschalten: Diese
Variante bleibt gespeichert und überlebt sogar einen Neustart.

Die Schritte 1 bis 3 (Installation, Name, Freischaltung) sind einmalig trotzdem nötig.

## 5. Funnel starten

Im Vordergrund (läuft, solange das Fenster offen ist):

```powershell
tailscale funnel 8080
```

Im Hintergrund (bleibt auch nach Schließen des Fensters aktiv):

```powershell
tailscale funnel --bg 8080
```

Die Ausgabe zeigt die öffentliche Adresse, z. B.:

```
Available on the internet:
https://coi-stream.tail1234.ts.net/
|-- proxy http://127.0.0.1:8080
```

Diese Adresse gibst du im Stream, in den Chat-Befehlen und in der Beschreibung an.

Status prüfen:

```powershell
tailscale funnel status
```

## 6. Testen

1. Öffne die Adresse **mit dem Handy im Mobilfunknetz** (WLAN aus). So testest du, was Zuschauer sehen.
2. Das Dashboard muss „live" anzeigen und die Werte müssen sich aktualisieren.
3. Prüfe, dass `https://<adresse>/api/state` Daten liefert und `https://<adresse>/command` einen Fehler
   (405 oder 404) zurückgibt.

## 7. Beenden

Funnel abschalten, wenn du nicht streamst:

```powershell
tailscale funnel --bg 8080 off
```

Alle Funnel- und Serve-Einstellungen zurücksetzen:

```powershell
tailscale funnel reset
```

Danach ist die Adresse sofort nicht mehr erreichbar. Mit `tailscale funnel --bg 8080` schaltest du sie wieder an.

## Hinweise und Einschränkungen

- **Nur bestimmte Ports:** Funnel veröffentlicht über die Ports 443, 8443 und 10000. Der Standard (443) ist richtig.
  Dein lokaler Port (8080) ist davon unabhängig.
- **Bandbreite:** Funnel hat nicht veröffentlichte Bandbreitenlimits. Das größte Datenvolumen verursacht das
  Live-Bild (rund 200 KB alle 8 Sekunden pro Zuschauer, der den Tab „Live-Bild" offen hat). Bei vielen Zuschauern
  `SCREENSHOT=off` setzen oder die Größe weiter verkleinern, z. B. `SCREENSHOT_SIZE=640x360`.
- **Server-Sent Events:** Das Dashboard hält pro Zuschauer eine dauerhafte Verbindung. Das funktioniert über
  Funnel. Das Limit `MAX_STREAMS` (Standard 500) schützt den Server.
- **Öffentlich heißt öffentlich:** Jeder mit dem Link kann zusehen. Das Dashboard ist read-only, aber das Live-Bild
  zeigt deine Spielkamera. Teile den Link nur dort, wo du es willst.
- **Bleibt der Rechner aus, ist auch das Dashboard aus.** Beim Neustart muss der Server wieder gestartet werden;
  Funnel mit `--bg` bleibt konfiguriert, solange du es nicht zurücksetzt.

## Fehlersuche

| Problem | Lösung |
|---|---|
| `funnel` nicht erlaubt / Link zur Admin-Konsole | Funnel-Attribut in der Richtlinie freischalten (Schritt 3) |
| Browser meldet Zertifikatsfehler | **Enable HTTPS** (Schritt 3) fehlt, oder das Zertifikat wird noch ausgestellt; einige Minuten warten und neu laden |
| Seite lädt, zeigt aber „verbinde…" | Dashboard-Server läuft nicht oder `tailscale funnel status` zeigt einen anderen Port |
| Zuschauer bekommen 429 „Zu viele Anfragen" | Mehrere Zuschauer teilen sich eine IP (z. B. gleiches WLAN), oder `RATE_PER_MINUTE` ist zu niedrig gesetzt |
| Adresse von außen nicht erreichbar, lokal schon | Mit Handy im Mobilfunknetz testen; DNS braucht nach dem ersten Start einige Minuten |
| Spiel offline | Dashboard zeigt „Das Spiel ist nicht erreichbar", das Spiel muss laufen und die Web-API aktiv sein |
