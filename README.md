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

## Fernwirkanbindung IEC 60870-5-104

Das Leitsystem kann statt mit dem eingebauten Simulator über das Fernwirkprotokoll IEC 60870-5-104 arbeiten.

```bash
npm start
```

Danach `http://127.0.0.1:8080` öffnen. Der Befehl startet zwei Programme, die über TCP miteinander sprechen:

- **Stationssimulator** (`sim/simulator.js`): rechnet das Netz und stellt jede der 12 Stationen als eigene 104-Unterstation bereit (Ports 2404 bis 2415, gemeinsame Adresse 1 bis 12).
- **Gateway** (`server/gateway.js`): 104-Zentrale mit einer Verbindung je Station. Liefert die Bedienoberfläche aus und reicht Prozessabbild und Befehle an den Browser weiter.

Getrennt starten: `npm run sim` und `npm run gateway`.

| Datei | Inhalt |
|---|---|
| `iec104/codec.js` | APCI-Rahmen (I, S, U) und ASDUs kodieren und dekodieren |
| `iec104/connection.js` | Folgenummern, Quittierung (k = 12, w = 8), Zeitüberwachung t1 bis t3, STARTDT, Testrahmen |
| `iec104/points.js` | Datenpunktliste: 593 Meldungen und Messwerte, 340 Befehle |
| `sim/simulator.js` | Unterstationen und Trainer-Schnittstelle |
| `server/master.js` | Zentrale: Generalabfrage, Prozessabbild, Befehle |
| `js/remote.js` | Prozessanbindung im Browser, gleiche Schnittstelle wie `js/process.js` |

Umgesetzter Umfang:

- Melderichtung: Doppelmeldungen (Schaltgeräte), Einzelmeldungen (Schutz, Betriebsart), Messwerte als Gleitkommazahl; spontan mit Zeitstempel (Typ 30, 31, 36), in der Generalabfrage ohne (Typ 1, 3, 13).
- Befehlsrichtung: Doppelbefehl mit Anwahl und Ausführung (Typ 46), Sollwert (Typ 50), Einzelbefehl (Typ 45), Generalabfrage (Typ 100).
- Die Station prüft ihre Feldverriegelung selbst und lehnt Befehle negativ ab. Das Leitsystem wartet nach jedem Befehl auf die Stellungsrückmeldung.
- Fällt eine Verbindung aus, meldet das Leitsystem einen Alarm, weist Befehle an die Station ab und fragt nach dem Wiederaufbau alle Werte neu ab. Im Reiter „Fernwirktechnik“ lassen sich Verbindungen zum Üben unterbrechen.
- Schaltprüfung und Ausfallrechnung rechnen im Leitsystem mit den gemessenen Einspeisungen und Lasten im gemeldeten Schaltzustand.

Grenzen: keine Verschlüsselung oder Anmeldung (IEC 62351), keine redundanten Verbindungen, keine Zeitsynchronisation, keine Zählwerte, keine Kennzeichnung veralteter Werte je Datenpunkt. Gateway und Simulator lauschen nur auf 127.0.0.1. Gegen Geräte oder Simulatoren anderer Hersteller wurde nicht getestet.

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
