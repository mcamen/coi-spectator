# CoI Spectator

Read-only "Second Screen" für Captain-of-Industry-Streams (ab Spiel-Update 4.3, nutzt dessen Web-API,
siehe [docs/web-api.md](docs/web-api.md)). Zuschauer öffnen eine Webseite und sehen live:

- Spieldatum, Geschwindigkeit, Pause
- eine **Übersicht** (Startseite): Spielzeit, Kennzahlen sowie eine **Top 10 des Materialverbrauchs** (mit
  Vergleich zum anderen Monat und dem Hauptverbraucher je Material), **Engpass-Warnung** mit geschätzter
  Reichweite des Bestands (Bestand ÷ tägliche Abnahme; kritisch ≤ 2 Tage, Warnung ≤ 10 Tage) sowie Ranglisten
  für größte Produktion und fast volle Lager (dieser oder letzter Monat)
- die im Spiel **angehefteten Produkte** (Menge, Lager, Produktion/Verbrauch, Bilanz, Mini-Verlauf der letzten
  12 Monate, Warn-Badge bei drohendem Engpass)
- **Verläufe:** Heatmap der letzten 12 Monate (Bilanz, Produktion oder Verbrauch der 20 aktivsten Produkte) und
  ein Liniendiagramm des Bestandsverlaufs der angehefteten Produkte
- Detailansicht je Produkt: Verlaufsdiagramme (Tage/Monate/Jahre/25 Jahre), Herkunft und Verwendung
- Tabelle aller freigeschalteten Produkte (suchen, sortieren)
- Live-Bild (Screenshot der Spielkamera, alle ~8 s)

Optik: Leitstand-Look (Instrumententafeln, Monospace-Anzeigen, Signallampen) in Gelb/Schwarz mit Logo des Twitch-Kanals [mesonix](https://www.twitch.tv/mesonix) (`public/assets/mesonix-logo.png`,
Farben `--brand` in `public/style.css`). Für einen anderen Kanal Logo und Farben dort austauschen.

Tipp: Der Streamer steuert über das **Anheften im Spiel**, was zuerst angezeigt wird.

## Starten

Benötigt Node.js ≥ 20, keine weiteren Abhängigkeiten.

```bash
npm start
```

Dann `http://localhost:8080/`. Das Spiel muss laufen, die Web-API ist per Standard auf Port 3073 erreichbar.

| Variable | Standard | Bedeutung |
|---|---|---|
| `GAME_URL` | `http://127.0.0.1:3073` | Adresse der Spiel-API |
| `PORT` / `HOST` | `8080` / `0.0.0.0` | Wo das Dashboard lauscht |
| `POLL_MS` | `2000` | Abfrageintervall des Spiels |
| `TITLE` | `Mesonix` | Name neben dem Logo und im Tab-Titel |
| `SCREENSHOT` | `on` | `off` blendet das Live-Bild aus |
| `SCREENSHOT_SIZE` | `960x540` | Größe der Screenshots (rund 200 KB pro Bild) |
| `TRUST_PROXY` | – | `1`: Client-IP aus `CF-Connecting-IP`/`X-Forwarded-For` (hinter Tunnel/Proxy) |
| `RATE_PER_MINUTE` | `120` | Anfragen pro Client und Minute (Icons zählen nicht, Anfragen vom eigenen Rechner auch nicht) |
| `MAX_STREAMS` | `500` | Max. gleichzeitige Live-Verbindungen |
| `FUNNEL` | `off` | `on`: Tailscale Funnel (öffentlich), `serve`: nur im eigenen Tailnet. Läuft als Kindprozess und endet immer mit dem Server. `start.bat` setzt `on`. |
| `FUNNEL_HTTPS` | `443` | Öffentlicher Port des Funnels (443, 8443 oder 10000) |

## Sicherheit / Architektur

- Die Zuschauer sprechen **nie** direkt mit dem Spiel. Der Server fragt das Spiel selbst ab (ein Poll für alle),
  cached Antworten und verteilt sie per Server-Sent-Events. Die Last auf das Spiel hängt nicht von der Zuschauerzahl ab.
- **Read-only:** Es werden nur GET-Anfragen akzeptiert. Die Spiel-Route `/command` (Spielsteuerung!) wird nie
  weitergereicht; alle Parameter werden validiert und neu zusammengesetzt.
- Das Spiel-API selbst (Port 3073) **niemals** ins Internet freigeben. Nur Port 8080 dieses Servers veröffentlichen,
  z. B. per Cloudflare Tunnel (`cloudflared tunnel --url http://localhost:8080`, dazu `TRUST_PROXY=1`) oder Router-Portfreigabe.
- Schritt-für-Schritt-Anleitung für Tailscale Funnel: [docs/tailscale.md](docs/tailscale.md).
- Das Live-Bild zeigt, was die Spielkamera zeigt. Wer das nicht möchte: `SCREENSHOT=off`.
- Die Rate-Limits und Verbindungslimit schützen vor Überlastung, ersetzen aber keinen DDoS-Schutz.
  Das Limit gilt pro Zuschauer-IP. Reicht ein Tunnel die Zuschauer-IP nicht weiter, kommen alle Anfragen vom eigenen
  Rechner und werden nicht begrenzt (sonst würden sich alle Zuschauer gegenseitig aussperren).
- Sparsam mit Bandbreite: Antworten sind gzip-komprimiert, Live-Daten werden nur bei Änderungen gesendet, und
  Browser-Tabs im Hintergrund fragen nichts ab.

## Struktur

- `server/server.js` – Proxy, Cache, SSE, statische Dateien
- `public/` – Frontend (Vanilla JS, keine Build-Schritte)
- `tools/mock-game.js` – Ersatz für die Spiel-API mit erfundenen Daten, um ohne laufendes Spiel am Dashboard zu
  arbeiten (`node tools/mock-game.js`, dann den Server mit `GAME_URL=http://127.0.0.1:3999` starten)
- `docs/` – Erkenntnisse zum Web-API, Rohdaten in `docs/raw/`
