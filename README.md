# LibVirt WebControl

Lokale Weboberfläche zur Steuerung von libvirt-VMs mit SPICE-Konsole.

- VMs starten, stoppen, neu starten, pausieren und fortsetzen
- Bildschirm, Maus und Tastatur über SPICE, inklusive Vollbild
- Gastauflösung automatisch anpassen; Skalierung als Fallback
- BIOS-/UEFI-Eingabe beim Start aktivieren

## Start

Benötigt Node.js ≥ 20, `virsh` und Zugriff auf libvirt. Die Konsole benötigt einen lokalen SPICE-TCP-Zugang ohne Grafikpasswort. Automatische Auflösungsänderungen setzen einen SPICE-Gastagenten und passenden Grafiktreiber voraus.

```sh
npm ci
npm start
```

Unter **http://127.0.0.1:6080** eine VM auswählen oder `?vm=VM-NAME` an die URL anhängen.

`config.json` legt Standard-VM, libvirt-URI und Port fest. Alternativ: `LIBVIRT_DEFAULT_VM`, `LIBVIRT_URI`, `PORT`.

Interaktive API-Dokumentation mit Anfrage-Editor und Live-Antworten: **http://127.0.0.1:6080/api**.

Der Dienst ist nur lokal erreichbar und hat keine Anmeldung. Harte VM-Aktionen können ungespeicherte Daten verlieren. Die BIOS-/UEFI-Einstellung gilt ab dem nächsten Kaltstart und öffnet das Firmware-Menü nicht automatisch.

## Tests

```sh
npm test
```

## Lizenz

Eigener Projektcode: [MIT](LICENSE). Der mitgelieferte [SPICE-HTML5-Client](https://gitlab.freedesktop.org/spice/spice-html5/-/tree/spice-html5-0.3.0) steht unter LGPL-3.0-or-later; seine Lizenzhinweise bleiben in `vendor/spice-html5` erhalten.
