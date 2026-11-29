# Captain of Industry Web-API (Update 4.3)

Untersucht gegen das laufende Spiel (Game 4.3, deutsche Produktnamen) auf `http://127.0.0.1:3073/`.
Rohdaten: `docs/raw/` (`routes.txt`, `commands.txt`). Die Beispielseite des Spiels liegt nicht im Repository, sie
ist bei laufendem Spiel unter `http://127.0.0.1:3073/demo-dashboard` erreichbar.

## Grundlagen

- Lokaler HTTP-Server, Standardport **3073** (`WebApiServer.DEFAULT_PORT`), Start per Konsolenbefehl `web_api_start`.
- Kein Auth. Alle Antworten `Cache-Control: no-store`.
- CORS: Standard `otherOrigins: "none"` (siehe `/api/v1/server-info`). Browser-Seiten anderer Origins werden
  nicht zugelassen, solange nicht `get` oder `getAndPost` per `web_api_start` gesetzt ist.
  Konsequenz: eine eigene App sollte entweder vom Server selbst proxyen (Backend) oder den Origin freischalten.
- `GET /` -> 404 mit Hinweis auf `/routes`. Die Selbstbeschreibung liegt in `/routes` und `/commands`.
- Jede JSON-Antwort der GET-Routen enthält `date` (Spieldatum) und `tick`.
- Spielzeit: Monat = 30 Tage, Jahr = 12 Monate. Datum als String `"Jahr-Monat-Tag"`, z. B. `"1-3-18"`.
- Parameter werden strikt geprüft; Fehler sind HTTP 400:
  `{"error":"invalidParameter","parameter":"resolution","message":"Invalid value 'week'. Allowed values: ..."}`.
  Unbekannte Produkt-IDs sind kein Fehler, sondern landen in `unknownIds`.

## Routen

| Methode | Pfad | Zweck |
|---|---|---|
| GET | `/api/v1/game-info` | `date, tick, isPaused, speed, gameId, sessionId`. `gameId` = Spielstand/Playthrough, `sessionId` ändert sich bei jedem Start/Laden (Cache-Invalidierung) |
| GET | `/api/v1/server-info` | `port, otherOrigins` |
| GET | `/api/v1/products` | Katalog: `{id, name, kind, isUnlocked}`. Params `ids`, `pinned`, `includeLocked` |
| GET | `/api/v1/products/stats` | Aktuelle Werte + Periodensummen. Params `ids`, `pinned`, `series` |
| GET | `/api/v1/products/history` | Zeitreihen. Params `ids`, `pinned`, `series`, `resolution` (day/month/year/quarterCentury), `count` (Default 12) |
| GET | `/api/v1/products/sources` | Woher/Wohin pro Produkt. Params `ids`, `pinned`, `period` (thisMonth/lastMonth/thisYear/lastYear/lifetime) |
| GET | `/api/v1/icons/{id}` | PNG-Icon (Produkte, Maschinen, Gebäude, Fahrzeuge). 404 wenn unbekannt. `?v=<sessionId>` nur für Browser-Cache |
| GET | `/screenshot` | JPG der aktuellen Kameraansicht, `width`/`height` bis 4096 (0 = Fenstergröße) |
| GET | `/commands` | Liste aller akzeptierten Befehle, `?filter=<Text>` |
| POST | `/command` | Befehl ausführen: Body `{ "type": "...", "args": { ... } }` |
| GET | `/routes` | Routenliste inkl. Parameter und Stage (Sim/Main/Sync/Background) |
| GET | `/demo-dashboard` | Beispielseite (reines HTML/JS, pollt alle 2 s) |

### Produkt-Daten

- 216 Produkte (`includeLocked=true`); `kind`: `countable` 108, `loose` 57, `fluid` 40, `molten` 8, `virtual` 3.
- IDs haben das Format `Product_Iron`, `Product_ConstructionParts3` usw.; `name` ist lokalisiert.
- **stats**: Serien `quantity, stored, storageCapacity, produced, consumed` (Default).
  Level = eine Zahl; Flow (`produced`, `consumed`) = Array `[thisMonth, lastMonth, thisYear, lastYear, lifetime]`.
- **history**: Pro Produkt und Serie ein Array der abgeschlossenen Perioden ab `start` (älteste zuerst) plus die
  laufende Periode. Bei `resolution=day` gibt es nur `quantity,stored` (Flows werden nur monatlich erfasst).
  Antwort enthält `resolution`, `start`, `products`, `unknownIds`.
- **sources**: je Produkt `produced`/`consumed` mit `total` und `rows`. Zeilentypen: `import, fuel, export,
  construction, unknown` sowie Rezept-Zeilen (`recipe`, `machine`) und Entity-Zeilen (`entity`). Dazu Map `names`
  für die IDs in den Zeilen.
- `pinned=true` = die im Spiel angehefteten Produkte (Reihenfolge wie im Spiel). Mit `PinToggleCmd` /
  `PinnedProductReorderCmd` steuerbar.

## Befehle (`POST /command`)

- Antwort: `{"ok":true,"result":true,"error":"","processedAtStep":1693}`. Der Request wartet, bis das Spiel den
  Befehl verarbeitet hat; `result` ist meist `bool` (Erfolg), bei einigen Befehlen eine EntityId, TrainLineId etc.
- Unbekannter Typ: HTTP 400 `Command type 'X' is unknown or cannot be built from JSON yet.`
- `/commands` liefert 263 Befehle mit `type, namespace, description, result, constructors[].params[]`
  (`name, type, json`-Format, `default`, `description`). Mehrere Konstruktoren = alternative Parametersätze.
- Verteilung nach Namespace: Trains 75, Buildings 41, Vehicles 34, Factory 27, Entities 24, World 19,
  SpaceProgram 15, Terrain 7, Research 4, Products 2, Simulation 2, u. a.
- Für ein Beobachter-/Spectator-Tool relevant:
  - `SetSimPauseStateCmd {isPaused}`, `GameSpeedChangeCmd {newSpeedMultiplier}` (1..MAX, wird geclampt)
  - `PinToggleCmd {productToToggle}`, `PinnedProductReorderCmd {productToMove,newIndex}`
  - `ResearchStartCmd {nodeId}`, `ResearchStopCmd`, `ResearchQueueDequeueCmd {nodeId,isEnqueue}`
  - `SetConstructionPausedCmd {entityId,isPaused?}`, `AcceptLoanCmd {product,toBorrow,yearsTotal}`
  - `GameConsoleCmd {command}` (führt beliebige Konsolenbefehle aus, mächtig), `ResearchCheatFinishCmd`
- Es gibt **keine** Lese-Route für Entities, Gebäude, Fahrzeuge, Forschung oder Welt; die API ist beim Lesen auf
  Produkte + Spielinfo + Screenshot beschränkt. Mutationen sind dagegen breit abgedeckt.

## Hinweise für die App

- Polling reicht: Demo nutzt 2 s. `tick` steigt auch ohne Änderungen; bei `isPaused` bleibt er stehen.
- Bei Änderung von `sessionId` (Laden/Neustart) alle gecachten Kataloge und Icons verwerfen. `gameId` identifiziert
  den Spielstand über Neustarts hinweg.
- Icons einmal pro Session laden und mit `?v=<sessionId>` cachen.
- Wertebereiche: im frühen Spielstand sind alle angehefteten Produkte 0; Logik muss leere `rows` und 0-Summen
  vertragen.
- Spielzeit-Arithmetik (Tage/Monate/Jahre, `start` + Index -> Datum) siehe die Beispielseite des Spiels (`/demo-dashboard`, Quelltext im Browser)
  (`addPeriods`, `formatPeriod`).
- Der Screenshot wird auf dem Haupt-Thread gerendert (Stage `Main`) und ist teuer; sparsam abfragen.
