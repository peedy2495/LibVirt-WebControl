# Agent-Zugriff

Der Accessibility-Tree wird live aus dem Linux-Gast über AT-SPI gelesen. SSH wird nur zur Einrichtung verwendet, nie von der App zur Laufzeit. Windows/UI Automation wird noch nicht unterstützt. BIOS/UEFI und selbst gezeichnete Oberflächen liefern häufig keinen Tree; dafür gibt es den Screenshot-Fallback.

## Gastdienst einrichten

Für bestehende Deployments gibt es [Ansible-Task-Snippets](ansible.md) für Pakete, Dienst, TLS und Credential-Übertragung. Alternativ folgt hier die manuelle Einrichtung.

Voraussetzungen im Gast: systemd/logind, Python 3, PyGObject mit Atspi 2.0 und OpenSSL. Unter Debian/Ubuntu: `sudo apt install python3-gi gir1.2-atspi-2.0 openssl`. Die Anwendungen müssen Accessibility unterstützen und veröffentlichen; ggf. Accessibility in der Desktopumgebung aktivieren. Der Dienst verändert keine Desktop-Einstellungen.

Den Ordner `guest/` in den Gast kopieren und dort ausführen:

```sh
sudo sh guest/install.sh 192.0.2.10
```

Die angegebene IP muss die erreichbare Gastadresse sein. Der Dienst bindet HTTPS auf dieser Adresse, Port 17890. Er authentifiziert jede Anfrage mit einem zufälligen Bearer-Token. `agent.token` und der private Zertifikatsschlüssel liegen mit Modus 0600 unter `/etc/libvirt-webcontrol/`. Das selbstsignierte Zertifikat hat die angegebene IP als SAN und gilt 365 Tage; bei IP-Wechsel oder Ablauf Zertifikat erneuern und die neue CA-Datei auf dem Host hinterlegen. Token und Zertifikat bei Updates erhalten.

Der systemweite Dienst wählt bei jeder Anfrage die aktive lokale grafische Sitzung auf `seat0`. AT-SPI wird als deren Benutzer ausgeführt, nicht als root. Am Anmeldebildschirm kann das die Greeter-Sitzung sein. Andere Seats und zusätzliche virtuelle Bildschirme werden derzeit nicht unterstützt. Root ist für die Sitzungswahl und den Benutzerwechsel nötig. Der API-Zugriff gewährt Zugriff auf die aktive Gastoberfläche; Token nur autorisierten Clients geben.

GDM kann einen privaten D-Bus statt `/run/user/UID/bus` verwenden. Der Dienst ermittelt dessen Adresse aus Prozessen derselben UID in der gewählten logind-Sitzung. Er übernimmt ausschließlich Bus- und Anzeigevariablen; andere Sitzungen und fremde Umgebungsvariablen bleiben ausgeschlossen. Für Sitzungen ohne eigenen Prozess-Scope gilt der normale Benutzerbus als Rückfall. Ein erreichbarer Tree garantiert noch keine bedienbaren Schaltflächen: Manche GNOME-Shell-Elemente liefern Namen und Zustände, aber keine Aktionen.

Auf dem Host das öffentliche Zertifikat und den Token sicher nach `.runtime/` übertragen (Token nie in Logs oder Git ablegen). Beispiel `.runtime/guest-agents.json`:

```json
{
  "VM-NAME-ODER-UUID": {
    "url": "https://192.0.2.10:17890",
    "tokenFile": ".runtime/guest-agent.token",
    "caFile": ".runtime/guest-agent.crt"
  }
}
```

Dateipfade sind relativ zum Projektordner. Die App prüft Zertifikat und IP und vertraut nur dem angegebenen Zertifikat. Kein Abschalten der TLS-Prüfung. Die Konfiguration wird pro Anfrage gelesen. Über `guestAgentsFile` in `config.json` lässt sich der Konfigurationspfad ändern. `.runtime/` wird nicht versioniert.

## Teilbäume statt vollständiger Dumps

```text
GET /api/agent/capabilities?vm=VM-NAME
GET /api/agent/tree?vm=VM-NAME&path=/&depth=1
GET /api/agent/tree?vm=VM-NAME&path=/0/1&depth=2&offset=0&limit=10&maxNodes=60
```

- `path`: `/` für den Desktop, sonst ursprüngliche Kindindizes, z. B. `/0/1`. Es werden nur der Pfad und die angeforderten Nachkommen gelesen.
- `depth`: 0–8, Standard 1; 0 liefert nur den Zielknoten.
- `offset`: Startindex der Kinder des ausgewählten Wurzelknotens.
- `limit`: höchstens 1–100 Kinder je Knoten, Standard 20. Für weitere Seiten den entsprechenden Knoten als `path` und dessen `nextOffset` als `offset` verwenden.
- `maxNodes`: maximal 1–500 Knoten pro Anfrage, Standard 100. Zusätzlich gilt ein Zeitbudget von etwa 3 Sekunden für die Traversierung; einzelne AT-SPI-Aufrufe und Sitzungsaufbau können darüber hinaus Zeit benötigen.

Knoten enthalten kompakt `path`, `id`, `role`, `name`, `childCount`, Zustände und ggf. `bounds`, `actions`, `operations`, `children`, `nextOffset` und `truncated`. `actions` sind native Objektaktionen. `operations` ergänzt `focus`, `text` und unter X11 `keys`, soweit die jeweiligen Schnittstellen vorliegen. Eine leere Aktionsliste bedeutet deshalb nicht, dass das Element unbedienbar ist. Lange Namen werden gekürzt; vollständige Textinhalte und Passwortwerte werden nicht exportiert. Nicht erreichbare Kinder werden mit `unavailable` markiert. Es wird kein vollständiger Tree vorgeladen oder gespeichert.

Pfade sind nicht stabil: Fenster können verschwinden und Kinder verschoben werden. Beim Weiterlesen optional `nodeId=ID` mitgeben, kopiert aus `id` der vorherigen Antwort. HTTP 409 bedeutet: Elternknoten neu lesen. `id` berücksichtigt die Sitzung sowie die AT-SPI-Objektidentität. `capturedAt` ist Unixzeit in Millisekunden. Ein Tree ist keine atomare Momentaufnahme; Anwendungen können sich während der Traversierung ändern. `bounds` sind vom Gast gemeldete Desktopkoordinaten und können fehlen oder veraltet sein, besonders unter Wayland. Nicht ungeprüft als Screenshot-Koordinaten verwenden.

## Accessibility-Aktion ausführen

```json
{"vm":"VM-NAME","path":"/0/1","nodeId":"ID-AUS-DEM-TREE","action":"click"}
```

Als JSON mit `POST /api/agent/action` senden. `action` muss ein tatsächlich vom Knoten angebotener Name aus `actions` sein. Die Objektkennung ist obligatorisch und wird unmittelbar vor dem Aufruf geprüft. Es werden keine beliebigen Befehle im Gast ausgeführt.

## Fokus, Text und Tastatur

Gastprotokoll 3 ergänzt drei objektbezogene Endpunkte. `GET /api/agent/capabilities` zeigt die unterstützte Version und Operationen. Ältere Gastdienste liefern für diese Eingaben HTTP 503.

```text
POST /api/agent/focus  {"vm":"VM-NAME","path":"/0/1","nodeId":"ID"}
POST /api/agent/text   {"vm":"VM-NAME","path":"/0/1","nodeId":"ID","text":"Beispiel"}
POST /api/agent/keys   {"vm":"VM-NAME","path":"/0/1","nodeId":"ID","keys":["Shift+Tab","Return"]}
```

- `focus` nutzt `Atspi.Component.grab_focus`.
- `text` ersetzt über `Atspi.EditableText.set_text_contents` den Inhalt eines editierbaren Feldes. Höchstens 1024 UTF-8-Bytes, kein NUL. Auch Passwortfelder sind beschreibbar; Antworten und Dienstprotokolle enthalten keine Eingabetexte. Der Playground zeigt den JSON-Entwurf und sein cURL-Beispiel weiterhin im Browser an: Geheimnisse dort nach Gebrauch entfernen.
- `keys` fokussiert zunächst den Zielknoten und prüft dessen Identität und Fokus erneut. Anschließend werden 1–12 Tasteneingaben über `Atspi.generate_keyboard_event` gesendet. Erlaubt sind `Tab`, `Return`, `Escape`, `space`, `BackSpace`, `Delete`, `Home`, `End`, `Left`, `Up`, `Right`, `Down`, `Page_Up`, `Page_Down`, `F1`–`F12`, jeweils auch mit `Ctrl`, `Alt`, `Shift`, `Super`. Doppelte Modifikatoren werden abgewiesen; gesetzte Modifikatoren werden auch bei Fehlern wieder freigegeben. Tastatursynthese wird derzeit nur auf X11 angeboten.

Alle drei Endpunkte benötigen eine frische `nodeId` und ein sichtbares, aktiviertes Ziel. Sie verwenden dieselbe HTTPS-Verbindung, Zertifikatsprüfung und Origin-Prüfung wie Objektaktionen. Es gibt keinen SSH-Laufzeitpfad. `sent: true` bestätigt die Übergabe an AT-SPI; der tatsächliche UI-Zustand muss anschließend erneut gelesen werden. Die Oberfläche kann sich auch während einer Tastenfolge ändern. Tastatursteuerung über Accessibility ist getrennt von einer direkten semantischen Objektaktion zu zählen.

Für Agenten gilt die Reihenfolge: begrenzten Teilbaum lesen, passende native `actions` nutzen, andernfalls `operations` für Fokus/Text/AT-SPI-Tastatur prüfen und erst danach auf einen Screenshot-Klick zurückfallen. Nach jedem zustandsändernden Schritt den betroffenen Teilbaum erneut lesen. Statistiken trennen native Objektaktionen, Fokus/Text, AT-SPI-Tastatur, Pixelklicks und administrative Eingriffe; Leseabfragen zählen nicht als Bedienung.

## Screenshot und Pixelklick

```text
GET /api/agent/screenshot?vm=VM-NAME
GET /api/agent/screenshot?vm=VM-NAME&x=200&y=100&width=640&height=480
```

Die JSON-Antwort enthält `screenshotId`, `imageUrl`, Bildgröße, vollständige Bildschirmgröße, Ausschnittursprung und Zeitstempel in Millisekunden. Das PNG unter `imageUrl` hat 1:1 Gastpixel und keine Browser-Skalierung. Screenshots werden nur im Arbeitsspeicher gehalten: maximal 8 Bilder bzw. 32 MiB PNG-Daten, höchstens 30 Sekunden; ältere Bilder können früher verdrängt werden. Danach liefert die Bildadresse 404.

```json
{"vm":"VM-NAME","screenshotId":"ID","x":100,"y":80,"button":"left"}
```

Mit `POST /api/agent/click` senden. Erlaubte Tasten: `left`, `middle`, `right`. Koordinaten sind Bildpixel, bei einem Ausschnitt relativ zum Ausschnitt. Der Server rechnet in vollständige Gastkoordinaten um, prüft VM-Instanz und Auflösung erneut und sendet Eingaben über libvirt/QMP. Ein absolutes Eingabegerät wie ein USB-Tablet muss vorhanden sein. Screenshot-Klicks benötigen keinen Gastdienst und keine offene SPICE-Browsersitzung.

Ein Screenshot darf nur einmal für einen Klick verwendet werden und höchstens 10 Sekunden alt sein. Bei Neustart, Auflösungswechsel, doppelter Verwendung oder veralteter Referenz: HTTP 409 und frischen Screenshot anfordern. UI-Inhalte können sich auch ohne Auflösungswechsel ändern; die Prüfung garantiert keine atomare Screenshot/Klick-Transaktion. Gleichzeitige menschliche Eingaben können ebenfalls stören. QMP-Eingaben können bei libvirt eine `custom-monitor`-Taint-Markierung hinterlassen; die App stellt nur eng begrenzte Eingaben bereit, keinen allgemeinen Monitorzugang.

Alle schreibenden App-Anfragen benötigen `Content-Type: application/json` und den exakt passenden lokalen `Origin`-Header. `/api` bietet einen interaktiven Playground einschließlich Screenshot-Vorschau und Klickvorbereitung. Das Anklicken der Vorschau sendet noch keine Eingabe an den Gast.

## Grenzen & Betrieb

Der Linux-Accessibility-Dienst unterstützt Lesen, angebotene Objektaktionen, Fokus, editierbare Textfelder und unter X11 begrenzte Tastatursequenzen. Eine eigene Scroll-API ist nicht implementiert; Tastaturnavigation kann gegebenenfalls weiterhelfen. Die interaktive SPICE-Konsole bietet weiterhin Tastatur und Maus.

Toolkit-Accessibility muss in Desktop und Greeter aktiviert sein. Die Ansible-Rolle bzw. die Task-Snippets verwalten dies ausdrücklich und kompilieren unter Debian/Ubuntu auch GDMs separate Datenbank. Der optionale Entwicklungsnutzer hat ein gesperrtes Passwort: Autologin funktioniert, ein manueller Passwort-Login oder das Entsperren sind damit kein gültiger Accessibility-Test ohne passende Anmeldeinformationen. Accessibility ersetzt die Authentifizierung nicht.

```sh
systemctl status libvirt-webcontrol-agent
journalctl -u libvirt-webcontrol-agent
npm test
python3 -m unittest discover -s test -p 'test_*.py'
```

Der Gastdienst protokolliert keine Request-Bodys oder Tokens. HTTPS-Token und TLS-Privatschlüssel müssen lokal geschützt und bei Bedarf rotiert werden. Ein entfernter Gastdienst macht die Host-App nicht öffentlich erreichbar; diese bindet weiter ausschließlich an Loopback.
