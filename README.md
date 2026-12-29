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
| `js/topology.js` | Schaltzustand auf Geräteebene, Topologieerkennung (Sammelschienen, Kupplung) |
| `js/gridcalc.js` | Kraftwerkseinsatz (Merit-Order) plus Lastfluss für einen Schaltzustand |
| `js/process.js` | Prozesssimulator: ersetzt die Feldebene, inkl. Überlastschutz und Frequenzmodell |
| `js/alarms.js` | Alarmverarbeitung: kommt/geht, Prioritäten, Quittierung |
| `js/switching.js` | Schaltprüfung: Feldverriegelung, Synchrocheck, Vorausrechnung |
| `js/sequences.js` | Schaltfolgen: Freischalten und Erden, Inbetriebnahme, Sammelschienenwechsel, Schiene freimachen |
| `js/security.js` | (n-1)-Ausfallvariantenrechnung |
| `js/forecast.js` | 24-Stunden-Vorschaurechnung (Engpassprognose) |
| `js/scada.js` | Leitsystemkern: Anwahl/Ausführung, Protokolle, Grenzwertüberwachung |
| `js/ui.js`, `js/diagram.js`, `js/station.js`, `js/charts.js` | Bedienoberfläche, Netzbild, Stationsbild, Diagramme |

## Prozessanbindung

Das Leitsystem spricht nur über `measurements()`, `command()` und `drainEvents()` mit dem Prozess
(`js/process.js`). Eine echte Anbindung (IEC 60870-5-104, IEC 61850) ersetzt genau diese Klasse.

## Stationsmodell

Jede Station hat eine Doppelsammelschiene (SS1, SS2) mit Kupplung. Geräte je Feld:
Q1/Q2 Sammelschienentrenner, Q0 Leistungsschalter, bei Leitungsfeldern Q9 Abgangstrenner und
Q8 Erdungstrenner. Verriegelungen:

- Trenner schalten nicht unter Last (Q0 muss aus sein)
- Sammelschienenwechsel unter Last nur bei geschlossener Kupplung
- Kupplung bleibt zu, solange ein Feld auf beiden Sammelschienen liegt
- Erden nur bei offenem Q9 und freigeschalteter Gegenseite; kein Einschalten auf Erde
- Wiedereinschalten nach Schutzauslösung erst nach Quittierung

## Vereinfachungen

- Keine Sammelschienen-Längstrennung, keine Umgehungsschiene, Erdungstrenner nur an Leitungen
- Je Station zwei Umspanner-Felder mit je der halben Netzlast; kein Lastübergang auf den anderen Umspanner
- Frequenz als stark vereinfachtes Abklingmodell, keine Inselfrequenzen
- Keine Blindleistungsgrenzen der Erzeuger, keine Stufensteller
- Keine Benutzerverwaltung, keine Redundanz, keine Datenhaltung über die Sitzung hinaus
