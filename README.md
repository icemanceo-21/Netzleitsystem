# Netzleitsystem Regelzone Mitte (Prototyp)

Prototyp eines Leitsystems für ein Übertragungsnetz (380/220 kV) mit eingebautem Prozesssimulator.
Netz, Anlagen und Kennwerte sind frei erfunden. Kein Produktivsystem.

## Starten

    python3 -m http.server 8000     # im Projektordner, dann http://localhost:8000 öffnen
    npm test                        # Tests des Rechenkerns (Node 20+)

Kein Build-Schritt, keine Abhängigkeiten: reine ES-Module im Browser.

## Aufbau

| Datei | Aufgabe |
|---|---|
| `js/network.js` | Netzmodell: Stationen, Leitungen, Transformatoren, Erzeugungseinheiten |
| `js/loadflow.js` | AC-Lastfluss (Newton-Raphson) mit Inselerkennung |
| `js/profiles.js` | Zeitprofile für Last, Wind, PV (Ist und Prognose) |
| `js/gridcalc.js` | Kraftwerkseinsatz (Merit-Order) plus Lastfluss für einen Schaltzustand |
| `js/process.js` | Prozesssimulator: ersetzt die Feldebene, inkl. Überlastschutz und Frequenzmodell |
| `js/alarms.js` | Alarmverarbeitung: kommt/geht, Prioritäten, Quittierung |
| `js/switching.js` | Schaltprüfung: Verriegelungen, Synchrocheck, Vorausrechnung |
| `js/security.js` | (n-1)-Ausfallvariantenrechnung |
| `js/forecast.js` | 24-Stunden-Vorschaurechnung (Engpassprognose) |
| `js/scada.js` | Leitsystemkern: Anwahl/Ausführung, Protokolle, Grenzwertüberwachung |
| `js/ui.js`, `js/diagram.js`, `js/charts.js` | Bedienoberfläche, Netzbild, Diagramme |

## Prozessanbindung

Das Leitsystem spricht nur über `measurements()`, `command()` und `drainEvents()` mit dem Prozess
(`js/process.js`). Eine echte Anbindung (IEC 60870-5-104, IEC 61850) ersetzt genau diese Klasse.

## Vereinfachungen

- Eine Sammelschiene je Station, keine Trenner, keine Sammelschienenwechsel
- Frequenz als stark vereinfachtes Abklingmodell, keine Inselfrequenzen
- Keine Blindleistungsgrenzen der Erzeuger, keine Stufensteller
- Keine Benutzerverwaltung, keine Redundanz, keine Datenhaltung über die Sitzung hinaus
