# Netzleitsystem Regelzone Mitte (Prototyp)

Prototyp eines Leitsystems für ein Übertragungsnetz (380/220 kV) mit eingebautem Prozesssimulator.
Netz, Anlagen und Kennwerte sind frei erfunden. Kein Produktivsystem.

## Starten

Es gibt zwei Betriebsarten:

**Mit Leitsystemserver** (Mehrplatzbetrieb, Anmeldung, Archiv, Fernwirkprotokoll; Node.js 22.13 oder neuer):

```bash
npm start
```

Danach `http://127.0.0.1:8080` öffnen. Beim ersten Start legt der Server den Benutzer `admin` an und zeigt dessen Kennwort einmalig in der Konsole.

**Nur im Browser** (ein Arbeitsplatz, eingebauter Simulator, nichts wird gespeichert):

```bash
python3 -m http.server 8000
```

Danach `http://localhost:8000` öffnen.

Tests:

```bash
npm test
```

Kein Build-Schritt, keine Abhängigkeiten: reine ES-Module, der Server nutzt nur Node-Bordmittel.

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

## Leitsystemserver: Mehrplatzbetrieb, Rollen, Archiv

Der Leitsystemkern (`js/scada.js`) läuft einmal zentral im Server. Jeder Arbeitsplatz meldet sich an, erhält den Systemzustand als Datenstrom und setzt Bedienhandlungen als Aufrufe ab. Geprüft und ausgeführt wird immer am Server.

| Datei | Inhalt |
|---|---|
| `server/start.js` | Startprogramm: Stationssimulator, 104-Zentrale und Server |
| `server/app.js` | Server: Anmeldung, Datenstrom, Bedienhandlungen, Archivabfragen |
| `server/auth.js` | Benutzer, Kennwörter (scrypt), Sitzungen, Rollen |
| `server/store.js` | Datenhaltung in SQLite: Benutzer, Journal, Messwertarchiv |
| `server/telecontrol.js` | Prozessanbindung des Kerns an die 104-Zentrale |
| `js/client.js` | Arbeitsplatz im Browser, gleiche Schnittstelle wie der Kern |

**Rollen**

| Rolle | Darf |
|---|---|
| Beobachter | alles sehen, nichts bedienen |
| Schaltingenieur | schalten, Schaltfolgen fahren, quittieren, Sollwerte vorgeben |
| Trainer | Störungen einspielen, Simulationsgeschwindigkeit stellen, Fernwirkverbindungen trennen |
| Administrator | alles, dazu Benutzer verwalten und das Zugriffsprotokoll lesen |

**Mehrplatzbetrieb**

- Alle Arbeitsplätze sehen denselben Zustand: Alarme, Quittierungen, Schaltzustand, Protokolle.
- Befehlshoheit: Es gibt nur eine Anwahl im System. Wer ein Schaltgerät angewählt hat, sperrt die Anwahl für alle anderen, bis er ausführt, abbricht oder die Anwahl nach 30 Sekunden abläuft. Eine Schaltfolge gehört dem Bediener, der sie geplant hat.
- Protokolle nennen den Bediener mit seinem Anzeigenamen.

**Archiv** (Datei `data/leitsystem.db`, anderer Ort über `LEITSYSTEM_DB`)

- Messwerte alle 5 Prozessminuten: Frequenz, Leistungsbilanz, Auslastung und Wirkleistung aller Zweige, Spannung aller Stationen, Einspeisung aller Einheiten. Aufbewahrung 90 Tage.
- Journal: Ereignisprotokoll, Schaltprotokoll und Zugriffsprotokoll (Anmeldungen, Fehlversuche, Bedienhandlungen, Benutzerverwaltung), durchsuchbar im Reiter „Archiv“.
- Protokolle, Schutzsperren und Benutzer überstehen einen Neustart des Servers.

**Sicherheit, Stand des Prototyps**

- Kennwörter werden mit scrypt und eigenem Salt gespeichert, mindestens 10 Zeichen. Nach 5 Fehlversuchen wird das Konto zeitweise gebremst.
- Sitzung über ein Cookie (HttpOnly, SameSite=Strict), Ablauf nach 8 Stunden ohne Aktivität, spätestens nach 12 Stunden. Sperren, Rollenwechsel und Kennwortwechsel beenden bestehende Sitzungen.
- Schreibende Aufrufe werden nur von der eigenen Oberfläche angenommen; alle Eingaben werden am Server geprüft.
- Der Server lauscht nur auf 127.0.0.1 und spricht kein HTTPS. Für andere Rechner im Netz gehört ein TLS-Proxy davor (dann `HOST` setzen und `COOKIE_SECURE=1`). Ohne das gehen Kennwörter unverschlüsselt über die Leitung.
- Nicht enthalten: Zwei-Faktor-Anmeldung, Anbindung an ein Verzeichnis (LDAP, Kerberos), Vier-Augen-Freigabe, Zuständigkeitsbereiche je Station, redundante Server.

Umgebungsvariablen: `PORT`, `HOST`, `LEITSYSTEM_DB`, `LEITSYSTEM_ADMIN_PASSWORD` (Kennwort des ersten Administrators), `LEITSYSTEM_SIM=extern` (Stationssimulator läuft getrennt über `npm run sim`), `COOKIE_SECURE`.

## Fernwirkanbindung IEC 60870-5-104

Der Server spricht mit dem Prozess über das Fernwirkprotokoll IEC 60870-5-104:

- **Stationssimulator** (`sim/simulator.js`): rechnet das Netz und stellt jede der 12 Stationen als eigene 104-Unterstation bereit (Ports 2404 bis 2415, gemeinsame Adresse 1 bis 12).
- **Zentrale** (`server/master.js`): eine Verbindung je Station, Generalabfrage, Prozessabbild, Befehle.

| Datei | Inhalt |
|---|---|
| `iec104/codec.js` | APCI-Rahmen (I, S, U) und ASDUs kodieren und dekodieren |
| `iec104/connection.js` | Folgenummern, Quittierung (k = 12, w = 8), Zeitüberwachung t1 bis t3, STARTDT, Testrahmen |
| `iec104/points.js` | Datenpunktliste: 593 Meldungen und Messwerte, 340 Befehle |
| `sim/simulator.js` | Unterstationen und Trainer-Schnittstelle |
| `server/master.js` | Zentrale: Generalabfrage, Prozessabbild, Befehle |
| `server/telecontrol.js` | Prozessanbindung des Kerns, gleiche Schnittstelle wie `js/process.js` |

Umgesetzter Umfang:

- Melderichtung: Doppelmeldungen (Schaltgeräte), Einzelmeldungen (Schutz, Betriebsart), Messwerte als Gleitkommazahl; spontan mit Zeitstempel (Typ 30, 31, 36), in der Generalabfrage ohne (Typ 1, 3, 13).
- Befehlsrichtung: Doppelbefehl mit Anwahl und Ausführung (Typ 46), Sollwert (Typ 50), Einzelbefehl (Typ 45), Generalabfrage (Typ 100).
- Die Station prüft ihre Feldverriegelung selbst und lehnt Befehle negativ ab. Das Leitsystem wartet nach jedem Befehl auf die Stellungsrückmeldung.
- Fällt eine Verbindung aus, meldet das Leitsystem einen Alarm, weist Befehle an die Station ab und fragt nach dem Wiederaufbau alle Werte neu ab. Im Reiter „Fernwirktechnik“ lassen sich Verbindungen zum Üben unterbrechen.
- Schaltprüfung und Ausfallrechnung rechnen im Leitsystem mit den gemessenen Einspeisungen und Lasten im gemeldeten Schaltzustand.

Grenzen: keine Verschlüsselung oder Anmeldung auf der Fernwirkstrecke (IEC 62351), keine redundanten Verbindungen, keine Zeitsynchronisation, keine Zählwerte, keine Kennzeichnung veralteter Werte je Datenpunkt. Zentrale und Simulator sprechen nur über 127.0.0.1. Gegen Geräte oder Simulatoren anderer Hersteller wurde nicht getestet.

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
