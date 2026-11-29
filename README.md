# CoI Spectator

Quellcode: [github.com/mcamen/coi-spectator](https://github.com/mcamen/coi-spectator) · Lizenz: [MIT](LICENSE)

> Inoffizielles Fan-Projekt, nicht verbunden mit MaFi Games. „Captain of Industry“ ist eine Marke von MaFi Games.
> Produktnamen, Icons und Spielbilder in Dashboard und Screenshots stammen aus dem Spiel und gehören MaFi Games.

Read-only "Second Screen" für Captain-of-Industry-Streams (ab Spiel-Update 4.3, nutzt dessen Web-API,
siehe [docs/web-api.md](docs/web-api.md)). Zuschauer öffnen eine Webseite und sehen live:

- Spieldatum, Geschwindigkeit, Pause
- **Auffälligkeiten mit Ursache** (oben auf der Übersicht): alle Produkte werden laufend mit ihrem eigenen Normalwert
  verglichen und Ausreißer im Produktionsnetz bis zur Ursache zurückverfolgt (siehe unten)
- eine **Übersicht** (Startseite): Spielzeit, Kennzahlen, **Ereignisprotokoll** (Engpässe, leere und volle Lager,
  Freischaltungen, Meilensteine, neues Jahr, Pause), **Versorgung der Siedlungen** (Bedarf, Deckung, Reichweite),
  **Umweltbelastung** (Luft- und Wasserverschmutzung mit Trend) sowie eine **Top 10 des Materialverbrauchs** (mit
  Vergleich zum anderen Monat und dem Hauptverbraucher je Material), **Engpass-Warnung** mit geschätzter
  Reichweite des Bestands (Bestand ÷ tägliche Abnahme; kritisch ≤ 2 Tage, Warnung ≤ 10 Tage) sowie Ranglisten
  für größte Produktion und fast volle Lager (dieser oder letzter Monat)
- die im Spiel **angehefteten Produkte** (Menge, Lager, Produktion/Verbrauch, Bilanz, Mini-Verlauf der letzten
  12 Monate, Warn-Badge bei drohendem Engpass)
- **Verläufe:** Heatmap der letzten 12 Monate (Bilanz, Produktion oder Verbrauch der 20 aktivsten Produkte) und
  ein Liniendiagramm des Bestandsverlaufs der angehefteten Produkte
- **Meilensteine:** Raumfahrt-Produkte (Wasserstoff, Sauerstoff, Treibstoff, Raketenteile), nächste und erreichte
  Produktionsmeilensteine (10 Tsd, 100 Tsd, 1 Mio …) und die größte Gesamtproduktion
- Detailansicht je Produkt: Verlaufsdiagramme (Tage/Monate/Jahre/25 Jahre), Herkunft und Verwendung sowie die
  **Lieferkette** (woher es über bis zu drei Stufen kommt und wozu es verarbeitet wird, jeweils anklickbar)
- Tabelle aller freigeschalteten Produkte (suchen, sortieren)
- Live-Bild (Screenshot der Spielkamera, alle ~8 s)
- **Zeitraffer:** ein Bild pro Spielmonat, abspielbar. Es zeigt, worauf die Kamera gerade gerichtet war.
- **OBS-Overlay** unter `/overlay.html` (siehe unten)

Liefert eine künftige Spielversion einzelne Daten nicht mehr (offiziell unterstützt sind nur das Demo-Dashboard und
Screenshots), zeigt das Dashboard einen Hinweis und alles andere weiter. Welche Routen das Spiel hat, liest der
Server aus `/routes`.

Optik: Leitstand-Look (Instrumententafeln, Monospace-Anzeigen, Signallampen) in Gelb/Schwarz. Name, Logo,
Twitch-Kanal und Akzentfarbe sind einstellbar (`TITLE`, `LOGO`, `TWITCH_CHANNEL`, `BRAND_COLOR`); ohne Angaben ist das
Dashboard neutral. Die Screenshots zeigen die Einstellungen des Kanals [mesonix](https://www.twitch.tv/mesonix).

Tipp: Der Streamer steuert über das **Anheften im Spiel**, was zuerst angezeigt wird.

## Screenshots

Aufgenommen mit einem laufenden Spielstand (Jahr 264). Die Auffälligkeiten stammen aus dem Test-Mock
(`tools/mock-game.js`), weil der Spielstand gerade keine hatte.

**Übersicht**: Kennzahlen, Auffälligkeiten, Ereignisprotokoll, Versorgung der Siedlungen, Materialverbrauch,
Engpässe, volle Lager und Umweltbelastung.

![Übersicht](docs/screenshots/overview.png)

**Auffälligkeiten mit Ursache**: Kupfer wird knapp, weil das volle Schlackenlager den Kupferofen blockiert. Kohle
reicht nur noch wenige Tage, weil die Mine weniger liefert. Unter jeder Meldung steht, wer betroffen ist.

![Auffälligkeiten](docs/screenshots/anomalies.png)

**Produktdetail mit Lieferkette**: woher Stahl kommt (bis zu drei Stufen zurück) und wozu er verarbeitet wird.

![Produktdetail](docs/screenshots/detail.png)

**Verläufe**: Heatmap der letzten 12 Monate und Bestandsverlauf der angehefteten Produkte.

![Verläufe](docs/screenshots/trends.png)

**Meilensteine** und **Zeitraffer** (ein Bild pro Spielmonat):

![Meilensteine](docs/screenshots/milestones.png)

![Zeitraffer](docs/screenshots/timelapse.png)

**OBS-Overlay** (420 × 280, transparenter Hintergrund), ohne und mit Auffälligkeiten, und die Ansicht auf dem Handy:

<p>
<img src="docs/screenshots/overlay.png" alt="Overlay ohne Auffälligkeiten" width="420">
<img src="docs/screenshots/overlay-anomalies.png" alt="Overlay mit Auffälligkeiten" width="420">
</p>
<img src="docs/screenshots/mobile.png" alt="Ansicht auf dem Handy" width="300">

Die Bilder lassen sich jederzeit neu aufnehmen, siehe `tools/screenshots.js`:

```bash
node tools/screenshots.js http://127.0.0.1:8080 docs/screenshots
```

## Starten

Benötigt Node.js ≥ 20, keine weiteren Abhängigkeiten. Herunterladen von GitHub:

```bash
git clone https://github.com/mcamen/coi-spectator.git
```

Dann im Ordner `coi-spectator` starten (unter Windows auch per Doppelklick auf `start.bat`):

```bash
npm start
```

Dann `http://localhost:8080/`. Das Spiel muss laufen, die Web-API ist per Standard auf Port 3073 erreichbar.

**Eigene Einstellungen** gehören unter Windows in `start.local.bat`: die Vorlage `start.local.bat.example` kopieren und
anpassen. `start.bat` liest sie beim Start ein, sie steht in `.gitignore` und landet nie im Repository. Ohne sie läuft
das Dashboard nur lokal und neutral, ohne Twitch-Link und ohne Tailscale Funnel.

| Variable | Standard | Bedeutung |
|---|---|---|
| `GAME_URL` | `http://127.0.0.1:3073` | Adresse der Spiel-API |
| `PORT` / `HOST` | `8080` / `0.0.0.0` | Wo das Dashboard lauscht |
| `POLL_MS` | `2000` | Abfrageintervall des Spiels |
| `TITLE` | `CoI Spectator` | Name neben dem Logo und im Tab-Titel |
| `TWITCH_CHANNEL` | – | Twitch-Kanal; dann führen Logo und ein Button „Auf Twitch ansehen“ dorthin |
| `LOGO` | neutrales Zahnrad | eigenes Logo (png, svg, jpg, webp), Pfad relativ zum Projektordner |
| `BRAND_COLOR` | `#fcca00` | Akzentfarbe von Dashboard und Overlay |
| `SCREENSHOT` | `on` | `off` blendet das Live-Bild aus |
| `SCREENSHOT_SIZE` | `960x540` | Größe der Screenshots (rund 200 KB pro Bild) |
| `TRUST_PROXY` | – | `1`: Client-IP aus `CF-Connecting-IP`/`X-Forwarded-For` (hinter Tunnel/Proxy) |
| `RATE_PER_MINUTE` | `120` | Anfragen pro Client und Minute (Icons zählen nicht, Anfragen vom eigenen Rechner auch nicht) |
| `MAX_STREAMS` | `500` | Max. gleichzeitige Live-Verbindungen |
| `FUNNEL` | `off` | `on`: Tailscale Funnel (öffentlich), `serve`: nur im eigenen Tailnet. Läuft als Kindprozess und endet immer mit dem Server. Öffentlich wird nur, wer es bewusst einschaltet. |
| `FUNNEL_HTTPS` | `443` | Öffentlicher Port des Funnels (443, 8443 oder 10000) |
| `TIMELAPSE` | `on` | `off` schaltet den Zeitraffer ab (braucht `SCREENSHOT=on`) |
| `TIMELAPSE_SIZE` | `640x360` | Bildgröße im Zeitraffer (rund 70 KB pro Bild) |
| `TIMELAPSE_MAX` | `2000` | Höchstzahl Bilder pro Spielstand, älteste werden gelöscht |
| `DATA_DIR` | `data/` | Ablage für Zeitraffer und Ereignisprotokoll (pro Spielstand) |
| `WATCH_MS` | `10000` | Wie oft der Server auf Ereignisse prüft |
| `ANOMALY_MS` | `15000` | Wie oft der Server auf Auffälligkeiten prüft |
| `ANOMALY_CONFIRM` / `ANOMALY_RELEASE` | `3` / `8` | Prüfungen in Folge, bis eine Auffälligkeit erscheint bzw. verschwindet |
| `ANOMALY_PUBLISH_MS` | `60000` | Wie oft sich die Zahlen in Overlay und Dashboard höchstens ändern |

## Auffälligkeiten und Ursachen

Der Server prüft alle 15 Sekunden **alle** freigeschalteten Produkte, nicht nur die angehefteten
(`server/anomalies.js`).

**Was gemeldet wird.** Nur was jemand braucht und nicht (mehr) bekommt. Eine Produktion, die bei vollem Lager oder
ohne Nachfrage gedrosselt wird, ist normal und keine Meldung; Einbrüche und volle Lager tauchen nur als Schritte auf
dem Weg zu einer Ursache auf.

| Art | Bedingung |
|---|---|
| Engpass | ein genutztes Produkt ist leer oder reicht ≤ 10 Tage (≤ 2 Tage: Alarm) |
| Mangel | praktisch nichts mehr da (weniger als ein halber Monatsverbrauch) und die Verbraucher arbeiten weniger als halb so viel wie normal; der Bestand fällt dann nicht mehr, weil nichts mehr zu holen ist |
| Durchlaufprodukte | Dampf, Schmelze und Ähnliches ohne Lager nur, wenn ihr Einbruch auf fehlendes Material zurückgeht |
| Umweltbelastung | Verschmutzung ≥ 80 % über normal |

„Genutzt“ heißt: mindestens 5 Einheiten Verbrauch im Monat, und das Fehlen muss weiter unten jemandem schaden.
Siedlungen, Fahrzeuge, Baustellen und Export brauchen immer. Eine Maschine braucht ihr Material nur, wenn ihr
Erzeugnis selbst gebraucht wird und nicht reichlich da ist (mindestens drei Monatsverbräuche, volles Lager oder ohne
Abnehmer); das wird bis zum Ende der Kette verfolgt. Beispiel: Weizen und Mehl gehen aus, aber Brot liegt für Jahre
auf Lager, also keine Meldung. Jede Meldung nennt, wer betroffen ist (die größten Verbraucher des Produkts).

**Normalwert.** Für die Ursachensuche wird der aktuelle Stand (die letzten zwei abgeschlossenen Monate plus der
laufende Monat, dieser nur mit dem Anteil, der schon vergangen ist) mit dem Median der sechs Monate davor und dessen
robuster Streuung (MAD) verglichen. So zählen Chargen-Produktion (0, 26, 0, 13 …) und die ersten Tage eines Monats
nicht als Einbruch.

**Ursachensuche.** Vom Symptom aus wird der Hersteller gesucht, der am meisten weniger liefert:

1. Ist das Lager eines Ausgangsprodukts voll (oft ein Nebenprodukt wie Schlacke), steht die Maschine. Nimmt ein
   Abnehmer dieses Produkts weniger ab, wird die Spur zu ihm weiterverfolgt; das volle Lager ist dann nur die Folge.
2. Fehlt ein Eingangsprodukt (leer, knapp oder eingebrochen, ohne Vorrat), geht es dort weiter stromaufwärts.
3. Sonst läuft die Maschine selbst seltener. Die Gründe (Strom, Arbeiter, Wartung, Rechenleistung, abgeschaltet)
   stehen nicht in den Produktdaten der Web-API, das sagt die Anzeige dann auch so.

Auffälligkeiten mit derselben Ursache werden zu einer Karte zusammengefasst.

**Ruhige Anzeige.** Eine Auffälligkeit erscheint erst, wenn sie in drei Prüfungen in Folge gefunden wurde (rund
45 Sekunden), und verschwindet erst nach acht Prüfungen ohne sie (rund 2 Minuten). Sofort weitergegeben wird nur,
wenn eine Auffälligkeit dazukommt, wegfällt oder ihre Stufe wechselt; die Zahlen darin werden höchstens einmal pro
Minute erneuert. Die Reihenfolge (Schwere, dann Auftreten) bleibt stabil. Nach denselben Regeln kommen
Auffälligkeiten ins Ereignisprotokoll und werden als behoben gemeldet.

## OBS-Overlay

In OBS eine **Browser-Quelle** mit `http://localhost:8080/overlay.html` anlegen, Hintergrund bleibt transparent.
Die Größe ist fest: Das Overlay füllt genau die Breite und Höhe der Browser-Quelle (z. B. 420 × 280) und ändert sich
nicht mit dem Inhalt. Zeilen haben eine feste Höhe, zu lange Texte enden mit „…“, was nicht passt, wird abgeschnitten.
Für drei Auffälligkeiten mit Kopfzeile und Laufschrift reichen etwa 420 × 280 Pixel.
Die Zeilen wechseln höchstens einmal pro Minute: gezeigte Auffälligkeiten behalten ihren Platz, solange es sie gibt,
eine frei gewordene Zeile übernimmt die nächste, und nur eine schwerere neue Auffälligkeit verdrängt eine mildere.
Es zeigt die wichtigsten Auffälligkeiten und Ereignisse als Laufschrift (ein neues sofort, ältere wechseln alle
20 Sekunden), ohne Kopfzeile. Ist die
Verbindung zum Spiel weg, wird das ganze Overlay blass.
Jede Auffälligkeit hat drei Zeilen: was passiert ist („Kohle: Produktion −83 %“), die Ursache in Kurzform
(„Ursache: Mine liefert weniger · 3 Produkte“) und den Weg von der Ursache zum Symptom („→ Kohle → Hochofen −36 % →
Eisen → Sauerstoffofen −33 % → Stahl“), ohne zu wiederholen, was die Ursachenzeile schon sagt. Lange Ketten nutzen
zwei Zeilen und verlieren notfalls ihre Mitte; eine Auffälligkeit, die nicht ganz in die Box passt, wird ausgeblendet. Optionen in der Adresse, z. B. `overlay.html?anomalies=2&scale=1.2`:

| Option | Wirkung |
|---|---|
| `anomalies=N` | Anzahl der Auffälligkeiten (Standard 3) |
| `hold=60` | Sekunden, die eine Zeilenauswahl mindestens stehen bleibt (Standard 60) |
| `mode=pinned` | statt Auffälligkeiten die angehefteten Produkte mit Werten |
| `products=N` | Anzahl der Produkte bei `mode=pinned` (Standard 6) |
| `ids=Product_Iron,Product_Steel` | diese Produkte, schaltet auf `mode=pinned` |
| `ticker=0` | Ereignis-Laufschrift ausblenden |
| `layout=row` | Produkte nebeneinander statt untereinander |
| `scale=1.25` | Schrift größer oder kleiner, die Box behält ihre Größe |
| `width=420&height=280` | feste Größe in Pixeln statt der Größe der Browser-Quelle |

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

- `server/server.js` – Proxy, Cache, SSE, statische Dateien, Tailscale Funnel
- `server/anomalies.js` – Auffälligkeiten über alle Produkte und Ursachensuche
- `server/watch.js` – erkennt Ereignisse für das Protokoll
- `server/flows.js` – Produktionsnetz (Rezepte, Ein- und Ausgänge) und Siedlungsbedarf aus den Herkunftsdaten
- `server/timelapse.js` – Zeitraffer-Aufnahme
- `public/` – Frontend (Vanilla JS, keine Build-Schritte): `app.js` Grundgerüst, `extras.js` Protokoll, Siedlung,
  Umwelt, Lieferkette, Meilensteine, Zeitraffer; `anomalies.js` Auffälligkeiten; `overlay.*` OBS-Overlay
- `data/` – Laufzeitdaten (nicht im Repository)
- `tools/screenshots.js` – nimmt die Bilder für dieses README mit Chrome oder Edge ohne Fenster auf
- `tools/mock-game.js` – Ersatz für die Spiel-API mit erfundenen Daten, um ohne laufendes Spiel am Dashboard zu
  arbeiten (`node tools/mock-game.js`, dann den Server mit `GAME_URL=http://127.0.0.1:3999` starten).
  `MOCK_MISSING=/api/v1/products/sources` lässt Routen weg, um den Hinweis für fehlende Daten zu testen. Der Mock
  enthält einen Störfall (Kohlemine liefert kaum, Schlackenlager voll) für die Ursachensuche, `MOCK_INCIDENT=0`
  schaltet ihn ab.
- `docs/` – Erkenntnisse zum Web-API, Rohdaten in `docs/raw/`
- `start.bat`, `start.local.bat.example` – Start unter Windows und Vorlage für eigene Einstellungen

## Lizenz

[MIT](LICENSE) © 2026 Marcus Camen. Nicht verbunden mit MaFi Games; „Captain of Industry“, Produktnamen, Icons und
Spielbilder gehören MaFi Games.
