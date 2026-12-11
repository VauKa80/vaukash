# VauKash 💰

Eine moderne, leichtgewichtige und selbst gehostete Finanzverwaltungssoftware für den **Docker-Container** (oder direkt mit Python).

Optimiert für den **Desktop** mit umfangreichen Tabellen und Filtern, aber responsiv gestaltet für das **Smartphone** mit einer reduzierten, übersichtlichen Kachelansicht.

---

## ✨ Hauptfunktionen

### 1. 🏦 Mehrere Konten verwalten (Vollständig editierbar & Kredite)
* **Beliebige Kontenarten:** Girokonto, Tagesgeld, Kreditkarte, PayPal, Bargeld sowie **Kredite / Darlehen**.
* **Editierbar:** Name, Farbe, Icon und der **Anfangssaldo** können jederzeit nachträglich geändert werden.
* **Kredit- & Darlehen-Modus:** Bei jedem Konto kann festgelegt werden, ob der Saldo in das **Gesamtvermögen** einfließen soll:
  * *Aktiviert (Standard):* Saldo zählt zum liquiden Vermögen.
  * *Deaktiviert (z. B. für Kredite):* Der negative Anfangssaldo (z. B. `-20.000 €`) verfälscht nicht das liquide Vermögen, monatliche Tilgungsüberweisungen reduzieren die Restschuld und der noch offene Restbetrag wird separat und in Echtzeit angezeigt.
* **Echtzeit-Salden & Filter:** Gesamt- oder Einzelkonto-Filterung für alle Buchungen und Statistiken.

### 2. 📂 Flexibler CSV-Import mit Dubletten-Schutz
* **Automatische Erkennung:** Erkennt Trennzeichen (Semikolon `;`, Komma `,`, Tabulator `\t`), deutsche Zahlenformate (`1.234,56 €`) und unterschiedliche Datumsformate.
* **Vorlagen & Voransicht:** Integrierte Profile für gängige Banken (Sparkasse, ING, DKB, PayPal) sowie interaktives Spalten-Mapping mit Live-Vorschau vor dem Import.
* **Dubletten-Erkennung:** Berechnet einen kryptografischen Hashwert (SHA-256) aus Datum, Betrag, Empfänger und Zweck – bereits importierte Buchungen werden beim erneuten Einlesen automatisch übersprungen.

### 3. ⚡ Automatische Kategorisierung (Regel-Engine)
* Automatische Zuweisung von Kategorien und Labels anhand frei konfigurierbarer Regeln (z. B. *„Wenn Text ‚Rewe‘ enthält $\rightarrow$ Lebensmittel & Haushalt + Gemeinsam“*).
* Unterstützt Textsuche (`contains`), reguläre Ausdrücke (`regex`) und exakte Treffer (`exact`).
* **Schnellregel:** Bei jeder Buchung kann mit einem Klick (*„Daraus automatische Regel erstellen“*) eine Regel für zukünftige Buchungen angelegt werden.
* **Nachträgliche Anwendung:** Bestehende unkategorisierte Buchungen können jederzeit mit einem Klick nach den aktuellen Regeln aktualisiert werden.

### 4. 🗂️ Flexible Kategorien & Unterkategorien
* **Vollständig editierbar:** Hauptkategorien und Unterkategorien können jederzeit erstellt, umbenannt, farblich angepasst oder gelöscht werden.
* **Hierarchische Struktur:** Beliebig viele Unterkategorien unter einer Hauptkategorie (z. B. *Wohnen & Miete $\rightarrow$ Miete / Kredit, Strom & Gas, Internet & Rundfunk*).
* **Intelligente Filterung:** Wird nach einer Hauptkategorie gefiltert, werden automatisch auch alle Buchungen ihrer Unterkategorien erfasst.
* **Sauberes Löschen:** Beim Löschen einer Kategorie werden bestehende Buchungen sicher auf *„Ohne Kategorie“* belassen, sodass keine Buchungsdaten verloren gehen.

### 5. 🏷️ Flexible Labels & Verschlagwortung
* Weise jeder Buchung beliebig viele Labels zu (z. B. *Urlaub*, *Haushalt*, *Gemeinsam*, *Auto*).
* Ermöglicht individuelle Verschlagwortung für schnelle Filterung und transparente Auswertungen.

### 6. 🔍 Erweiterte Filterung, Mehrfachauswahl & Gespeicherte Filter
* **Mehrfachauswahl für Labels:** Wähle mehrere Labels gleichzeitig aus, um alle relevanten Ausgaben auf einen Blick zu bündeln.
* **Mehrfachauswahl für Kategorien:** Mehrere Haupt- und Unterkategorien gleichzeitig filtern (oder explizit *„Ohne Kategorie“*).
* **Gespeicherte Filter (Presets):** Speichere zusammengestellte Filterkombinationen (z. B. *„Unterhalt Kinder“* mit Zeitraum *Letzter Monat*) dauerhaft in der Datenbank.
  * Beim Auswählen wird der Zeitraum (z. B. *Letzter Monat*) **dynamisch** auf den aktuellen Monat bezogen!
* **Automatischer Summenrechner:** Über der Umsatzliste zeigt ein Info-Banner sofort die **exakte Gesamtsumme und Buchungsanzahl** der aktuellen Filterauswahl an (z. B. *„Gefilterte Umsätze: 14 Buchungen • Summe dieser Auswahl: -420,50 €“*).
* **Schnell-Chips:** Aktive Filter werden als Chips angezeigt und können mit einem Klick auf `✕` einzeln entfernt oder per *„Zurücksetzen“* komplett geleert werden.

### 7. 📊 Grafische Auswertung & Charts
* **KPI-Karten:** Gesamtvermögen, Einnahmen, Ausgaben, Sparquote.
* **Einnahmen vs. Ausgaben über Zeit:** Interaktives Monatsbalken-Diagramm.
* **Ausgaben nach Kategorien:** Interaktives Donut-Diagramm mit prozentualer Aufschlüsselung.
* **Ausgaben nach Labels:** Balkendiagramm und detaillierte Auswertungstabelle zur Verteilung der Ausgaben auf Labels.

### 8. 📱 Desktop-optimiert & Handy- / Tablet-tauglich (PWA)
* **Desktop:** Vollständige Sidebar, detaillierte Buchungstabelle mit Mehrfachauswahl, Sortierung, Suchleiste und Nebeneinander-Darstellung der Charts.
* **Handy (Mobile):** Feste Bottom-Navigation, reduzierte Buchungs-Karten (nur Empfänger, Kategorie, Datum, Betrag und Label-Badge – ohne störenden Spaltenballast) für maximale Übersicht unterwegs.
* **Tablet / Android Chrome-App (PWA):** Kann in Google Chrome als vollwertige Web-App installiert werden (eigenes Icon auf dem Homescreen, Vollbild ohne Adressleiste und separater App-Task).

### 9. 🔒 Datensicherheit & 1-Klick-Backup
* 100 % lokal ohne Cloud-Abhängigkeiten.
* Alle Daten liegen in einer persistenten SQLite-Datei unter `./data/vaukash.db`.
* 1-Klick-Download der gesamten Datenbank für Backups unter *Einstellungen*.

### 10. 🏦 FinTS / HBCI Online-Banking
* **Status:** Voll funktionsfähig (FinTS 3.0 / PIN & TAN).
* Direkter, automatisierter Kontenabgleich via FinTS/PIN/TAN (Sparkasse, Volksbank, ING, DKB etc.) ohne Zwischenhändler und ohne Cloud-Aggregatoren.
* Unterstützt Zwei-Faktor-Authentifizierung (pushTAN, photoTAN etc.), automatische Kontoerkennung und Saldenabgleich.
* Ergänzend steht weiterhin der universelle CSV-Import für historische Daten oder Spezialformate bereit.

---

## 🚀 Schnellstart

### Option A: Mit Docker (Empfohlen)

Das Docker-Image wird direkt aus dem Quellcode gebaut (enthält Python 3.12 Alpine, FinTS-Bibliotheken und AES-Verschlüsselung):

```bash
# 1. Repository klonen
git clone https://github.com/VauKa80/vaukash.git
cd vaukash

# 2. Image bauen und Container im Hintergrund starten
docker compose up -d --build
```

> **Alternativ manuell mit `docker build`:**
> ```bash
> docker build -t vaukash:latest .
> docker run -d --name vaukash -p 8080:8080 -v vaukash_data:/app/data vaukash:latest
> ```

Die Anwendung ist anschließend erreichbar unter:
👉 **[http://localhost:8080](http://localhost:8080)**

Logs anzeigen:
```bash
docker compose logs -f
```

Container stoppen:
```bash
docker compose down
```

---

### Option B: Direkt mit Python (ohne Docker)

1. **Abhängigkeiten installieren:**
   ```bash
   pip install -r requirements.txt
   ```

2. **Server starten:**
   ```bash
   python3 main.py
   # oder
   ./start.sh
   ```

---

## 🔒 Sicherheit & Benutzerverwaltung

VauKash bringt ein integriertes Multi-User-System mit modernem Sicherheitskonzept mit:

* **Standard-Admin-Zugang (Erstinstallation):** Beim ersten Start wird automatisch ein initialer Administrator angelegt:
  * **Benutzername:** `admin`
  * **Passwort:** `admin123`
  * ⚠️ *Wichtig:* Bitte ändere das Passwort nach dem ersten Login umgehend in den Einstellungen oder im Admin-Panel!
* **Sicheres Passwort-Login:** Passwörter werden mittels PBKDF2-HMAC mit Salt und hoher Iterationsanzahl gehasht.
* **Zero-Knowledge-Verschlüsselung der Benutzerdaten:** Die Datenbank jedes Benutzers wird serverseitig mit einem vom Benutzerpasswort abgeleiteten Schlüssel per **AES-GCM-256** verschlüsselt gespeichert (`.db.enc`).
* **Sitzungsverwaltung:** Sichere Cookie-basierte Sessions mit automatischem Ablauf.
* **Admin-Panel:** Administratoren können über `/admin.html` (oder das Schild-Icon in der Navigation) neue Benutzerkonten anlegen, Rollen verwalten, Benutzer aktivieren/deaktivieren oder Passwörter zurücksetzen.

---

## ⚙️ Konfiguration & Umgebungsvariablen

VauKash lässt sich über Umgebungsvariablen (z. B. in `docker-compose.yml` oder beim Direktstart) konfigurieren:

| Variable | Standardwert | Beschreibung |
| :--- | :--- | :--- |
| `PORT` | `8080` | Port, auf dem der Webserver lauscht. |
| `HOST` | `0.0.0.0` | Host-/Bind-Adresse des Servers (`0.0.0.0` für alle Schnittstellen). |
| `DATA_DIR` | `./data` | Verzeichnis für persistente Daten (Benutzerdatenbanken `.db.enc`, `auth.db`, Schlüsseldatei). |
| `LOG_LEVEL` | `INFO` | Detaillierungsgrad der Logs (`DEBUG`, `INFO`, `WARNING`, `ERROR`). |
| `LOG_FILE` | `./server.log` | Pfad zur Logdatei. |
| `MAX_LOG_ENTRIES` | `2000` | Maximale Anzahl an Einträgen im speicherinternen Log-Ringpuffer (für das Web-UI). |
| `FINTS_SECRET_KEY` | *(automatisch)* | Fester 32-Byte Base64 Fernet-Schlüssel zur Verschlüsselung von Bank-PINs. Bleibt er leer, generiert VauKash automatisch `.fints_secret.key` im Datenverzeichnis. |
| `FINTS_PRODUCT_ID` | `412748A1836CDD07181CE1910` | Offizielle FinTS/HBCI-Registrierungs-ID gegenüber dem Bankenserver. |
| `FINTS_PRODUCT_VERSION` | `1.0` | Versionsnummer der Software, die beim FinTS-Handshake übermittelt wird. |

---

## 🔧 Fehlerbehebung & FAQ

### Nutzung mit benanntem Docker-Volume (Empfohlen)

Ein benanntes Docker-Volume (z. B. `vaukash_data`) ist die eleganteste Lösung, da Docker die Dateirechte des Volumes automatisch für den Container-Nutzer verwaltet:

```yaml
services:
  vaukash:
    image: vaukash:latest
    container_name: vaukash
    restart: unless-stopped
    ports:
      - "8093:8080"
    volumes:
      - vaukash_data:/app/data
    environment:
      - PORT=8080
      - HOST=0.0.0.0
      - DATA_DIR=/app/data

volumes:
  vaukash_data:
    driver: local
```

### Alternativ: Bind Mount (`./data:/app/data`) & Rechtemeldung `unable to open database file`

Falls ein lokaler Ordner auf dem Host gemappt werden soll und `sqlite3.OperationalError` auftritt, fehlen Schreibrechte auf dem Host-Ordner:

**Lösung auf dem Host:**
```bash
# Ordner anlegen und Schreibrechte vergeben
mkdir -p data && chmod 777 data

# Danach Container neu starten:
docker compose up -d
```

Bei der Ersterstellung werden Datenbank und Verzeichnis nun automatisch angelegt und mit Standardkategorien, Konten und Regeln befüllt.

### Nutzung als App auf Android-Tablet / Smartphone (Chrome)

VauKash ist als **Progressive Web App (PWA)** konfiguriert:
1. Öffne die URL deines VauKash im **Google Chrome**-Browser auf dem Tablet.
2. Tippe oben rechts auf das Drei-Punkte-Menü `⋮`.
3. Wähle **„App installieren“** (oder **„Zum Startbildschirm hinzufügen“**).
4. VauKash wird nun mit eigenem Icon wie eine native Android-App installiert und startet anschließend ohne störende Browser-Leiste im Vollbild-Modus.

> **Tipp bei reinem HTTP im lokalen Netzwerk:** Falls Chrome im Heimnetzwerk ohne HTTPS den Punkt *„App installieren“* nicht anbietet, wähle einfach *„Zum Startbildschirm hinzufügen“* – auch damit öffnet sich die App über das Manifest im Standalone-Modus. Alternativ kann die IP in Chrome unter `chrome://flags/#unsafely-treat-insecure-origin-as-secure` freigeschaltet werden.

---

## 📁 Projektstruktur

```text
vaukash/
├── docker-compose.yml       # Docker Compose Setup mit Volume-Mount
├── Dockerfile               # Schlankes Alpine Python 3.12 Image
├── start.sh                 # Automatischer Starter (Docker oder Python)
├── main.py                  # Haupteinstiegspunkt
├── data/                    # Persistente SQLite-Datenbank (vaukash.db)
├── backend/
│   ├── database.py          # SQLite-Schema, Indizes und Standarddaten
│   ├── server.py            # Multithreaded REST-API & Webserver
│   ├── importer.py          # CSV-Parser, Formaterkennung & Dublettenprüfung
│   ├── rule_engine.py       # Automatische Kategorisierung & Pattern-Matching
│   ├── stats.py             # Dashboards, Chart-Aggregation & Auswertungen
│   └── demo_seed.py         # Generator für realistische Beispieldaten
├── static/
│   ├── index.html           # Responsives Frontend (Desktop & Mobile)
│   ├── app.js               # Anwendungslogik, Chart.js & API-Aufrufe
│   ├── styles.css           # Styling, Badges und Mobile-Anpassungen
│   ├── manifest.json        # PWA-Konfiguration für Chrome / Android
│   ├── sw.js                # Service Worker für PWA-Installation
│   ├── favicon.svg          # Vektor-App-Icon & Browser-Favicon
│   ├── landing.html         # Moderne Produkt-Website & Feature-Showcase
│   └── icon-*.png           # App-Icons (192px, 512px, Maskable)
└── samples/                 # Beispiel-CSVs zum Testen (Sparkasse, ING, etc.)
    ├── sparkasse_beispiel.csv
    └── ing_beispiel.csv
```

---

## 🧪 Testdaten zum Ausprobieren

In der Weboberfläche unter **Einstellungen & Backup** befindet sich der Button **„Testdaten laden“**. Mit einem Klick werden realistische Buchungen der letzten Monate (Supermärkte, Miete, Gehalt, Streaming-Abos, Tankstelle) generiert, sodass alle Diagramme und Auswertungen sofort live ausprobiert werden können.

---

## 📄 Lizenz

Dieses Projekt ist unter der **GNU Affero General Public License v3.0 (AGPL-3.0)** lizenziert. Weitere Details finden sich in der Datei [LICENSE](LICENSE).
